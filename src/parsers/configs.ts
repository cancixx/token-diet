import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  ConfigBloatReport,
  ConfigScanOptions,
  InstructionFileEntry,
  McpConfigEntry,
  SkillDirEntry,
} from "../types.js";

export const DEFAULT_TOKENS_PER_MCP_SERVER = 1200;
export const DEFAULT_TOKENS_PER_SKILL_INDEX = 45;

export function estimateTokensFromChars(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4);
}

/**
 * Extracts ONLY MCP server names from JSON configs.
 * Never retains env vars, headers, args, URLs, or credentials.
 */
function parseJsonMcpServerNames(raw: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!data || typeof data !== "object") return [];

  const names = new Set<string>();
  const root = data as Record<string, unknown>;

  const collectFromObject = (obj: unknown) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const cfg = val as Record<string, unknown>;
      if (cfg.disabled === true) continue;
      names.add(key);
    }
  };

  collectFromObject(root.mcpServers);

  // ~/.claude.json also nests per-project mcpServers under root.projects[path].mcpServers
  if (root.projects && typeof root.projects === "object" && !Array.isArray(root.projects)) {
    for (const projVal of Object.values(root.projects as Record<string, unknown>)) {
      if (projVal && typeof projVal === "object") {
        collectFromObject((projVal as Record<string, unknown>).mcpServers);
      }
    }
  }

  return [...names].sort();
}

/**
 * Extracts ONLY `[mcp_servers.<name>]` table keys from Codex TOML config.
 * Ignores all key-value pairs so secrets/tokens in env blocks are never read into state.
 */
