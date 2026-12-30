import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentFilter, AgentKind, ParseOptions, SessionRecord, TokenTotals } from "../types.js";

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function parseTimestamp(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v > 1e12 ? v : v * 1000;
  }
  if (typeof v === "string" && v.trim().length > 0) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeStatMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function walkFiles(dir: string, matcher: (fullPath: string, name: string) => boolean, maxDepth = 6): string[] {
  const results: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || current.depth > maxDepth) continue;
    for (const entry of safeReaddir(current.dir)) {
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        stack.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile() && matcher(full, entry.name)) {
        results.push(full);
      }
    }
  }
  return results;
}

function finalizeTotals(t: Omit<TokenTotals, "totalTokens">): TokenTotals {
  return {
    ...t,
    totalTokens: t.inputTokens + t.cacheReadTokens + t.cacheCreateTokens + t.outputTokens,
  };
}

/**
 * Rough blended USD estimate per 1M tokens so users get concrete cost intuition
 * without needing live pricing tables.
 */
export function estimateSessionCostUsd(models: string[], tokens: TokenTotals): number {
  const primary = (models[0] ?? "").toLowerCase();

  let inputPerM = 3.0;
  let cacheReadPerM = 0.3;
  let cacheCreatePerM = 3.75;
  let outputPerM = 15.0;

  if (primary.includes("opus")) {
    inputPerM = 15.0;
    cacheReadPerM = 1.5;
    cacheCreatePerM = 18.75;
    outputPerM = 75.0;
  } else if (primary.includes("haiku") || primary.includes("mini") || primary.includes("flash")) {
    inputPerM = 0.8;
    cacheReadPerM = 0.08;
    cacheCreatePerM = 1.0;
    outputPerM = 4.0;
  } else if (primary.includes("o3") || primary.includes("gpt-5") || primary.includes("codex")) {
    inputPerM = 2.5;
    cacheReadPerM = 0.25;
    cacheCreatePerM = 2.5;
    outputPerM = 10.0;
  } else if (primary.includes("gemini")) {
    inputPerM = 1.25;
    cacheReadPerM = 0.125;
    cacheCreatePerM = 1.25;
    outputPerM = 10.0;
  }

  const usd =
    (tokens.inputTokens * inputPerM +
      tokens.cacheReadTokens * cacheReadPerM +
      tokens.cacheCreateTokens * cacheCreatePerM +
      tokens.outputTokens * outputPerM) /
    1_000_000;

  return Math.round(usd * 10000) / 10000;
}

function readJsonLines(filePath: string): unknown[] {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const parsed: unknown[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("{")) continue;
    try {
      parsed.push(JSON.parse(trimmed));
    } catch {
      // Ignore partial or corrupted trailing JSONL lines
    }
  }
  return parsed;
}

