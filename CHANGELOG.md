# Changelog

All notable changes to `token-diet` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-29

### Added
- Zero-dependency ESM TypeScript CLI (`token-diet`) supporting Node 18+.
- Offline, read-only session parsers for **Claude Code** (`~/.claude/projects/*/*.jsonl`), **Codex CLI** (`~/.codex/sessions/**/*.jsonl`), and **Antigravity** (`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`).
- Secret-safe static context scanner (`token-diet mcp`) for MCP server configs (`~/.claude.json`, `.mcp.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, `~/.gemini/antigravity/mcp_config.json`), instruction files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`), and installed skill directories.
- Prioritized Optimization Plan engine with terminal reports (`--format text`), machine-readable JSON (`--format json`), Markdown checklists (`--plan <path>`), and ready-to-feed AI agent prompts (`--agent-prompt`).
- Unified Meta-Skill (`skills/token-diet/SKILL.md`) exportable via `token-diet skill [--out <path>]`.
- Composite GitHub Action (`action.yml`) and `token-diet check` command to fail PRs when repository context bloat exceeds configurable token or MCP server budgets.
