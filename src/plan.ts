import type { AuditReport, BudgetCheckResult, ConfigBloatReport } from "./types.js";

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function fmtUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function modelLabel(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
}

export function formatTextReport(report: AuditReport): string {
  const out: string[] = [];

  out.push(`token-diet v${report.version} — AI Agent Token Audit (last ${report.days}d, agent=${report.agentFilter})`);
  out.push("=".repeat(72));
  out.push("");
  out.push("SESSION USAGE SUMMARY");
  out.push(`  Sessions analyzed : ${fmtNum(report.sessionCount)} (${fmtNum(report.totalTurns)} turns, ${fmtNum(report.totalToolCalls)} tool calls)`);
  out.push(`  Uncached input    : ${fmtCompact(report.tokens.inputTokens)} (${fmtNum(report.tokens.inputTokens)})`);
  out.push(`  Cache read        : ${fmtCompact(report.tokens.cacheReadTokens)} (${fmtNum(report.tokens.cacheReadTokens)})`);
  out.push(`  Cache create      : ${fmtCompact(report.tokens.cacheCreateTokens)} (${fmtNum(report.tokens.cacheCreateTokens)})`);
  out.push(`  Output tokens     : ${fmtCompact(report.tokens.outputTokens)} (${fmtNum(report.tokens.outputTokens)})${report.tokens.thinkingTokens > 0 ? ` [thinking: ${fmtCompact(report.tokens.thinkingTokens)}]` : ""}`);
  out.push(`  Total tokens      : ${fmtCompact(report.tokens.totalTokens)} (${fmtNum(report.tokens.totalTokens)})`);
  out.push(`  Cache hit rate    : ${fmtPct(report.cacheHitRate)} | Output/Input ratio: ${fmtPct(report.outputToInputRatio)}`);
  out.push(`  Est. spend / waste: ${fmtUsd(report.estimatedCostUsd)} total | ~${fmtUsd(report.estimatedWasteUsd)} recoverable waste`);

  if (report.byAgent.length > 0) {
    out.push("");
    out.push("BY AGENT");
    for (const a of report.byAgent) {
      out.push(
        `  - ${a.agent.padEnd(12)} ${String(a.sessions).padStart(4)} sess | ${String(a.turns).padStart(5)} turns | total ${fmtCompact(a.tokens.totalTokens).padStart(8)} | out ${fmtCompact(a.tokens.outputTokens).padStart(7)} | cache ${fmtPct(a.cacheHitRate).padStart(5)} | ${fmtUsd(a.estimatedCostUsd)}`,
      );
    }
  }

  if (report.byModel.length > 0) {
    out.push("", "BY MODEL");
    for (const m of report.byModel) {
      out.push(`  - ${modelLabel(m.model).padEnd(28)} ${fmtNum(m.tokens.totalTokens).padStart(12)} tok | ${fmtUsd(m.estimatedCostUsd)}`);
    }
  }

  if (report.topSessions.length > 0) {
    out.push("");
    out.push("TOP 5 HEAVIEST SESSIONS");
    for (let i = 0; i < report.topSessions.length; i++) {
      const s = report.topSessions[i]!;
      const label = s.project.length > 36 ? `...${s.project.slice(-33)}` : s.project;
      out.push(
        `  ${i + 1}. [${s.agent}] ${label} — ${fmtCompact(s.tokens.totalTokens)} tok (${s.turns} turns, out ${fmtCompact(s.tokens.outputTokens)}, ${fmtUsd(s.estimatedCostUsd)})`,
      );
    }
  }

  out.push("");
  out.push("STATIC CONTEXT OVERHEAD (RE-SENT EVERY TURN)");
  const cfg = report.configBloat;
  out.push(`  MCP servers       : ${cfg.totalMcpServers} entries (${cfg.uniqueMcpServers} unique) -> ~${fmtNum(cfg.totalMcpTokensPerTurn)} tok/turn`);
  out.push(`  Instruction files : ${cfg.instructionFiles.length} files -> ~${fmtNum(cfg.totalInstructionTokens)} tok/turn`);
  out.push(`  Installed skills  : ${cfg.totalSkills} skills -> ~${fmtNum(cfg.totalSkillIndexTokens)} tok/turn`);
  out.push(`  Total static tax  : ~${fmtNum(cfg.totalStaticTokensPerTurn)} tok/turn (project: ${fmtNum(cfg.projectContextTokens)}, global: ${fmtNum(cfg.globalContextTokens)})`);

  if (cfg.mcpConfigs.length > 0) {
    for (const m of cfg.mcpConfigs) {
      out.push(`    * ${m.source}: ${m.serverCount} servers (~${fmtNum(m.estimatedTokensPerTurn)} tok/turn) [${m.serverNames.join(", ")}]`);
    }
  }
  if (cfg.instructionFiles.length > 0) {
    for (const f of cfg.instructionFiles) {
      out.push(`    * ${f.label} (${f.scope}): ${fmtNum(f.estimatedTokens)} tok (${fmtNum(f.lines)} lines, ${fmtNum(f.chars)} chars)`);
    }
  }

  out.push("");
  out.push("PRIORITIZED OPTIMIZATION PLAN");
  for (let i = 0; i < report.actions.length; i++) {
    const a = report.actions[i]!;
    out.push(`  ${i + 1}. [${a.severity.toUpperCase()}] ${a.title}`);
    out.push(`     ${a.detail}`);
    out.push(`     -> ${a.impact}`);
  }

  out.push("");
  out.push("Tip: run `token-diet audit --agent-prompt` to generate a ready-to-paste prompt for your AI agent.");
  return out.join("\n");
}

