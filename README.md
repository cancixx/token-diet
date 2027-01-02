# token-diet

**Put your AI coding agents on a token diet.**

Zero-dependency CLI, GitHub Action, and Unified Meta-Skill that audits **both input and output token burn** across **Claude Code**, **Codex CLI**, **Antigravity**, **Cursor**, and **OpenCode** — 100% offline, read-only, never prints secrets.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js >= 18.3](https://img.shields.io/badge/node-%3E%3D18.3-brightgreen.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-blue.svg)](package.json)

---

## Why `token-diet`?

Most coding-agent bills aren't blown by a single huge prompt — they bleed out from silent multipliers:

1. **Static Context Tax (re-sent every turn):** 8 idle MCP servers (~9,600 schema tokens/turn) + a 3,500-token `CLAUDE.md` + 90 installed skill descriptions = **~17,000 tokens paid before you even type a word**, multiplied by 30 turns.
2. **Cache Invalidation:** low prompt cache hit rates turn $0.30/M cached reads into $3.00–$15.00/M uncached input.
3. **Output Bloat:** verbose recaps, speculative abstractions, and serial 1-tool-per-turn loops burn 4–5× pricier output tokens.

`token-diet` measures your real local session logs + config files in milliseconds, ranks the exact sinks, and hands you either a **Markdown optimization checklist** or a **ready-to-paste `--agent-prompt`** so your own agent fixes the bloat step-by-step.

---

## Quick Start

Published on npm as **`@cancixx/token-diet`** (binary: `token-diet`):

```bash
# 1. Run a full 30-day audit across Claude Code, Codex CLI, Antigravity + MCP/instruction bloat
npx @cancixx/token-diet audit

# 2. Audit a single repo with case-insensitive --project filtering
npx @cancixx/token-diet audit --project my-app

# 3. Generate a ready-to-feed prompt for your AI agent to trim identified sinks
npx @cancixx/token-diet audit --agent-prompt

# 4. Export a Markdown optimization checklist (includes BY MODEL breakdown)
npx @cancixx/token-diet audit --days 14 --plan TOKEN_DIET_PLAN.md

# 5. Scan only static MCP + CLAUDE.md / AGENTS.md / skills overhead
npx @cancixx/token-diet mcp

# 6. Install the Unified Token-Diet Meta-Skill into your project
npx @cancixx/token-diet skill --out .agents/skills/token-diet/SKILL.md
```

---

## Example Output

```text
token-diet v0.2.0 — AI Agent Token Audit (last 30d, agent=all)
========================================================================

SESSION USAGE SUMMARY
  Sessions analyzed : 42 (618 turns, 944 tool calls)
  Uncached input    : 1.84M (1,840,120)
  Cache read        : 14.20M (14,200,500)
  Cache create      : 920.4K (920,400)
  Output tokens     : 312.6K (312,600) [thinking: 84.1K]
  Total tokens      : 17.27M (17,273,620)
  Cache hit rate    : 83.7% | Output/Input ratio: 1.8%
  Est. spend / waste: $18.42 total | ~$5.95 recoverable waste

BY MODEL
  - claude-sonnet-4-5                  412 turns | total   11.40M | in   1.10M | cache    9.40M | out  210.0K | $12.15
  - gpt-5-codex                        206 turns | total    5.87M | in  740.1K | cache    4.80M | out  102.6K | $6.27

STATIC CONTEXT OVERHEAD (RE-SENT EVERY TURN)
  MCP servers       : 9 entries (7 unique) -> ~10,800 tok/turn
  Instruction files : 3 files -> ~4,420 tok/turn
  Installed skills  : 64 skills -> ~2,880 tok/turn
  Total static tax  : ~18,100 tok/turn (project: 5,200, global: 12,900)

PRIORITIZED OPTIMIZATION PLAN
  1. [HIGH] Trim idle MCP servers in Claude Code (~/.claude.json)
     7 active servers (github, postgres, slack, ...) inject ~8,400 schema tokens every turn.
     -> Keep only 1-2 always-on servers to save ~6,000 tokens/turn.
  2. [HIGH] Compress CLAUDE.md (3,410 tok / 290 lines)
     Loaded into system context on every session turn. Trim prose and move reference docs on-demand.
     -> Compressing to <=900 tokens saves ~2,510 tokens/turn.
  3. [HIGH] High output token burn (312,600 output tokens)
     Output tokens cost 4-5x more than input tokens.
     -> Install the token-diet skill (minimal diffs + terse replies) to cut output tokens by 35-55%.
```

---

## Supported Real-World Schemas (100% Offline & Read-Only)

| Source | Path | What is read |
| :--- | :--- | :--- |
| **Claude Code** | `~/.claude/projects/*/*.jsonl` | `assistant` turns (`message.model`, `message.usage` incl. cache create/read & thinking tokens; deduplicated by `message.id`) |
| **Codex CLI** | `~/.codex/sessions/**/*.jsonl` | `session_meta`, `turn_context`, and `event_msg` `token_count` (`total_token_usage` / `last_token_usage` incl. cached & reasoning tokens) |
| **Antigravity** | `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` | `PLANNER_RESPONSE` (`model`, `input_tokens`, `cache_read_tokens`, `output_tokens`, `tool_calls`) |
| **MCP Configs** | `~/.claude.json`, `.mcp.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, `~/.gemini/antigravity/mcp_config.json` | **Server names only** — env vars, headers, args, and credentials are never stored or printed |
| **Instructions & Skills** | `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `~/.claude/CLAUDE.md`, `~/.agents/skills`, `~/.claude/skills` | Exact character/line count and token footprint (`Math.ceil(chars / 4)`) |

---

## GitHub Action (PR Context-Budget Gate)

Stop `CLAUDE.md`, `AGENTS.md`, and `.mcp.json` from silently ballooning in PRs:

```yaml
name: Token Budget Gate
on: [pull_request]

jobs:
  token-diet:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cancixx/token-diet@v1
        with:
          max-tokens: '4000'
          max-mcp-servers: '4'
          format: 'github' # emits ::error file=...:: and ::warning file=...:: PR annotations
```

Exit codes:
- `0` — within budget
- `1` — project static context or MCP server count exceeded budget
- `2` — invalid CLI flags

---

## Unified Meta-Skill (`skills/token-diet/SKILL.md`)

Install into any agent harness (`skills.sh`, Claude Code, Codex CLI, Antigravity, Cursor, OpenCode):

```bash
npx @cancixx/token-diet skill --out .agents/skills/token-diet/SKILL.md
```

Combines five proven mechanisms into one lightweight skill:
1. **First-Run Self-Audit Protocol** (`npx @cancixx/token-diet audit --agent-prompt`)
2. **Minimal-Diff Engineering** (smallest complete fix, zero speculative abstractions)
3. **Ultra-Terse High-Signal Output** (answer first, exact paths/commands/numbers, zero ceremony)
4. **Parallel Tool Batching & Bounded Reads** (cut turn count & protect prompt cache)
5. **MCP Minimum-Load Hygiene** (mount only task-needed servers)

---

## CLI Reference

```text
token-diet audit [--days N] [--agent all|claude|codex|antigravity]
                 [--project <substring>] [--home <dir>] [--cwd <dir>]
                 [--mcp-tokens N] [--plan <path>] [--agent-prompt]
                 [--format text|json]

token-diet mcp   [--home <dir>] [--cwd <dir>] [--mcp-tokens N]
                 [--format text|json]

token-diet check [--cwd <dir>] [--max-tokens N] [--max-mcp-servers N]
                 [--mcp-tokens N] [--format text|json|github]

token-diet skill [--out <path>]
```

---

## Security & Privacy

- **100% offline:** makes zero network requests.
- **Strictly read-only** during `audit`, `mcp`, and `check` (only `--plan` and `skill --out` write user-specified files).
- **Zero secret exposure:** MCP parsers extract only server keys (`mcpServers` keys or `[mcp_servers.<name>]` headers) and discard all `env`, `headers`, `args`, and credential values.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

---

## Contributing

Contributions are welcome! Check [docs/good-first-issues.json](docs/good-first-issues.json) for 10 bite-sized starter issues and read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 cancixx
