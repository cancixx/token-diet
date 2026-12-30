#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { checkProjectBudget, PACKAGE_VERSION, runAudit } from "./analyzer.js";
import { DEFAULT_TOKENS_PER_MCP_SERVER, scanConfigBloat } from "./parsers/configs.js";
import {
  formatAgentPrompt,
  formatBudgetGithubAnnotations,
  formatBudgetTextReport,
  formatJsonReport,
  formatMarkdownPlan,
  formatMcpTextReport,
  formatTextReport,
} from "./plan.js";
import type { AgentFilter } from "./types.js";

const HELP_TEXT = `token-diet v${PACKAGE_VERSION} — Input + Output Token Optimizer for AI Coding Agents

Usage:
  token-diet audit [options]     Audit Claude Code, Codex CLI & Antigravity sessions + static bloat
  token-diet mcp [options]       Scan MCP configs, CLAUDE.md/AGENTS.md & skill overhead (read-only)
  token-diet check [options]     CI gate: fail if project context bloat exceeds token/MCP budgets
  token-diet skill [--out path]  Print or write the unified token-diet SKILL.md

Audit options:
  --days <N>                     Lookback window in days (default: 30; 0 = all time)
  --agent <filter>               all | claude | codex | antigravity (default: all)
  --project <substring>          Case-insensitive filter matching session project/path
  --home <dir>                   Override home directory (useful for testing)
  --cwd <dir>                    Override project working directory
  --mcp-tokens <N>               Estimated tokens per MCP server/turn (default: ${DEFAULT_TOKENS_PER_MCP_SERVER})
  --plan <path>                  Write Markdown optimization plan to file
  --agent-prompt                 Output a ready-to-feed prompt for your AI agent
  --format <text|json>           Output format (default: text)

Check / MCP options:
  --max-tokens <N>               Max project static context tokens/turn (default: 4000)
  --max-mcp-servers <N>          Max project .mcp.json servers (default: 4)
  --format <text|json|github>    Output format (check supports github annotations; default: text)

Global flags:
  -v, --version                  Print version
  -h, --help                     Show this help
`;