function parseClaudeSession(filePath: string): SessionRecord | null {
  const lines = readJsonLines(filePath);
  if (lines.length === 0) return null;

  const models = new Set<string>();
  const byMessageId = new Map<
    string,
    { input: number; cacheRead: number; cacheCreate: number; output: number; thinking: number; toolCalls: number }
  >();
  let anonIndex = 0;
  let project = path.basename(path.dirname(filePath));
  let sessionId = path.basename(filePath, ".jsonl");
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;

  for (const item of lines) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;

    const ts = parseTimestamp(rec.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const cwdVal = str(rec.cwd);
    if (cwdVal) project = cwdVal;
    const sid = str(rec.sessionId);
    if (sid) sessionId = sid;

    if (rec.type !== "assistant") continue;
    const msg = rec.message as Record<string, unknown> | undefined;
    if (!msg || typeof msg !== "object") continue;

    const model = str(msg.model);
    if (model) models.add(model);

    const usage = msg.usage as Record<string, unknown> | undefined;
    if (!usage || typeof usage !== "object") continue;

    const details = usage.output_tokens_details as Record<string, unknown> | undefined;
    const input = num(usage.input_tokens);
    const cacheRead = num(usage.cache_read_input_tokens);
    const cacheCreate = num(usage.cache_creation_input_tokens);
    const output = num(usage.output_tokens);
    const thinking = num(details?.thinking_tokens);

    let toolCalls = 0;
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block && typeof block === "object" && (block as Record<string, unknown>).type === "tool_use") {
          toolCalls += 1;
        }
      }
    }

    const key = str(msg.id) ?? `anon-${anonIndex++}`;
    const prev = byMessageId.get(key);
    if (!prev) {
      byMessageId.set(key, { input, cacheRead, cacheCreate, output, thinking, toolCalls });
    } else {
      // Streaming partial events share the same message.id; keep the max values
      byMessageId.set(key, {
        input: Math.max(prev.input, input),
        cacheRead: Math.max(prev.cacheRead, cacheRead),
        cacheCreate: Math.max(prev.cacheCreate, cacheCreate),
        output: Math.max(prev.output, output),
        thinking: Math.max(prev.thinking, thinking),
        toolCalls: Math.max(prev.toolCalls, toolCalls),
      });
    }
  }

  if (byMessageId.size === 0) return null;

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreateTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let toolCalls = 0;
  let serialToolTurns = 0;

  for (const m of byMessageId.values()) {
    inputTokens += m.input;
    cacheReadTokens += m.cacheRead;
    cacheCreateTokens += m.cacheCreate;
    outputTokens += m.output;
    thinkingTokens += m.thinking;
    toolCalls += m.toolCalls;
    if (m.toolCalls === 1) serialToolTurns += 1;
  }

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;
  const tokens = finalizeTotals({ inputTokens, cacheReadTokens, cacheCreateTokens, outputTokens, thinkingTokens });
  const modelList = [...models];

  return {
    id: sessionId,
    agent: "claude",
    filePath,
    project,
    models: modelList,
    turns: byMessageId.size,
    toolCalls,
    serialToolTurns,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
    tokens,
    estimatedCostUsd: estimateSessionCostUsd(modelList, tokens),
  };
}

function extractCodexUsageBlock(obj: Record<string, unknown>): {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
} {
  return {
    input: num(obj.input_tokens),
    cached: num(obj.cached_input_tokens ?? obj.cache_read_input_tokens),
    cacheWrite: num(obj.cache_write_input_tokens ?? obj.cache_creation_input_tokens),
    output: num(obj.output_tokens),
    reasoning: num(obj.reasoning_output_tokens ?? obj.thinking_tokens),
    total: num(obj.total_tokens),
  };
}

