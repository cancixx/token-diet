import { scanConfigBloat } from "./parsers/configs.js";
import { discoverAndParseSessions } from "./parsers/sessions.js";
import type {
  ActionSeverity,
  AgentKind,
  AgentSummary,
  AuditOptions,
  AuditReport,
  BudgetCheckResult,
  ConfigBloatReport,
  ConfigScanOptions,
  ModelSummary,
  OptimizationAction,
  SessionRecord,
  TokenTotals,
} from "./types.js";

export const PACKAGE_VERSION = "0.2.0";

function emptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
  };
}

function addTotals(target: TokenTotals, src: TokenTotals): void {
  target.inputTokens += src.inputTokens;
  target.cacheReadTokens += src.cacheReadTokens;
  target.cacheCreateTokens += src.cacheCreateTokens;
  target.outputTokens += src.outputTokens;
  target.thinkingTokens += src.thinkingTokens;
  target.totalTokens += src.totalTokens;
}

function computeCacheHitRate(tokens: TokenTotals): number {
  const promptTotal = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreateTokens;
  if (promptTotal === 0) return 0;
  return Math.round((tokens.cacheReadTokens / promptTotal) * 10000) / 10000;
}

function buildAgentSummaries(sessions: SessionRecord[]): AgentSummary[] {
  const map = new Map<AgentKind, { sessions: number; turns: number; tokens: TokenTotals; cost: number }>();

  for (const s of sessions) {
    let bucket = map.get(s.agent);
    if (!bucket) {
      bucket = { sessions: 0, turns: 0, tokens: emptyTotals(), cost: 0 };
      map.set(s.agent, bucket);
    }
    bucket.sessions += 1;
    bucket.turns += s.turns;
    addTotals(bucket.tokens, s.tokens);
    bucket.cost += s.estimatedCostUsd;
  }

  return [...map.entries()]
    .map(([agent, b]) => ({
      agent,
      sessions: b.sessions,
      turns: b.turns,
      tokens: b.tokens,
      cacheHitRate: computeCacheHitRate(b.tokens),
      estimatedCostUsd: Math.round(b.cost * 100) / 100,
    }))
    .sort((a, b) => b.tokens.totalTokens - a.tokens.totalTokens);
}

