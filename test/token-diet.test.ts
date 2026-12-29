import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { checkProjectBudget, runAudit } from "../src/analyzer.js";
import { scanConfigBloat } from "../src/parsers/configs.js";
import { discoverAndParseSessions } from "../src/parsers/sessions.js";
import { formatAgentPrompt, formatMarkdownPlan, formatTextReport } from "../src/plan.js";

const SECRET_CANARY_1 = "sk-ant-api03-SUPER_SECRET_CLAUDE_KEY_999";
const SECRET_CANARY_2 = "ghp_SUPER_SECRET_GITHUB_TOKEN_XYZ123";
const SECRET_CANARY_3 = "Bearer_CODEX_SECRET_987654321";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function makeFixtureEnv(): { root: string; homeDir: string; cwd: string; nowIso: string; nowMs: number } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "token-diet-test-"));
  const homeDir = path.join(root, "home");
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });

  const nowMs = Date.now();
  const nowIso = new Date(nowMs - 60_000).toISOString();

  // 1. Claude Code JSONL (includes streamed duplicate message.id to verify deduplication)
  const claudeLines = [
    JSON.stringify({
      type: "assistant",
      sessionId: "claude-sess-1",
      cwd: "/repo/demo-app",
      timestamp: nowIso,
      message: {
        id: "msg_dup_1",
        model: "claude-sonnet-4-5",
        content: [{ type: "tool_use", name: "Read" }],
        usage: {
          input_tokens: 400,
          cache_creation_input_tokens: 1000,
          cache_read_input_tokens: 2000,
          output_tokens: 50,
          output_tokens_details: { thinking_tokens: 10 },
        },
      },
    }),
    JSON.stringify({
      type: "assistant",
      sessionId: "claude-sess-1",
      cwd: "/repo/demo-app",
      timestamp: nowIso,
      message: {
        id: "msg_dup_1",
        model: "claude-sonnet-4-5",
        content: [{ type: "tool_use", name: "Read" }],
        usage: {
          input_tokens: 500,
          cache_creation_input_tokens: 1000,
          cache_read_input_tokens: 2000,
          output_tokens: 300,
          output_tokens_details: { thinking_tokens: 80 },
        },
      },
    }),
    JSON.stringify({
      type: "assistant",
      sessionId: "claude-sess-1",
      cwd: "/repo/demo-app",
      timestamp: nowIso,
      message: {
        id: "msg_2",
        model: "claude-sonnet-4-5",
        content: [
          { type: "tool_use", name: "Edit" },
          { type: "tool_use", name: "Bash" },
        ],
        usage: {
          input_tokens: 700,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 4000,
          output_tokens: 450,
          output_tokens_details: { thinking_tokens: 120 },
        },
      },
    }),
  ];
  writeFile(path.join(homeDir, ".claude", "projects", "demo-app", "session1.jsonl"), claudeLines.join("\n"));

  // 2. Codex CLI JSONL (cumulative total_token_usage across 2 turns)
  const codexLines = [
    JSON.stringify({
      timestamp: nowIso,
      type: "session_meta",
      payload: { id: "codex-sess-1", cwd: "/repo/codex-proj", model_provider: "openai" },
    }),
    JSON.stringify({
      timestamp: nowIso,
      type: "turn_context",
      payload: { model: "gpt-5-codex" },
    }),
    JSON.stringify({
      timestamp: nowIso,
      type: "response_item",
      payload: { type: "function_call", name: "shell" },
    }),
    JSON.stringify({
      timestamp: nowIso,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 5000,
            cached_input_tokens: 3000,
            cache_write_input_tokens: 200,
            output_tokens: 400,
            reasoning_output_tokens: 150,
          },
          last_token_usage: {
            input_tokens: 5000,
            cached_input_tokens: 3000,
            output_tokens: 400,
            reasoning_output_tokens: 150,
          },
        },
      },
    }),
    JSON.stringify({
      timestamp: nowIso,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 12000,
            cached_input_tokens: 9000,
            cache_write_input_tokens: 500,
            output_tokens: 1100,
            reasoning_output_tokens: 350,
          },
          last_token_usage: {
            input_tokens: 7000,
            cached_input_tokens: 6000,
            output_tokens: 700,
            reasoning_output_tokens: 200,
          },
        },
      },
    }),
  ];
  writeFile(path.join(homeDir, ".codex", "sessions", "2026", "12", "29", "rollout-1.jsonl"), codexLines.join("\n"));

  // 3. Antigravity JSONL
  const agyLines = [
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: nowIso,
      model: "gemini-4-hydrogen-tiered-high",
      input_tokens: 10000,
      cache_read_tokens: 5000,
      output_tokens: 600,
      tool_calls: [{ name: "read_file" }],
    }),
    JSON.stringify({
      step_index: 2,
      type: "PLANNER_RESPONSE",
      created_at: nowIso,
      model: "gemini-4-hydrogen-tiered-high",
      input_tokens: 2000,
      cache_read_tokens: 15000,
      output_tokens: 900,
      tool_calls: [{ name: "edit_file" }, { name: "run_command" }],
    }),
  ];
  writeFile(
    path.join(homeDir, ".gemini", "antigravity", "brain", "conv-abc-123", ".system_generated", "logs", "transcript.jsonl"),
    agyLines.join("\n"),
  );

  // 4. MCP Configs WITH embedded secrets (must NEVER leak into outputs)
  writeFile(
    path.join(homeDir, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        github: { command: "npx", args: ["-y", "mcp-gh"], env: { GITHUB_TOKEN: SECRET_CANARY_2 } },
        postgres: { command: "npx", env: { PGPASSWORD: SECRET_CANARY_1 } },
        slack: { command: "npx" },
        linear: { command: "npx" },
        sentry: { command: "npx" },
        disabledServer: { command: "npx", disabled: true },
      },
    }),
  );

  writeFile(
    path.join(cwd, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        localdb: { command: "node", env: { API_KEY: SECRET_CANARY_1 } },
        stripe: { command: "node", env: { STRIPE_KEY: SECRET_CANARY_2 } },
      },
    }),
  );

  writeFile(
    path.join(homeDir, ".codex", "config.toml"),
    [
      `model = "gpt-5-codex"`,
      `[mcp_servers.obsidian]`,
      `command = "node"`,
      `[mcp_servers.obsidian.env]`,
      `API_TOKEN = "${SECRET_CANARY_3}"`,
      `[mcp_servers.figma]`,
      `url = "https://example.invalid"`,
    ].join("\n"),
  );

  // 5. Bloated CLAUDE.md (8,000 chars = 2,000 tokens) + small AGENTS.md (400 chars = 100 tokens)
  writeFile(path.join(cwd, "CLAUDE.md"), "A".repeat(8000));
  writeFile(path.join(cwd, "AGENTS.md"), "B".repeat(400));

  // 6. Skills directory (3 skills)
  for (const name of ["alpha", "beta", "gamma"]) {
    writeFile(path.join(homeDir, ".agents", "skills", name, "SKILL.md"), `# ${name}\n`);
  }

  return { root, homeDir, cwd, nowIso, nowMs };
}

