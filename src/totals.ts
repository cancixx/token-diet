import type { TokenTotals } from "./types.js";

export function emptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
  };
}

export function addTotals(target: TokenTotals, src: TokenTotals): void {
  target.inputTokens += src.inputTokens;
  target.cacheReadTokens += src.cacheReadTokens;
  target.cacheCreateTokens += src.cacheCreateTokens;
  target.outputTokens += src.outputTokens;
  target.thinkingTokens += src.thinkingTokens;
  target.totalTokens += src.totalTokens;
}
