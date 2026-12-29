# Security Policy

## Security Model

`token-diet` reads local AI agent logs and MCP/instruction configuration files on the developer's machine. To protect user credentials:
- **Zero network access:** `token-diet` never makes outbound HTTP requests or sends telemetry.
- **Secret exclusion:** MCP config parsers extract **only server names** (`mcpServers` object keys and `[mcp_servers.<name>]` TOML table headers). Environment variables, headers, command arguments, and tokens are never stored in memory structures or emitted in reports (`text`, `json`, `--plan`, or `--agent-prompt`).

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

If you discover a secret-leakage bug, path traversal issue, or parser crash vulnerability:
1. **Do not** open a public issue with sensitive reproduction payloads.
2. Report privately via GitHub Security Advisories on `cancixx/token-diet`.
3. Include reproduction steps and the minimal fixture needed to verify the fix. We aim to respond within 72 hours.
