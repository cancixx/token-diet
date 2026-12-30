# Changelog

All notable changes to `token-diet` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-30

### Added
- Per-model token and cost breakdown (`AuditReport.byModel`) aggregating `inputTokens`, `cacheReadTokens`, `cacheCreateTokens`, `outputTokens`, `totalTokens`, `turns`, and `estCostUsd` by model, rendered in a `BY MODEL` section in both `formatTextReport()` and `formatMarkdownPlan()` (closes #3).
- `--project <substring>` case-insensitive filter on `token-diet audit` matching `session.project` and `session.filePath` so developers can audit a single repository.
- `--format github` output mode on `token-diet check` (and `action.yml`) emitting `::error file=...::` and `::warning file=...::` GitHub Actions workflow annotations when static context tokens or MCP server counts exceed or approach budget (closes #5).

### Fixed
- Codex CLI parser now prefers explicit `turn_context` / `session_meta` model names over the `model_provider` fallback for accurate per-model attribution and cost estimation.

## [0.1.0] - 2026-12-29

### Added
- Zero-dependency ESM TypeScript CLI (`token-diet`) supporting Node 18+.
- Offline, read-only session parsers for **Claude Code** (`~/.claude/projects/*/*.jsonl`), **Codex CLI** (`~/.codex/sessions/**/*.jsonl`), and **Antigravity** (`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`).
- Secret-safe static context scanner (`token-diet mcp`) for MCP server configs (`~/.claude.json`, `.mcp.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, `~/.gemini/antigravity/mcp_config.json`), instruction files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`), and installed skill directories.
- Prioritized Optimization Plan engine with terminal reports (`--format text`), machine-readable JSON (`--format json`), Markdown checklists (`--plan <path>`), and ready-to-feed AI agent prompts (`--agent-prompt`).
- Unified Meta-Skill (`skills/token-diet/SKILL.md`) exportable via `token-diet skill [--out <path>]`.
- Composite GitHub Action (`action.yml`) and `token-diet check` command to fail PRs when repository context bloat exceeds configurable token or MCP server budgets.
