export type AgentKind = "claude" | "codex" | "antigravity";

export type AgentFilter = "all" | AgentKind;

export interface TokenTotals {
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

export interface SessionRecord {
  id: string;
  agent: AgentKind;
  filePath: string;
  project: string;
  models: string[];
  turns: number;
  toolCalls: number;
  serialToolTurns: number;
  startedAt: string | null;
  endedAt: string | null;
  timestampMs: number;
  tokens: TokenTotals;
  estimatedCostUsd: number;
}

export interface McpConfigEntry {
  source: string;
  scope: "global" | "project";
  filePath: string;
  serverCount: number;
  serverNames: string[];
  estimatedTokensPerTurn: number;
}

export interface InstructionFileEntry {
  label: string;
  scope: "global" | "project";
  filePath: string;
  chars: number;
  lines: number;
  estimatedTokens: number;
}

export interface SkillDirEntry {
  scope: "global" | "project";
  dirPath: string;
  skillCount: number;
  estimatedIndexTokens: number;
}

export interface ConfigBloatReport {
  tokensPerMcpServer: number;
  mcpConfigs: McpConfigEntry[];
  totalMcpServers: number;
  uniqueMcpServers: number;
  totalMcpTokensPerTurn: number;
  instructionFiles: InstructionFileEntry[];
  totalInstructionTokens: number;
  skillDirs: SkillDirEntry[];
  totalSkills: number;
  totalSkillIndexTokens: number;
  projectContextTokens: number;
  globalContextTokens: number;
  totalStaticTokensPerTurn: number;
}

export type ActionSeverity = "high" | "medium" | "low";
export type ActionCategory = "mcp" | "instructions" | "cache" | "output" | "tooling" | "skills";

export interface OptimizationAction {
  id: string;
  severity: ActionSeverity;
  category: ActionCategory;
  title: string;
  detail: string;
  impact: string;
  estimatedSavingsTokensPerTurn?: number;
  estimatedWasteUsd?: number;
  targetPath?: string;
}

export interface AgentSummary {
  agent: AgentKind;
  sessions: number;
  turns: number;
  tokens: TokenTotals;
  cacheHitRate: number;
  estimatedCostUsd: number;
}

export interface ModelSummary {
  model: string;
  sessions: number;
  turns: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  outputTokens: number;
  totalTokens: number;
  estCostUsd: number;
}

export interface AuditReport {
  version: string;
  generatedAt: string;
  days: number;
  agentFilter: AgentFilter;
  projectFilter: string | null;
  sessionCount: number;
  totalTurns: number;
  totalToolCalls: number;
  tokens: TokenTotals;
  cacheHitRate: number;
  outputToInputRatio: number;
  estimatedCostUsd: number;
  estimatedWasteUsd: number;
  byAgent: AgentSummary[];
  byModel: ModelSummary[];
  topSessions: SessionRecord[];
  configBloat: ConfigBloatReport;
  actions: OptimizationAction[];
}

export interface ParseOptions {
  homeDir?: string;
  cwd?: string;
  days?: number;
  agent?: AgentFilter;
  project?: string;
  nowMs?: number;
}

export interface ConfigScanOptions {
  homeDir?: string;
  cwd?: string;
  tokensPerMcpServer?: number;
}

export interface AuditOptions extends ParseOptions {
  tokensPerMcpServer?: number;
}

export interface BudgetCheckResult {
  passed: boolean;
  maxTokens: number;
  maxMcpServers: number;
  actualProjectTokens: number;
  actualProjectMcpServers: number;
  violations: string[];
  configBloat: ConfigBloatReport;
}