function parseCodexSession(filePath: string): SessionRecord | null {
  const lines = readJsonLines(filePath);
  if (lines.length === 0) return null;

  const models = new Set<string>();
  let providerFallback: string | null = null;
  let project = path.basename(path.dirname(filePath));
  let sessionId = path.basename(filePath, ".jsonl");
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;

  // Codex emits cumulative `total_token_usage` and per-turn `last_token_usage`.
  // Prefer max cumulative totals; fall back to summing `last_token_usage` or direct fields.
  let hasCumulative = false;
  let cumInputTotal = 0;
  let cumCached = 0;
  let cumCacheWrite = 0;
  let cumOutput = 0;
  let cumReasoning = 0;
  let cumTotal = 0;

  let sumInputTotal = 0;
  let sumCached = 0;
  let sumCacheWrite = 0;
  let sumOutput = 0;
  let sumReasoning = 0;
  let sumTotal = 0;

  let tokenEvents = 0;
  let toolCalls = 0;

  for (const item of lines) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;

    const ts = parseTimestamp(rec.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const payload = rec.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== "object") continue;

    if (rec.type === "session_meta") {
      const cwdVal = str(payload.cwd);
      if (cwdVal) project = cwdVal;
      const idVal = str(payload.id);
      if (idVal) sessionId = idVal;
      const modelVal = str(payload.model);
      if (modelVal) models.add(modelVal);
      const provVal = str(payload.model_provider);
      if (provVal) providerFallback = provVal;
      continue;
    }

    if (rec.type === "turn_context") {
      const modelVal = str(payload.model);
      if (modelVal) models.add(modelVal);
      continue;
    }

    if (rec.type === "response_item" && payload.type === "function_call") {
      toolCalls += 1;
      continue;
    }

    if (rec.type === "event_msg" && payload.type === "token_count") {
      const info = payload.info as Record<string, unknown> | undefined;
      if (!info || typeof info !== "object") continue;

      const totalUsage = info.total_token_usage as Record<string, unknown> | undefined;
      const lastUsage = info.last_token_usage as Record<string, unknown> | undefined;

      if (totalUsage && typeof totalUsage === "object") {
        const u = extractCodexUsageBlock(totalUsage);
        if (u.input > 0 || u.cached > 0 || u.output > 0 || u.cacheWrite > 0 || u.total > 0) {
          hasCumulative = true;
          tokenEvents += 1;
          cumInputTotal = Math.max(cumInputTotal, u.input);
          cumCached = Math.max(cumCached, u.cached);
          cumCacheWrite = Math.max(cumCacheWrite, u.cacheWrite);
          cumOutput = Math.max(cumOutput, u.output);
          cumReasoning = Math.max(cumReasoning, u.reasoning);
          cumTotal = Math.max(cumTotal, u.total);
        }
      } else if (lastUsage && typeof lastUsage === "object") {
        const u = extractCodexUsageBlock(lastUsage);
        if (u.input > 0 || u.cached > 0 || u.output > 0 || u.cacheWrite > 0 || u.total > 0) {
          tokenEvents += 1;
          sumInputTotal += u.input;
          sumCached += u.cached;
          sumCacheWrite += u.cacheWrite;
          sumOutput += u.output;
          sumReasoning += u.reasoning;
          sumTotal += u.total;
        }
      } else {
        const u = extractCodexUsageBlock(info);
        if (u.input > 0 || u.cached > 0 || u.output > 0 || u.cacheWrite > 0 || u.total > 0) {
          tokenEvents += 1;
          sumInputTotal += u.input;
          sumCached += u.cached;
          sumCacheWrite += u.cacheWrite;
          sumOutput += u.output;
          sumReasoning += u.reasoning;
          sumTotal += u.total;
        }
      }
    }
  }

  if (tokenEvents === 0) return null;

  const rawInput = hasCumulative ? cumInputTotal : sumInputTotal;
  const cacheReadTokens = hasCumulative ? cumCached : sumCached;
  const cacheCreateTokens = hasCumulative ? cumCacheWrite : sumCacheWrite;
  const outputTokens = hasCumulative ? cumOutput : sumOutput;
  const thinkingTokens = hasCumulative ? cumReasoning : sumReasoning;
  const reportedTotal = hasCumulative ? cumTotal : sumTotal;
  // OpenAI/Codex `input_tokens` includes cached tokens; if a provider reports only `total_tokens`, attribute it to input.
  let inputTokens = rawInput >= cacheReadTokens ? rawInput - cacheReadTokens : rawInput;
  if (inputTokens === 0 && cacheReadTokens === 0 && cacheCreateTokens === 0 && outputTokens === 0 && reportedTotal > 0) {
    inputTokens = reportedTotal;
  }

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;
  const tokens = finalizeTotals({ inputTokens, cacheReadTokens, cacheCreateTokens, outputTokens, thinkingTokens });
  const modelList = models.size > 0 ? [...models] : providerFallback ? [providerFallback] : ["codex"];

  return {
    id: sessionId,
    agent: "codex",
    filePath,
    project,
    models: modelList,
    turns: tokenEvents,
    toolCalls,
    serialToolTurns: 0,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
    tokens,
    estimatedCostUsd: estimateSessionCostUsd(modelList, tokens),
  };
}