function parseTomlMcpServerNames(raw: string): string[] {
  const names = new Set<string>();
  const headerRe = /^\s*\[mcp_servers\.([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\]\s*(?:#.*)?$/;

  for (const line of raw.split(/\r?\n/)) {
    const match = headerRe.exec(line);
    if (!match || !match[1]) continue;
    const rawKey = match[1].replace(/^["']|["']$/g, "");
    // Ignore nested sub-tables like mcp_servers.foo.env
    const topName = rawKey.split(".")[0];
    if (topName) names.add(topName);
  }

  return [...names].sort();
}

function safeReadText(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function countSkillsInDir(dirPath: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      const skillMd = path.join(dirPath, entry.name, "SKILL.md");
      if (fs.existsSync(skillMd)) count += 1;
    }
  }
  return count;
}

export function scanConfigBloat(options: ConfigScanOptions = {}): ConfigBloatReport {
  const homeDir = options.homeDir ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const tokensPerMcpServer = options.tokensPerMcpServer ?? DEFAULT_TOKENS_PER_MCP_SERVER;

  const mcpCandidates: Array<{ source: string; scope: "global" | "project"; filePath: string; format: "json" | "toml" }> = [
    { source: "Claude Code (~/.claude.json)", scope: "global", filePath: path.join(homeDir, ".claude.json"), format: "json" },
    { source: "Project MCP (.mcp.json)", scope: "project", filePath: path.join(cwd, ".mcp.json"), format: "json" },
    { source: "Cursor (~/.cursor/mcp.json)", scope: "global", filePath: path.join(homeDir, ".cursor", "mcp.json"), format: "json" },
    { source: "Codex (~/.codex/config.toml)", scope: "global", filePath: path.join(homeDir, ".codex", "config.toml"), format: "toml" },
    {
      source: "Antigravity (~/.gemini/antigravity/mcp_config.json)",
      scope: "global",
      filePath: path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
      format: "json",
    },
  ];

  const seenMcpPaths = new Set<string>();
  const mcpConfigs: McpConfigEntry[] = [];
  const uniqueServerSet = new Set<string>();

  for (const cand of mcpCandidates) {
    const resolved = path.resolve(cand.filePath);
    if (seenMcpPaths.has(resolved)) continue;
    seenMcpPaths.add(resolved);

    const raw = safeReadText(resolved);
    if (raw === null) continue;

    const serverNames = cand.format === "toml" ? parseTomlMcpServerNames(raw) : parseJsonMcpServerNames(raw);
    if (serverNames.length === 0) continue;

    for (const s of serverNames) uniqueServerSet.add(s);
    mcpConfigs.push({
      source: cand.source,
      scope: cand.scope,
      filePath: resolved,
      serverCount: serverNames.length,
      serverNames,
      estimatedTokensPerTurn: serverNames.length * tokensPerMcpServer,
    });
  }

  const instructionCandidates: Array<{ label: string; scope: "global" | "project"; filePath: string }> = [
    { label: "CLAUDE.md", scope: "project", filePath: path.join(cwd, "CLAUDE.md") },
    { label: "AGENTS.md", scope: "project", filePath: path.join(cwd, "AGENTS.md") },
    { label: "GEMINI.md", scope: "project", filePath: path.join(cwd, "GEMINI.md") },
    { label: ".cursorrules", scope: "project", filePath: path.join(cwd, ".cursorrules") },
    { label: "~/.claude/CLAUDE.md", scope: "global", filePath: path.join(homeDir, ".claude", "CLAUDE.md") },
    { label: "~/.codex/AGENTS.md", scope: "global", filePath: path.join(homeDir, ".codex", "AGENTS.md") },
    { label: "~/.gemini/GEMINI.md", scope: "global", filePath: path.join(homeDir, ".gemini", "GEMINI.md") },
  ];

  const seenInstructionPaths = new Set<string>();
  const instructionFiles: InstructionFileEntry[] = [];

  for (const cand of instructionCandidates) {
    const resolved = path.resolve(cand.filePath);
    if (seenInstructionPaths.has(resolved)) continue;
    seenInstructionPaths.add(resolved);

    const raw = safeReadText(resolved);
    if (raw === null) continue;

    const chars = raw.length;
    const lines = raw.length === 0 ? 0 : raw.split(/\r?\n/).length;
    instructionFiles.push({
      label: cand.label,
      scope: cand.scope,
      filePath: resolved,
      chars,
      lines,
      estimatedTokens: estimateTokensFromChars(chars),
    });
  }

  instructionFiles.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  const skillDirCandidates: Array<{ scope: "global" | "project"; dirPath: string }> = [
    { scope: "global", dirPath: path.join(homeDir, ".agents", "skills") },
    { scope: "global", dirPath: path.join(homeDir, ".claude", "skills") },
    { scope: "project", dirPath: path.join(cwd, ".agents", "skills") },
    { scope: "project", dirPath: path.join(cwd, ".claude", "skills") },
  ];

  const seenSkillDirs = new Set<string>();
  const skillDirs: SkillDirEntry[] = [];

  for (const cand of skillDirCandidates) {
    const resolved = path.resolve(cand.dirPath);
    if (seenSkillDirs.has(resolved)) continue;
    seenSkillDirs.add(resolved);

    const skillCount = countSkillsInDir(resolved);
    if (skillCount === 0) continue;

    skillDirs.push({
      scope: cand.scope,
      dirPath: resolved,
      skillCount,
      estimatedIndexTokens: skillCount * DEFAULT_TOKENS_PER_SKILL_INDEX,
    });
  }

  const totalMcpServers = mcpConfigs.reduce((acc, c) => acc + c.serverCount, 0);
  const totalMcpTokensPerTurn = mcpConfigs.reduce((acc, c) => acc + c.estimatedTokensPerTurn, 0);
  const totalInstructionTokens = instructionFiles.reduce((acc, f) => acc + f.estimatedTokens, 0);
  const totalSkills = skillDirs.reduce((acc, d) => acc + d.skillCount, 0);
  const totalSkillIndexTokens = skillDirs.reduce((acc, d) => acc + d.estimatedIndexTokens, 0);

  const projectMcpTokens = mcpConfigs
    .filter((c) => c.scope === "project")
    .reduce((acc, c) => acc + c.estimatedTokensPerTurn, 0);
  const projectInstrTokens = instructionFiles
    .filter((f) => f.scope === "project")
    .reduce((acc, f) => acc + f.estimatedTokens, 0);
  const projectSkillTokens = skillDirs
    .filter((d) => d.scope === "project")
    .reduce((acc, d) => acc + d.estimatedIndexTokens, 0);

  const projectContextTokens = projectMcpTokens + projectInstrTokens + projectSkillTokens;
  const totalStaticTokensPerTurn = totalMcpTokensPerTurn + totalInstructionTokens + totalSkillIndexTokens;
  const globalContextTokens = Math.max(0, totalStaticTokensPerTurn - projectContextTokens);

  return {
    tokensPerMcpServer,
    mcpConfigs,
    totalMcpServers,
    uniqueMcpServers: uniqueServerSet.size,
    totalMcpTokensPerTurn,
    instructionFiles,
    totalInstructionTokens,
    skillDirs,
    totalSkills,
    totalSkillIndexTokens,
    projectContextTokens,
    globalContextTokens,
    totalStaticTokensPerTurn,
  };
}