function buildModelSummaries(sessions: SessionRecord[]): ModelSummary[] {
  const map = new Map<
    string,
    {
      sessions: number;
      turns: number;
      inputTokens: number;
      cacheReadTokens: number;
      cacheCreateTokens: number;
      outputTokens: number;
      totalTokens: number;
      estCostUsd: number;
    }
  >();

  for (const s of sessions) {
    const model = s.models[0] ?? "unknown";
    let bucket = map.get(model);
    if (!bucket) {
      bucket = {
        sessions: 0,
        turns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheCreateTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estCostUsd: 0,
      };
      map.set(model, bucket);
    }
    bucket.sessions += 1;
    bucket.turns += s.turns;
    bucket.inputTokens += s.tokens.inputTokens;
    bucket.cacheReadTokens += s.tokens.cacheReadTokens;
    bucket.cacheCreateTokens += s.tokens.cacheCreateTokens;
    bucket.outputTokens += s.tokens.outputTokens;
    bucket.totalTokens += s.tokens.totalTokens;
    bucket.estCostUsd += s.estimatedCostUsd;
  }

  return [...map.entries()]
    .map(([model, b]) => ({
      model,
      sessions: b.sessions,
      turns: b.turns,
      inputTokens: b.inputTokens,
      cacheReadTokens: b.cacheReadTokens,
      cacheCreateTokens: b.cacheCreateTokens,
      outputTokens: b.outputTokens,
      totalTokens: b.totalTokens,
      estCostUsd: Math.round(b.estCostUsd * 10000) / 10000,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.estCostUsd - a.estCostUsd);
}

function fmtEn(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

const SEVERITY_ORDER: Record<ActionSeverity, number> = { high: 0, medium: 1, low: 2 };

function generateOptimizationPlan(
  sessions: SessionRecord[],
  totals: TokenTotals,
  cacheHitRate: number,
  outputToInputRatio: number,
  totalTurns: number,
  configBloat: ConfigBloatReport,
): { actions: OptimizationAction[]; estimatedWasteUsd: number } {
  const actions: OptimizationAction[] = [];
  let wasteUsd = 0;

  // 1. MCP Server Schema Overhead
  for (const cfg of configBloat.mcpConfigs) {
    if (cfg.serverCount >= 4) {
      const removable = Math.max(1, cfg.serverCount - 2);
      const savePerTurn = removable * configBloat.tokensPerMcpServer;
      const turnMultiplier = Math.max(totalTurns, 100);
      const estUsd = Math.round(((savePerTurn * turnMultiplier) / 1_000_000) * 1.5 * 100) / 100;
      wasteUsd += estUsd;
      actions.push({
        id: `mcp-trim-${cfg.scope}-${cfg.serverCount}`,
        severity: cfg.serverCount >= 7 ? "high" : "medium",
        category: "mcp",
        title: `Trim idle MCP servers in ${cfg.source}`,
        detail: `${cfg.serverCount} active servers (${cfg.serverNames.join(", ")}) inject ~${fmtEn(cfg.estimatedTokensPerTurn)} schema tokens every turn.`,
        impact: `Keep only 1-2 always-on servers to save ~${fmtEn(savePerTurn)} tokens/turn.`,
        estimatedSavingsTokensPerTurn: savePerTurn,
        estimatedWasteUsd: estUsd,
        targetPath: cfg.filePath,
      });
    }
  }

  // 2. Instruction File Bloat
  for (const file of configBloat.instructionFiles) {
    if (file.estimatedTokens >= 1500) {
      const targetTokens = 900;
      const savePerTurn = Math.max(0, file.estimatedTokens - targetTokens);
      const turnMultiplier = Math.max(totalTurns, 100);
      const estUsd = Math.round(((savePerTurn * turnMultiplier) / 1_000_000) * 1.5 * 100) / 100;
      wasteUsd += estUsd;
      actions.push({
        id: `instr-compress-${file.label}`,
        severity: file.estimatedTokens >= 3000 ? "high" : "medium",
        category: "instructions",
        title: `Compress ${file.label} (${fmtEn(file.estimatedTokens)} tok / ${file.lines} lines)`,
        detail: `Loaded into system context on every session turn. Trim prose, deduplicate rules, and move reference docs to on-demand files.`,
        impact: `Compressing to <=${targetTokens} tokens saves ~${fmtEn(savePerTurn)} tokens/turn.`,
        estimatedSavingsTokensPerTurn: savePerTurn,
        estimatedWasteUsd: estUsd,
        targetPath: file.filePath,
      });
    }
  }

  // 3. Installed Skill Index Bloat
  if (configBloat.totalSkills >= 40) {
    const savePerTurn = Math.round(configBloat.totalSkillIndexTokens * 0.5);
    actions.push({
      id: "skills-prune",
      severity: configBloat.totalSkills >= 100 ? "high" : "medium",
      category: "skills",
      title: `Prune unused installed skills (${configBloat.totalSkills} skills found)`,
      detail: `Skill descriptions consume ~${fmtEn(configBloat.totalSkillIndexTokens)} tokens in system prompts across global/project skill directories.`,
      impact: `Archiving unused skills cuts ~${fmtEn(savePerTurn)} tokens/turn from prompt prefixes.`,
      estimatedSavingsTokensPerTurn: savePerTurn,
    });
  }

  // 4. Low Prompt Cache Hit Rate
  const totalPrompt = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreateTokens;
  if (sessions.length > 0 && totalPrompt >= 50_000 && cacheHitRate < 0.6) {
    const uncachedShare = totals.inputTokens + totals.cacheCreateTokens;
    const estUsd = Math.round((uncachedShare / 1_000_000) * 2.0 * 100) / 100;
    wasteUsd += estUsd;
    actions.push({
      id: "cache-hit-low",
      severity: cacheHitRate < 0.35 ? "high" : "medium",
      category: "cache",
      title: `Low prompt cache hit rate (${(cacheHitRate * 100).toFixed(1)}%)`,
      detail: `Prefix invalidation (mid-session model switches, dynamic timestamps, or oversized images) forces full uncached input billing.`,
      impact: `Stabilizing prompt prefixes & compacting long sessions can cut input spend by ~50-75%.`,
      estimatedWasteUsd: estUsd,
    });
  }

  // 5. High Output / Verbose Reply Cost
  if (sessions.length > 0 && totals.outputTokens >= 20_000 && (outputToInputRatio > 0.12 || totals.outputTokens > 100_000)) {
    const estUsd = Math.round(((totals.outputTokens * 0.35) / 1_000_000) * 12.0 * 100) / 100;
    wasteUsd += estUsd;
    actions.push({
      id: "output-terse-mode",
      severity: totals.outputTokens >= 200_000 ? "high" : "medium",
      category: "output",
      title: `High output token burn (${fmtEn(totals.outputTokens)} output tokens)`,
      detail: `Output tokens cost 4-5x more than input tokens. Verbose recaps, speculative abstractions, and ceremony inflate output spend.`,
      impact: `Install the token-diet skill (minimal diffs + terse replies) to cut output tokens by 35-55%.`,
      estimatedWasteUsd: estUsd,
    });
  }

  // 6. Serial Single-Tool Turns
  const serialTurns = sessions.reduce((acc, s) => acc + s.serialToolTurns, 0);
  if (totalTurns >= 20 && serialTurns / totalTurns >= 0.45) {
    actions.push({
      id: "tooling-batch-calls",
      severity: "medium",
      category: "tooling",
      title: `Frequent serial 1-tool turns (${Math.round((serialTurns / totalTurns) * 100)}% of turns)`,
      detail: `Each extra turn re-sends the entire conversation history. Batching independent reads/searches/edits cuts turn count by 2-3x.`,
      impact: `Batch parallel tool calls and bound shell output with head/tail/grep.`,
    });
  }

  // 7. Heaviest Long Sessions (>40 turns)
  const marathonSessions = sessions.filter((s) => s.turns >= 40);
  if (marathonSessions.length > 0) {
    const top = marathonSessions[0];
    actions.push({
      id: "session-compact-marathon",
      severity: "low",
      category: "cache",
      title: `${marathonSessions.length} marathon session(s) with 40+ turns`,
      detail: `Longest tracked session ran ${top?.turns ?? 40} turns (${fmtEn(top?.tokens.totalTokens ?? 0)} tokens). Late turns re-pay full history every step.`,
      impact: `Compact or reset sessions around 15-20 turns or 150k context tokens.`,
    });
  }

  // Always offer the unified meta-skill install recommendation if list is clean
  if (actions.length === 0) {
    actions.push({
      id: "install-token-diet-skill",
      severity: "low",
      category: "output",
      title: "Install the token-diet meta-skill to keep token burn low",
      detail: "No major static bloat or cache anomalies detected. Keep diffs minimal and outputs terse with the bundled SKILL.md.",
      impact: "Run `token-diet skill --out .agents/skills/token-diet/SKILL.md` to activate.",
    });
  }

  actions.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { actions, estimatedWasteUsd: Math.round(wasteUsd * 100) / 100 };
}

export function runAudit(options: AuditOptions = {}): AuditReport {
  const days = options.days ?? 30;
  const agentFilter = options.agent ?? "all";
  const sessions = discoverAndParseSessions(options);
  const configBloat = scanConfigBloat({
    homeDir: options.homeDir,
    cwd: options.cwd,
    tokensPerMcpServer: options.tokensPerMcpServer,
  });

  const totals = emptyTotals();
  let totalTurns = 0;
  let totalToolCalls = 0;
  let totalCostUsd = 0;

  for (const s of sessions) {
    addTotals(totals, s.tokens);
    totalTurns += s.turns;
    totalToolCalls += s.toolCalls;
    totalCostUsd += s.estimatedCostUsd;
  }

  const promptTotal = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreateTokens;
  const cacheHitRate = computeCacheHitRate(totals);
  const outputToInputRatio = promptTotal > 0 ? Math.round((totals.outputTokens / promptTotal) * 10000) / 10000 : 0;

  const { actions, estimatedWasteUsd } = generateOptimizationPlan(
    sessions,
    totals,
    cacheHitRate,
    outputToInputRatio,
    totalTurns,
    configBloat,
  );

  return {
    version: PACKAGE_VERSION,
    generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
    days,
    agentFilter,
    projectFilter: options.project?.trim() || null,
    sessionCount: sessions.length,
    totalTurns,
    totalToolCalls,
    tokens: totals,
    cacheHitRate,
    outputToInputRatio,
    estimatedCostUsd: Math.round(totalCostUsd * 100) / 100,
    estimatedWasteUsd,
    byAgent: buildAgentSummaries(sessions),
    byModel: buildModelSummaries(sessions),
    topSessions: sessions.slice(0, 5),
    configBloat,
    actions,
  };
}

export function checkProjectBudget(
  options: ConfigScanOptions & { maxTokens?: number; maxMcpServers?: number } = {},
): BudgetCheckResult {
  const maxTokens = options.maxTokens ?? 4000;
  const maxMcpServers = options.maxMcpServers ?? 4;
  const configBloat = scanConfigBloat(options);

  const actualProjectMcpServers = configBloat.mcpConfigs
    .filter((c) => c.scope === "project")
    .reduce((acc, c) => acc + c.serverCount, 0);
  const actualProjectTokens = configBloat.projectContextTokens;

  const violations: string[] = [];
  if (actualProjectTokens > maxTokens) {
    violations.push(
      `Project static context is ${fmtEn(actualProjectTokens)} tokens/turn (budget: ${fmtEn(maxTokens)}).`,
    );
  }
  if (actualProjectMcpServers > maxMcpServers) {
    violations.push(
      `Project .mcp.json defines ${actualProjectMcpServers} MCP servers (budget: ${maxMcpServers}).`,
    );
  }

  return {
    passed: violations.length === 0,
    maxTokens,
    maxMcpServers,
    actualProjectTokens,
    actualProjectMcpServers,
    violations,
    configBloat,
  };
}