export function formatMcpTextReport(cfg: ConfigBloatReport): string {
  const out: string[] = [];
  out.push("token-diet — Static Context & MCP Bloat Report");
  out.push("=".repeat(60));
  out.push(`Per-MCP-server heuristic : ${fmtNum(cfg.tokensPerMcpServer)} tok/turn`);
  out.push(`MCP configs found        : ${cfg.mcpConfigs.length} (${cfg.totalMcpServers} total / ${cfg.uniqueMcpServers} unique servers)`);
  out.push(`MCP schema overhead      : ~${fmtNum(cfg.totalMcpTokensPerTurn)} tok/turn`);
  out.push(`Instruction files        : ${cfg.instructionFiles.length} (~${fmtNum(cfg.totalInstructionTokens)} tok/turn)`);
  out.push(`Installed skills         : ${cfg.totalSkills} (~${fmtNum(cfg.totalSkillIndexTokens)} tok/turn)`);
  out.push(`Total static tax         : ~${fmtNum(cfg.totalStaticTokensPerTurn)} tok/turn`);

  if (cfg.mcpConfigs.length > 0) {
    out.push("");
    out.push("MCP SERVERS (names only — env/secrets never read)");
    for (const m of cfg.mcpConfigs) {
      out.push(`  - ${m.source} (${m.scope}): ${m.serverCount} servers -> ~${fmtNum(m.estimatedTokensPerTurn)} tok/turn`);
      out.push(`    servers: ${m.serverNames.join(", ")}`);
    }
  }

  if (cfg.instructionFiles.length > 0) {
    out.push("");
    out.push("INSTRUCTION FILES");
    for (const f of cfg.instructionFiles) {
      out.push(`  - ${f.label} (${f.scope}): ~${fmtNum(f.estimatedTokens)} tok (${fmtNum(f.lines)} lines) — ${f.filePath}`);
    }
  }

  if (cfg.skillDirs.length > 0) {
    out.push("");
    out.push("SKILL DIRECTORIES");
    for (const d of cfg.skillDirs) {
      out.push(`  - ${d.dirPath} (${d.scope}): ${d.skillCount} skills (~${fmtNum(d.estimatedIndexTokens)} tok)`);
    }
  }

  return out.join("\n");
}

export function formatBudgetTextReport(result: BudgetCheckResult): string {
  const out: string[] = [];
  const status = result.passed ? "PASS" : "FAIL";
  out.push(`token-diet check: ${status}`);
  out.push(`  Project static context : ${fmtNum(result.actualProjectTokens)} / ${fmtNum(result.maxTokens)} tokens/turn`);
  out.push(`  Project MCP servers    : ${result.actualProjectMcpServers} / ${result.maxMcpServers}`);
  if (result.violations.length > 0) {
    out.push("  Violations:");
    for (const v of result.violations) {
      out.push(`    - ${v}`);
    }
  }
  return out.join("\n");
}

