import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { addTotals, emptyTotals } from "../totals.js";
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

type ModelTokens = Map<string, TokenTotals>;

function recordUsage(buckets: ModelTokens, model: string | null, usage: Omit<TokenTotals, "totalTokens">): void {
  const name = model ?? "unknown";
  const row = buckets.get(name) ?? emptyTotals();
  const { inputTokens, cacheReadTokens, cacheCreateTokens, outputTokens } = usage;
  addTotals(row, { ...usage, totalTokens: inputTokens + cacheReadTokens + cacheCreateTokens + outputTokens });
  buckets.set(name, row);
}

function sessionUsage(buckets: ModelTokens) {
  // Price once per model after deduplication, not once per streaming event.
  const tokens = emptyTotals();
  let cost = 0;
  const modelUsage = Array.from(buckets, ([model, usage]) => {
    addTotals(tokens, usage);
    const estimatedCostUsd = estimateSessionCostUsd([model], usage);
    cost += estimatedCostUsd;
    return { model, tokens: usage, estimatedCostUsd };
  });
  return {
    tokens,
    models: [...buckets.keys()],
    estimatedCostUsd: Math.round(cost * 10000) / 10000,
    ...(modelUsage.length > 1 ? { modelUsage } : {}),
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
  } else if (primary.includes("haiku") || /(^|[^a-z])mini(?![a-z])/.test(primary) || primary.includes("flash")) {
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

  const byMessageId = new Map<
    string,
    { model: string | null; input: number; cacheRead: number; cacheCreate: number; output: number; thinking: number; toolCalls: number }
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
      byMessageId.set(key, { model, input, cacheRead, cacheCreate, output, thinking, toolCalls });
    } else {
      // Streaming partial events share the same message.id; keep the max values
      byMessageId.set(key, {
        model: prev.model ?? model,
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

  const usage = new Map<string, TokenTotals>();
  let toolCalls = 0;
  let serialToolTurns = 0;

  for (const m of byMessageId.values()) {
    recordUsage(usage, m.model, {
      inputTokens: m.input,
      cacheReadTokens: m.cacheRead,
      cacheCreateTokens: m.cacheCreate,
      outputTokens: m.output,
      thinkingTokens: m.thinking,
    });
    toolCalls += m.toolCalls;
    if (m.toolCalls === 1) serialToolTurns += 1;
  }

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;

  return {
    id: sessionId,
    agent: "claude",
    filePath,
    project,
    ...sessionUsage(usage),
    turns: byMessageId.size,
    toolCalls,
    serialToolTurns,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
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

  let model: string | null = null;
  let project = path.basename(path.dirname(filePath));
  let sessionId = path.basename(filePath, ".jsonl");
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;

  // The cumulative counters are session-wide, even after a model switch.
  let hasCumulative = false;
  let totals = extractCodexUsageBlock({});
  const buckets = new Map<string, typeof totals>();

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
      model = str(payload.model);
      continue;
    }

    if (rec.type === "turn_context") {
      model = str(payload.model) ?? model;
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

      const isTotal = !!totalUsage && typeof totalUsage === "object";
      const block = isTotal ? totalUsage : lastUsage && typeof lastUsage === "object" ? lastUsage : info;
      const u = extractCodexUsageBlock(block);
      if (!(u.input || u.cached || u.output || u.cacheWrite || u.total)) continue;
      tokenEvents += 1;

      // A cumulative snapshot covers earlier per-turn records. Never charge both.
      if (isTotal && !hasCumulative) {
        hasCumulative = true;
        totals = extractCodexUsageBlock({});
        buckets.clear();
      }
      if (!isTotal && hasCumulative) continue;

      const name = model ?? "unknown";
      const row = buckets.get(name) ?? extractCodexUsageBlock({});
      for (const k of Object.keys(u) as (keyof typeof u)[]) {
        const delta = isTotal ? Math.max(0, u[k] - totals[k]) : u[k];
        row[k] += delta;
        totals[k] += delta;
      }
      buckets.set(name, row);
    }
  }

  if (tokenEvents === 0) return null;

  // A delayed cache count can cross a model boundary. Preserve the known
  // session totals instead of inventing negative uncached input for a model.
  const includesCache = totals.input >= totals.cached;
  if (includesCache && [...buckets.values()].some(u => u.input < u.cached)) {
    buckets.clear();
    buckets.set("unknown", totals);
  }

  const detailed = totals.input || totals.cached || totals.cacheWrite || totals.output;
  const usage = new Map<string, TokenTotals>();
  for (const [name, u] of buckets) {
    const uncached = includesCache ? u.input - u.cached : u.input;
    const inputTokens = detailed ? uncached : u.total;
    if (!(inputTokens || u.cached || u.cacheWrite || u.output || u.reasoning)) continue;
    recordUsage(usage, name, {
      inputTokens,
      cacheReadTokens: u.cached,
      cacheCreateTokens: u.cacheWrite,
      outputTokens: u.output,
      thinkingTokens: u.reasoning,
    });
  }

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;

  return {
    id: sessionId,
    agent: "codex",
    filePath,
    project,
    ...sessionUsage(usage),
    turns: tokenEvents,
    toolCalls,
    serialToolTurns: 0,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
  };
}

function parseAntigravitySession(filePath: string): SessionRecord | null {
  const lines = readJsonLines(filePath);
  if (lines.length === 0) return null;

  const usage = new Map<string, TokenTotals>();
  // Path shape: <home>/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl
  const logsDir = path.dirname(filePath);
  const sysDir = path.dirname(logsDir);
  const convDir = path.dirname(sysDir);
  const sessionId = path.basename(convDir) || path.basename(filePath, ".jsonl");

  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;
  let turns = 0;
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

    const inp = num(rec.input_tokens);
    const cacheRead = num(rec.cache_read_tokens);
    const out = num(rec.output_tokens);
    const tcCount = Array.isArray(rec.tool_calls) ? rec.tool_calls.length : 0;

    if (inp === 0 && cacheRead === 0 && out === 0 && tcCount === 0) continue;

    turns += 1;
    recordUsage(usage, str(rec.model), {
      inputTokens: inp,
      cacheReadTokens: cacheRead,
      cacheCreateTokens: 0,
      outputTokens: out,
      thinkingTokens: 0,
    });
    toolCalls += tcCount;
    if (tcCount === 1) serialToolTurns += 1;
  }

  if (turns === 0) return null;

  const mtime = safeStatMtime(filePath);
  const timestampMs = maxTs > 0 ? maxTs : mtime;
  return {
    id: sessionId,
    agent: "antigravity",
    filePath,
    project: `antigravity/${sessionId.slice(0, 8)}`,
    ...sessionUsage(usage),
    turns,
    toolCalls,
    serialToolTurns,
    startedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    endedAt: timestampMs > 0 ? new Date(timestampMs).toISOString() : null,
    timestampMs,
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

  sessions.sort((a, b) => b.tokens.totalTokens - a.tokens.totalTokens);
  return sessions;
}