function parseIntFlag(val: string | undefined, name: string): number {
  if (val === undefined) throw new Error(`Missing value for ${name}`);
  const parsed = Number.parseInt(val, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid non-negative integer for ${name}: ${val}`);
  }
  return parsed;
}

function getValue(args: string[], idx: number, flag: string): string {
  const next = args[idx + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return next;
}

function readBundledSkill(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "skills", "token-diet", "SKILL.md"),
    path.resolve(here, "..", "..", "skills", "token-diet", "SKILL.md"),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return fs.readFileSync(cand, "utf8");
    }
  }
  throw new Error("Bundled skills/token-diet/SKILL.md not found.");
}

export function runCli(argv: string[]): number {
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (argv.includes("-v") || argv.includes("--version")) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const command = argv[0];
  const rest = argv.slice(1);

  if (command === "audit") {
    let days = 30;
    let agent: AgentFilter = "all";
    let project: string | undefined;
    let homeDir: string | undefined;
    let cwd: string | undefined;
    let tokensPerMcpServer = DEFAULT_TOKENS_PER_MCP_SERVER;
    let planPath: string | undefined;
    let agentPrompt = false;
    let format: "text" | "json" = "text";

    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--days") {
        days = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--agent") {
        const val = getValue(rest, i, arg);
        if (val !== "all" && val !== "claude" && val !== "codex" && val !== "antigravity") {
          throw new Error(`Invalid --agent value: ${val}. Use all|claude|codex|antigravity.`);
        }
        agent = val;
        i++;
      } else if (arg === "--project") {
        project = getValue(rest, i, arg);
        i++;
      } else if (arg === "--home") {
        homeDir = getValue(rest, i, arg);
        i++;
      } else if (arg === "--cwd") {
        cwd = getValue(rest, i, arg);
        i++;
      } else if (arg === "--mcp-tokens") {
        tokensPerMcpServer = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--plan") {
        planPath = getValue(rest, i, arg);
        i++;
      } else if (arg === "--agent-prompt") {
        agentPrompt = true;
      } else if (arg === "--format") {
        const val = getValue(rest, i, arg);
        if (val !== "text" && val !== "json") {
          throw new Error(`Invalid --format value: ${val}. Use text|json.`);
        }
        format = val;
        i++;
      } else {
        throw new Error(`Unknown option for audit: ${arg}`);
      }
    }

    const report = runAudit({ days, agent, project, homeDir, cwd, tokensPerMcpServer });

    if (planPath) {
      const resolvedPlan = path.resolve(planPath);
      fs.mkdirSync(path.dirname(resolvedPlan), { recursive: true });
      fs.writeFileSync(resolvedPlan, formatMarkdownPlan(report), "utf8");
    }

    if (agentPrompt) {
      process.stdout.write(`${formatAgentPrompt(report)}\n`);
    } else if (format === "json") {
      process.stdout.write(`${formatJsonReport(report)}\n`);
    } else {
      process.stdout.write(`${formatTextReport(report)}\n`);
    }
    return 0;
  }

  if (command === "mcp") {
    let homeDir: string | undefined;
    let cwd: string | undefined;
    let tokensPerMcpServer = DEFAULT_TOKENS_PER_MCP_SERVER;
    let format: "text" | "json" = "text";

    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--home") {
        homeDir = getValue(rest, i, arg);
        i++;
      } else if (arg === "--cwd") {
        cwd = getValue(rest, i, arg);
        i++;
      } else if (arg === "--mcp-tokens") {
        tokensPerMcpServer = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--format") {
        const val = getValue(rest, i, arg);
        if (val !== "text" && val !== "json") {
          throw new Error(`Invalid --format value: ${val}. Use text|json.`);
        }
        format = val;
        i++;
      } else {
        throw new Error(`Unknown option for mcp: ${arg}`);
      }
    }

    const cfg = scanConfigBloat({ homeDir, cwd, tokensPerMcpServer });
    process.stdout.write(`${format === "json" ? formatJsonReport(cfg) : formatMcpTextReport(cfg)}\n`);
    return 0;
  }

  if (command === "check") {
    let homeDir: string | undefined;
    let cwd: string | undefined;
    let tokensPerMcpServer = DEFAULT_TOKENS_PER_MCP_SERVER;
    let maxTokens = 4000;
    let maxMcpServers = 4;
    let format: "text" | "json" | "github" = "text";

    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--home") {
        homeDir = getValue(rest, i, arg);
        i++;
      } else if (arg === "--cwd") {
        cwd = getValue(rest, i, arg);
        i++;
      } else if (arg === "--mcp-tokens") {
        tokensPerMcpServer = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--max-tokens") {
        maxTokens = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--max-mcp-servers") {
        maxMcpServers = parseIntFlag(getValue(rest, i, arg), arg);
        i++;
      } else if (arg === "--format") {
        const val = getValue(rest, i, arg);
        if (val !== "text" && val !== "json" && val !== "github") {
          throw new Error(`Invalid --format value: ${val}. Use text|json|github.`);
        }
        format = val;
        i++;
      } else {
        throw new Error(`Unknown option for check: ${arg}`);
      }
    }

    const result = checkProjectBudget({ homeDir, cwd, tokensPerMcpServer, maxTokens, maxMcpServers });
    const rendered =
      format === "json"
        ? formatJsonReport(result)
        : format === "github"
          ? formatBudgetGithubAnnotations(result, cwd)
          : formatBudgetTextReport(result);
    process.stdout.write(`${rendered}\n`);
    return result.passed ? 0 : 1;
  }

  if (command === "skill") {
    let outPath: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--out") {
        outPath = getValue(rest, i, arg);
        i++;
      } else {
        throw new Error(`Unknown option for skill: ${arg}`);
      }
    }

    const skillContent = readBundledSkill();
    if (outPath) {
      const resolved = path.resolve(outPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, skillContent, "utf8");
      process.stdout.write(`Wrote token-diet SKILL.md to ${resolved}\n`);
    } else {
      process.stdout.write(skillContent);
    }
    return 0;
  }

  throw new Error(`Unknown command: ${command}. Run \`token-diet --help\` for usage.`);
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const code = runCli(process.argv.slice(2));
    process.exitCode = code;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`token-diet error: ${message}\n`);
    process.exitCode = 2;
  }
}
