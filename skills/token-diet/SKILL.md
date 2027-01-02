---
name: token-diet
description: Unified input + output token optimizer for AI coding agents (Claude Code, Codex CLI, Antigravity, Cursor, OpenCode). Enforces minimal diffs, ultra-terse high-signal replies, parallel tool batching, MCP minimum-load hygiene, and a first-run self-audit protocol.
---

# token-diet — Unified Input + Output Token Optimizer

Cut AI coding agent token spend by 40–70% without sacrificing correctness. Every rule below targets a real billing multiplier: **re-sent input context** (turns × static prefix) and **expensive output tokens** (4–5× input price).

---

## 1. First-Run Self-Audit Protocol

When activated in a new repository or when the user asks to optimize/audit token usage:

1. Run the offline local audit and generate a targeted optimization prompt:
   ```bash
   npx --yes @cancixx/token-diet audit --agent-prompt
   ```
2. Inspect the top measured sinks:
   - Static per-turn tax (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, installed skill count)
   - Idle MCP servers configured in `.mcp.json`, `~/.claude.json`, `~/.codex/config.toml`, `~/.cursor/mcp.json`, or `~/.gemini/antigravity/mcp_config.json`
   - Low cache-hit sessions, serial single-tool turns, and marathon sessions (40+ turns)
3. Present a concrete, ranked before/after optimization plan:
   - Propose exact trims to bloated project instruction files (keep every concrete rule, path, and command; delete fluff and duplicated prose).
   - Flag idle MCP servers to disable per-project or globally.
   - Ask before modifying global user config files. Never print or expose API keys, tokens, or env values.
4. Re-run `npx --yes @cancixx/token-diet mcp` after approved edits to prove the per-turn token reduction.

---

## 2. Minimal-Diff Engineering (Kill Output Bloat)

- Write the **smallest complete change** that solves the root problem.
- Reuse existing helpers, types, and patterns; never introduce speculative abstractions, single-use wrappers, or unrequested flags.
- Touch only files directly tied to the task. Do not reformat, rename, or "clean up" unrelated code.
- If a 200-line patch can be cleanly written in 50 lines, rewrite it to 50.
- Remove imports/variables orphaned by your own edit; leave pre-existing dead code alone unless asked.

---

## 3. Ultra-Terse High-Signal Output

- **Answer first.** Zero preamble ("Sure!", "Great question!", "Let me help you with that"), zero closing fluff, zero restating the prompt.
- Keep every technical fact exact: file paths, line numbers, symbols, commands, exit codes, error strings, and test counts.
- Prefer compact bullets or a 1–3 line verdict over multi-paragraph recaps.
- Switch to full natural prose **only** for user-facing creative/copy deliverables, security warnings, or genuinely ambiguous decisions that need user clarification.

---

## 4. Parallel Tool Batching & Bounded Reads (Kill Input Re-Send Multipliers)

Every extra model turn re-sends the entire conversation prefix. Fewer turns = massive input savings.

- **Batch independent calls in parallel:** emit all independent file reads, searches, and edits in the same turn instead of serial 1-by-1 loops.
- **Read only what you need:** read whole files when concise (`<=800` lines), or use targeted line ranges (`StartLine`/`EndLine`) on large files. Never dump multi-KB logs into context.
- **Bound shell output:** pipe noisy commands through `head`, `tail`, `grep`, `--stat`, or compact test reporters.
- **Protect prompt cache:** avoid mid-session model switching, avoid dumping raw screenshots into long (>150k token) sessions, and compact or start a fresh session around 15–20 turns / 150k tokens.

---

## 5. MCP Minimum-Load Hygiene

Every mounted MCP server injects ~1,000–2,000 schema tokens on **every single turn**, even when idle.

- Keep at most 1–2 always-on servers globally.
- Move repo-specific servers into project `.mcp.json` or mount them only for the task, then remove/disable when done.
- Gate PRs against context creep with the `token-diet` GitHub Action (`npx --yes @cancixx/token-diet check --max-tokens 4000 --max-mcp-servers 4`).