describe("token-diet core & CLI", () => {
  let fx: ReturnType<typeof makeFixtureEnv>;

  before(() => {
    fx = makeFixtureEnv();
  });

  after(() => {
    fs.rmSync(fx.root, { recursive: true, force: true });
  });

  it("parses Claude Code, Codex CLI, and Antigravity sessions with exact token math", () => {
    const sessions = discoverAndParseSessions({ homeDir: fx.homeDir, days: 30, nowMs: fx.nowMs });
    assert.equal(sessions.length, 3);

    const claude = sessions.find((s) => s.agent === "claude");
    if (!claude) assert.fail("expected claude session");
    // Deduplicated msg_dup_1 (500 in, 2000 cr, 1000 cc, 300 out, 80 think) + msg_2 (700 in, 4000 cr, 0 cc, 450 out, 120 think)
    assert.equal(claude.turns, 2);
    assert.equal(claude.tokens.inputTokens, 1200);
    assert.equal(claude.tokens.cacheReadTokens, 6000);
    assert.equal(claude.tokens.cacheCreateTokens, 1000);
    assert.equal(claude.tokens.outputTokens, 750);
    assert.equal(claude.tokens.thinkingTokens, 200);
    assert.equal(claude.tokens.totalTokens, 8950);
    assert.equal(claude.toolCalls, 3);

    const codex = sessions.find((s) => s.agent === "codex");
    if (!codex) assert.fail("expected codex session");
    // Cumulative max: 12000 input_tokens - 9000 cached = 3000 uncached, 9000 cacheRead, 500 cacheCreate, 1100 output, 350 reasoning
    assert.equal(codex.turns, 2);
    assert.equal(codex.tokens.inputTokens, 3000);
    assert.equal(codex.tokens.cacheReadTokens, 9000);
    assert.equal(codex.tokens.cacheCreateTokens, 500);
    assert.equal(codex.tokens.outputTokens, 1100);
    assert.equal(codex.tokens.thinkingTokens, 350);
    assert.equal(codex.tokens.totalTokens, 13600);
    assert.equal(codex.toolCalls, 1);

    const agy = sessions.find((s) => s.agent === "antigravity");
    if (!agy) assert.fail("expected antigravity session");
    assert.equal(agy.turns, 2);
    assert.equal(agy.tokens.inputTokens, 12000);
    assert.equal(agy.tokens.cacheReadTokens, 20000);
    assert.equal(agy.tokens.outputTokens, 1500);
    assert.equal(agy.tokens.totalTokens, 33500);
    assert.equal(agy.toolCalls, 3);
    assert.equal(agy.serialToolTurns, 1);
  });

  it("filters sessions by --agent flag", () => {
    const onlyClaude = discoverAndParseSessions({ homeDir: fx.homeDir, agent: "claude", days: 30, nowMs: fx.nowMs });
    assert.equal(onlyClaude.length, 1);
    assert.equal(onlyClaude[0]?.agent, "claude");
  });

  it("handles Codex sessions that only report total_tokens", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "token-diet-codex-total-"));
    try {
      const lines = [
        JSON.stringify({
          timestamp: fx.nowIso,
          type: "session_meta",
          payload: { id: "codex-total-only", cwd: "/repo/fallback", model_provider: "openai" },
        }),
        JSON.stringify({
          timestamp: fx.nowIso,
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 0,
                cached_input_tokens: 0,
                output_tokens: 0,
                total_tokens: 42000,
              },
            },
          },
        }),
      ];
      writeFile(path.join(tmpRoot, ".codex", "sessions", "2026", "12", "29", "rollout-total.jsonl"), lines.join("\n"));
      const sessions = discoverAndParseSessions({ homeDir: tmpRoot, agent: "codex", days: 30, nowMs: fx.nowMs });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.tokens.totalTokens, 42000);
      assert.equal(sessions[0]?.tokens.inputTokens, 42000);
      assert.equal(runAudit({ homeDir: tmpRoot, cwd: fx.cwd }).byModel[0]?.model, "unknown");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("scans MCP configs, instruction files, and skills without leaking any secrets", () => {
    const cfg = scanConfigBloat({ homeDir: fx.homeDir, cwd: fx.cwd });

    // ~/.claude.json (5 active, disabledServer skipped), .mcp.json (2), ~/.codex/config.toml (2)
    assert.equal(cfg.totalMcpServers, 9);
    assert.equal(cfg.uniqueMcpServers, 9);
    assert.equal(cfg.totalMcpTokensPerTurn, 9 * 1200);

    // CLAUDE.md = 8000/4 = 2000 tok, AGENTS.md = 400/4 = 100 tok
    assert.equal(cfg.totalInstructionTokens, 2100);
    assert.equal(cfg.totalSkills, 3);
    assert.equal(cfg.projectContextTokens, 2 * 1200 + 2100);

    const serialized = JSON.stringify(cfg);
    assert.ok(!serialized.includes(SECRET_CANARY_1), "Must never leak SECRET_CANARY_1");
    assert.ok(!serialized.includes(SECRET_CANARY_2), "Must never leak SECRET_CANARY_2");
    assert.ok(!serialized.includes(SECRET_CANARY_3), "Must never leak SECRET_CANARY_3");
  });

  it("prices each Claude message once and includes sessions outside the heaviest five", () => {
    const homeDir = path.join(fx.root, "mixed");
    const project = path.join(homeDir, ".claude", "projects", "demo");
    const line = (id: string, model: string, input_tokens: number) =>
      JSON.stringify({ type: "assistant", message: { id, model, usage: { input_tokens } } });
    writeFile(path.join(project, "first.jsonl"), [
      line("a", "opus", 10_000),
      line("a", "opus", 20_000),
      line("b", "haiku", 50_000),
      line("c", "opus", 20_000),
    ].join("\n"));
    for (let i = 0; i < 5; i++) {
      writeFile(path.join(project, i + ".jsonl"), line("d", "haiku", 10_000));
    }

    const report = runAudit({ homeDir, cwd: fx.cwd, agent: "claude" });
    assert.equal(report.topSessions.length, 5);
    assert.deepEqual(report.byModel.map(m => [m.model, m.sessions, m.tokens.totalTokens, m.estimatedCostUsd]), [
      ["haiku", 6, 100_000, 0.08],
      ["opus", 1, 40_000, 0.6],
    ]);
    assert.equal(report.tokens.totalTokens, 140_000);
    assert.equal(report.estimatedCostUsd, 0.68);
    assert.match(formatTextReport(report), /BY MODEL\n\s+- haiku\s+100,000 tok \| \$0\.08/);
    assert.ok(formatMarkdownPlan(report).includes("| opus | 40,000 | $0.60 |"));
  });

  it("attributes only the increase in cumulative Codex counters after a model change", () => {
    const homeDir = path.join(fx.root, "switch");
    const turn = (model: string) => ({ type: "turn_context", payload: { model } });
    const count = (input_tokens: number, cached_input_tokens: number) => ({
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { input_tokens, cached_input_tokens } } },
    });
    const events = [
      turn("gpt-5"), count(100_000, 20_000),
      turn("no-usage"), count(100_000, 20_000),
      turn("mini"), count(160_000, 30_000),
    ];
    writeFile(path.join(homeDir, ".codex", "sessions", "switch.jsonl"), events.map(e => JSON.stringify(e)).join("\n"));
    const report = runAudit({ homeDir, cwd: fx.cwd });
    assert.deepEqual(report.byModel.map(m => [m.model, m.tokens.inputTokens, m.tokens.cacheReadTokens, m.estimatedCostUsd]), [
      ["gpt-5", 80_000, 20_000, 0.205],
      ["mini", 50_000, 10_000, 0.0408],
    ]);
    assert.equal(report.tokens.totalTokens, 160_000);
    assert.equal(report.estimatedCostUsd, 0.25);

    // A cache update for the previous model arrived late. Only the session split is known.
    events.push(turn("other"), count(160_000, 40_000));
    writeFile(path.join(homeDir, ".codex", "sessions", "switch.jsonl"), events.map(e => JSON.stringify(e)).join("\n"));
    const late = runAudit({ homeDir, cwd: fx.cwd });
    assert.deepEqual(late.byModel.map(m => m.model), ["unknown"]);
    assert.equal(late.tokens.inputTokens, 120_000);
    assert.equal(late.tokens.totalTokens, 160_000);
  });

  it("omits empty model tables and keeps unusual labels in one Markdown cell", () => {
    const homeDir = path.join(fx.root, "labels");
    const empty = runAudit({ homeDir, cwd: fx.cwd });
    assert.deepEqual(empty.byModel, []);
    assert.ok(!formatTextReport(empty).includes("BY MODEL"));
    assert.ok(!formatMarkdownPlan(empty).includes("BY MODEL"));

    const planner = (model?: string) => JSON.stringify({ type: "PLANNER_RESPONSE", model, input_tokens: 12 });
    writeFile(path.join(homeDir, ".gemini", "antigravity", "brain", "c", ".system_generated", "logs", "transcript.jsonl"),
      [planner("test|v2\nfast"), planner()].join("\n"));
    const report = runAudit({ homeDir, cwd: fx.cwd });
    assert.ok(report.byModel.some(m => m.model === "unknown" && m.tokens.totalTokens === 12));
    assert.ok(formatMarkdownPlan(report).includes("| test\\|v2 fast | 12 |"));
    assert.ok(formatTextReport(report).includes("test|v2 fast"));
  });

  it("computes full audit metrics, prioritized optimization actions, and agent prompt with zero secret leakage", () => {
    const report = runAudit({ homeDir: fx.homeDir, cwd: fx.cwd, days: 30, nowMs: fx.nowMs });

    assert.equal(report.sessionCount, 3);
    assert.equal(report.totalTurns, 6);
    assert.equal(report.tokens.inputTokens, 16200);
    assert.equal(report.tokens.cacheReadTokens, 35000);
    assert.equal(report.tokens.cacheCreateTokens, 1500);
    assert.equal(report.tokens.outputTokens, 3350);
    assert.equal(report.tokens.totalTokens, 56050);
    assert.deepEqual(report.byModel.map(m => [m.model, m.tokens.totalTokens, m.estimatedCostUsd]), [
      ["gemini-4-hydrogen-tiered-high", 33500, 0.0325],
      ["gpt-5-codex", 13600, 0.022],
      ["claude-sonnet-4-5", 8950, 0.0204],
    ]);

    // Should flag ~/.claude.json MCP bloat (5 servers) AND CLAUDE.md bloat (2000 tokens)
    assert.ok(report.actions.some((a) => a.category === "mcp"));
    assert.ok(report.actions.some((a) => a.category === "instructions" && a.title.includes("CLAUDE.md")));

    const allOutputs = [
      formatTextReport(report),
      JSON.stringify(report),
      formatMarkdownPlan(report),
      formatAgentPrompt(report),
    ].join("\n");

    assert.ok(allOutputs.includes("Token-Diet"), "Markdown plan / agent prompt should include Token-Diet guidance");
    assert.ok(!allOutputs.includes(SECRET_CANARY_1));
    assert.ok(!allOutputs.includes(SECRET_CANARY_2));
    assert.ok(!allOutputs.includes(SECRET_CANARY_3));
  });

  it("enforces project static context budgets for CI checks", () => {
    // Project context is 4500 tokens (2400 MCP + 2100 instructions) and 2 MCP servers
    const failRes = checkProjectBudget({ homeDir: fx.homeDir, cwd: fx.cwd, maxTokens: 4000, maxMcpServers: 4 });
    assert.equal(failRes.passed, false);
    assert.equal(failRes.actualProjectTokens, 4500);
    assert.equal(failRes.violations.length, 1);

    const passRes = checkProjectBudget({ homeDir: fx.homeDir, cwd: fx.cwd, maxTokens: 5000, maxMcpServers: 4 });
    assert.equal(passRes.passed, true);
    assert.equal(passRes.violations.length, 0);
  });

  it("executes built CLI subcommands with expected exit codes and outputs", () => {
    const cliPath = path.resolve("dist", "cli.js");

    // --version
    const ver = execFileSync(process.execPath, [cliPath, "--version"], { encoding: "utf8" }).trim();
    assert.equal(ver, "0.1.0");

    // audit --json + --plan
    const planOut = path.join(fx.root, "OUT_PLAN.md");
    const jsonOut = execFileSync(
      process.execPath,
      [cliPath, "audit", "--home", fx.homeDir, "--cwd", fx.cwd, "--format", "json", "--plan", planOut],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(jsonOut) as ReturnType<typeof runAudit>;
    assert.equal(parsed.sessionCount, 3);
    assert.equal(parsed.tokens.totalTokens, 56050);
    assert.ok(fs.existsSync(planOut));
    assert.ok(fs.readFileSync(planOut, "utf8").includes("# Token-Diet Optimization Plan"));
    assert.equal(parsed.byModel.length, 3);
    assert.ok(fs.readFileSync(planOut, "utf8").includes("## BY MODEL"));

    // audit --agent-prompt
    const promptOut = execFileSync(
      process.execPath,
      [cliPath, "audit", "--home", fx.homeDir, "--cwd", fx.cwd, "--agent-prompt"],
      { encoding: "utf8" },
    );
    assert.ok(promptOut.includes("Execution Protocol"));
    assert.ok(!promptOut.includes(SECRET_CANARY_1));

    // skill --out
    const skillDest = path.join(fx.root, "exported", "SKILL.md");
    execFileSync(process.execPath, [cliPath, "skill", "--out", skillDest], { encoding: "utf8" });
    assert.ok(fs.readFileSync(skillDest, "utf8").includes("First-Run Self-Audit Protocol"));

    // check failing budget exits with code 1
    let exitCode = 0;
    try {
      execFileSync(
        process.execPath,
        [cliPath, "check", "--home", fx.homeDir, "--cwd", fx.cwd, "--max-tokens", "3000"],
        { encoding: "utf8", stdio: "pipe" },
      );
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? 0;
    }
    assert.equal(exitCode, 1);

    // unknown command exits with code 2
    let badCode = 0;
    try {
      execFileSync(process.execPath, [cliPath, "nonexistent"], { encoding: "utf8", stdio: "pipe" });
    } catch (err) {
      badCode = (err as { status?: number }).status ?? 0;
    }
    assert.equal(badCode, 2);
  });
});