function parseAntigravitySession(filePath: string): SessionRecord | null {
  const lines = readJsonLines(filePath);
  if (lines.length === 0) return null;

  const models = new Set<string>();
  // Path shape: <home>/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl
  const logsDir = path.dirname(filePath);
  const sysDir = path.dirname(logsDir);
  const convDir = path.dirname(sysDir);
  const sessionId = path.basename(convDir) || path.basename(filePath, ".jsonl");

  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;
  let turns = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let toolCalls = 0;
  let serialToolTurns = 0;

  for (const item of lines) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type !== "PLANNER_RESPONSE") continue;

    const ts = parseTimestamp(rec.created_at ?? rec.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const model = str(rec.model);
    if (model) models.add(model);

    const inp = num(rec.input_tokens);
    const cacheRead = num(rec.cache_read_tokens);
    const out = num(rec.output_tokens);
    const tcCount = Array.isArray(rec.tool_calls) ? rec.tool_calls.length : 0;

    if (inp === 0 && cacheRead === 0 && out === 0 && tcCount === 0) continue;

    turns += 1;
    inputTokens += inp;
    cacheReadTokens += cacheRead;
    outputTokens += out;
    toolCalls += tcCount;
    if (tcCount === 1) serialToolTurns += 1;
  }

  if (turns === 0) return null;

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;
  const tokens = finalizeTotals({
    inputTokens,
    cacheReadTokens,
    cacheCreateTokens: 0,
    outputTokens,
    thinkingTokens: 0,
  });
  const modelList = [...models];

  return {
    id: sessionId,
    agent: "antigravity",
    filePath,
    project: `antigravity/${sessionId.slice(0, 8)}`,
    models: modelList.length > 0 ? modelList : ["antigravity"],
    turns,
    toolCalls,
    serialToolTurns,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
    tokens,
    estimatedCostUsd: estimateSessionCostUsd(modelList, tokens),
  };
}

function shouldInclude(filter: AgentFilter, kind: AgentKind): boolean {
  return filter === "all" || filter === kind;
}

export function discoverAndParseSessions(options: ParseOptions = {}): SessionRecord[] {
  const homeDir = options.homeDir ?? os.homedir();
  const agentFilter: AgentFilter = options.agent ?? "all";
  const days = options.days ?? 30;
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = days > 0 ? nowMs - days * 86_400_000 : 0;

  const sessions: SessionRecord[] = [];

  if (shouldInclude(agentFilter, "claude")) {
    const claudeRoot = path.join(homeDir, ".claude", "projects");
    const files = walkFiles(claudeRoot, (_full, name) => name.endsWith(".jsonl"), 4);
    for (const file of files) {
      if (cutoffMs > 0 && safeStatMtime(file) < cutoffMs) continue;
      const parsed = parseClaudeSession(file);
      if (parsed && (cutoffMs === 0 || parsed.timestampMs >= cutoffMs)) {
        sessions.push(parsed);
      }
    }
  }

  if (shouldInclude(agentFilter, "codex")) {
    const codexRoot = path.join(homeDir, ".codex", "sessions");
    const files = walkFiles(codexRoot, (_full, name) => name.endsWith(".jsonl"), 6);
    for (const file of files) {
      if (cutoffMs > 0 && safeStatMtime(file) < cutoffMs) continue;
      const parsed = parseCodexSession(file);
      if (parsed && (cutoffMs === 0 || parsed.timestampMs >= cutoffMs)) {
        sessions.push(parsed);
      }
    }
  }

  if (shouldInclude(agentFilter, "antigravity")) {
    const agyRoot = path.join(homeDir, ".gemini", "antigravity", "brain");
    const files = walkFiles(
      agyRoot,
      (full, name) => name === "transcript.jsonl" && full.includes(".system_generated"),
      4,
    );
    for (const file of files) {
      if (cutoffMs > 0 && safeStatMtime(file) < cutoffMs) continue;
      const parsed = parseAntigravitySession(file);
      if (parsed && (cutoffMs === 0 || parsed.timestampMs >= cutoffMs)) {
        sessions.push(parsed);
      }
    }
  }

  const projectNeedle = options.project?.trim().toLowerCase() || null;
  const filtered = projectNeedle
    ? sessions.filter(
        (s) =>
          s.project.toLowerCase().includes(projectNeedle) ||
          s.filePath.toLowerCase().includes(projectNeedle),
      )
    : sessions;

  filtered.sort((a, b) => b.tokens.totalTokens - a.tokens.totalTokens);
  return filtered;
}