export function formatJsonReport(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

export function formatMarkdownPlan(report: AuditReport): string {
  const out: string[] = [];
  out.push(`# Token-Diet Optimization Plan`);
  out.push("");
  out.push(`Generated: \`${report.generatedAt}\` | Window: last \`${report.days}\` days | Filter: \`${report.agentFilter}\``);
  out.push("");
  out.push(`## Baseline Snapshot`);
  out.push("");
  out.push(`| Metric | Value |`);
  out.push(`| :--- | ---: |`);
  out.push(`| Sessions / Turns | ${fmtNum(report.sessionCount)} / ${fmtNum(report.totalTurns)} |`);
  out.push(`| Uncached Input | ${fmtNum(report.tokens.inputTokens)} |`);
  out.push(`| Cache Read | ${fmtNum(report.tokens.cacheReadTokens)} |`);
  out.push(`| Cache Create | ${fmtNum(report.tokens.cacheCreateTokens)} |`);
  out.push(`| Output Tokens | ${fmtNum(report.tokens.outputTokens)} |`);
  out.push(`| Cache Hit Rate | ${fmtPct(report.cacheHitRate)} |`);
  out.push(`| Static Context Tax / Turn | ~${fmtNum(report.configBloat.totalStaticTokensPerTurn)} tok |`);
  out.push(`| Est. Spend / Recoverable Waste | ${fmtUsd(report.estimatedCostUsd)} / ~${fmtUsd(report.estimatedWasteUsd)} |`);
  out.push("");
  if (report.byModel.length > 0) {
    out.push("## BY MODEL", "", "| Model | Tokens | Est. spend |", "| :--- | ---: | ---: |");
    for (const m of report.byModel) {
      const label = modelLabel(m.model).replace(/([\\|`*_~[\]<>])/g, "\\$1");
      out.push(`| ${label} | ${fmtNum(m.tokens.totalTokens)} | ${fmtUsd(m.estimatedCostUsd)} |`);
    }
    out.push("");
  }
  out.push(`## Action Checklist`);
  out.push("");

  for (const a of report.actions) {
    const badge = a.severity.toUpperCase();
    out.push(`- [ ] **[${badge}] ${a.title}**`);
    out.push(`  - Why: ${a.detail}`);
    out.push(`  - Impact: ${a.impact}`);
    if (a.targetPath) {
      out.push(`  - Target: \`${a.targetPath}\``);
    }
  }

  if (report.configBloat.instructionFiles.length > 0) {
    out.push("");
    out.push(`## Instruction Files Inventory`);
    out.push("");
    out.push(`| File | Scope | Lines | Est. Tokens |`);
    out.push(`| :--- | :--- | ---: | ---: |`);
    for (const f of report.configBloat.instructionFiles) {
      out.push(`| \`${f.label}\` | ${f.scope} | ${fmtNum(f.lines)} | ${fmtNum(f.estimatedTokens)} |`);
    }
  }

  if (report.configBloat.mcpConfigs.length > 0) {
    out.push("");
    out.push(`## MCP Server Overhead`);
    out.push("");
    out.push(`| Source | Servers | Est. Tokens/Turn |`);
    out.push(`| :--- | :--- | ---: |`);
    for (const m of report.configBloat.mcpConfigs) {
      out.push(`| ${m.source} | ${m.serverNames.join(", ")} | ~${fmtNum(m.estimatedTokensPerTurn)} |`);
    }
  }

  out.push("");
  return out.join("\n");
}

export function formatAgentPrompt(report: AuditReport): string {
  const topActions = report.actions
    .slice(0, 6)
    .map((a, idx) => {
      const target = a.targetPath ? ` (file: ${a.targetPath})` : "";
      return `${idx + 1}. [${a.severity.toUpperCase()}] ${a.title}${target}\n   - ${a.detail}\n   - Goal: ${a.impact}`;
    })
    .join("\n");

  const mcpSummary =
    report.configBloat.mcpConfigs.length > 0
      ? report.configBloat.mcpConfigs
          .map((m) => `- ${m.source}: ${m.serverCount} servers [${m.serverNames.join(", ")}] (~${fmtNum(m.estimatedTokensPerTurn)} tok/turn)`)
          .join("\n")
      : "- None detected.";

  const instrSummary =
    report.configBloat.instructionFiles.length > 0
      ? report.configBloat.instructionFiles
          .map((f) => `- ${f.label} (${f.scope}): ~${fmtNum(f.estimatedTokens)} tok (${f.lines} lines) — ${f.filePath}`)
          .join("\n")
      : "- None detected.";

  return [
    "You are running a Token-Diet optimization pass on this workspace and agent setup.",
    "Never print, copy, or commit API keys, tokens, or env secrets while inspecting config files.",
    "",
    "### Measured Baseline (from `token-diet audit`)",
    `- Window: last ${report.days} days | Sessions: ${report.sessionCount} | Turns: ${report.totalTurns}`,
    `- Tokens: ${fmtCompact(report.tokens.totalTokens)} total (uncached input: ${fmtCompact(report.tokens.inputTokens)}, cache read: ${fmtCompact(report.tokens.cacheReadTokens)}, output: ${fmtCompact(report.tokens.outputTokens)})`,
    `- Cache hit rate: ${fmtPct(report.cacheHitRate)} | Static per-turn tax: ~${fmtNum(report.configBloat.totalStaticTokensPerTurn)} tokens/turn`,
    "",
    "### Detected Instruction Files",
    instrSummary,
    "",
    "### Detected MCP Configs (server names only)",
    mcpSummary,
    "",
    "### Prioritized Fixes to Propose & Apply Step-by-Step",
    topActions,
    "",
    "### Execution Protocol",
    "1. Install the unified `token-diet` skill (`npx token-diet skill --out .agents/skills/token-diet/SKILL.md`) if not already present.",
    "2. Inspect each flagged instruction file and propose a compressed version that preserves every concrete rule, command, and path while cutting filler/duplication by 40-60%. Ask before overwriting global config files.",
    "3. Review flagged MCP servers with me: disable servers not needed for this repo and keep always-on servers minimal.",
    "4. Re-run `npx token-diet mcp` after edits and show the exact before/after per-turn token reduction.",
  ].join("\n");
}
