# Contributing to `token-diet`

Thanks for helping keep AI coding agents lean and fast!

## Design Principles

1. **Zero runtime dependencies.** Everything in `src/` uses Node.js built-ins only (`node:fs`, `node:os`, `node:path`, `node:url`).
2. **100% offline & read-only by default.** Never make network calls. Never store, log, or print API keys, env vars, headers, or credentials from user configs.
3. **Minimal, surgical changes.** Keep code concise, strictly typed, and easy to audit.

## Local Development

```bash
npm install
npm run typecheck
npm test
node dist/cli.js --help
```

## Submitting a Pull Request

1. Pick an open issue (see `docs/good-first-issues.json`) or open a short issue describing your change.
2. Add or update unit tests in `test/token-diet.test.ts` using temporary fixture directories (`fs.mkdtempSync`).
3. Ensure `npm run typecheck` and `npm test` pass with zero errors.
4. Keep PR descriptions concise with before/after CLI output when changing reports.
