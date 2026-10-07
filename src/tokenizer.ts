/**
 * Token estimation — scaffolding, not the live path.
 *
 * Dynamite does not decide anything from a local estimate: prompt growth is
 * measured from the provider's own billing (`input + cacheRead + cacheWrite`
 * differencing, `src/accounting.ts`). An estimator is only used
 *   - to split one *measured* group across the entries inside it, and
 *   - for entries with no measurement yet (the in-flight tail, a fresh session).
 *
 * This module is the seam for that second job. `heuristicEstimator` is the
 * default and mirrors the host's own fallback: characters / 4 over the text the
 * provider actually receives (bash output and summaries included).
 *
 * A real BPE tokenizer slots in unchanged:
 *
 *   const estimate = createBpeEstimator((text) => encode(text).length);
 *
 * `ai-tokenizer@1.0.6` is the candidate (claude / cl100k_base / o200k_base /
 * p50k_base encodings plus per-model overhead tables). It is deliberately not
 * wired: dynamite carries no tokenizer dependency, and per the runtime model the
 * accounting that decides anything is the billed differential.
 */

import { type MessageLike, visibleText } from "./entries.ts";

/** Estimates the tokens one message contributes to a request. */
export type TokenEstimator = (message: MessageLike) => number;

/**
 * Characters / 4 over the text the provider renders. Same shape as the host's
 * own estimate, so a fallback never behaves differently from the host side.
 */
export function heuristicEstimator(message: MessageLike): number {
 return Math.ceil(visibleText(message).length / 4);
}

/** The estimator the runtime uses unless a real tokenizer is plugged in. */
export const estimateMessageTokens: TokenEstimator = heuristicEstimator;

/**
 * Builds an estimator from a real tokenizer (`encode(text).length`).
 *
 * Kept dependency-free on purpose: the caller injects the encoder, so a host or
 * a test can supply `ai-tokenizer`, a provider SDK counter, or a stub without
 * this module importing anything.
 */
export function createBpeEstimator(
 encode: (text: string) => number,
 overhead: { perMessage?: number } = {},
): TokenEstimator {
 const perMessage = overhead.perMessage ?? 0;
 return (message: MessageLike) =>
  Math.max(0, encode(visibleText(message))) + perMessage;
}

/** Sums an estimator over messages. */
export function estimateTokens(
 messages: readonly MessageLike[],
 estimate: TokenEstimator = estimateMessageTokens,
): number {
 let total = 0;
 for (const message of messages) total += estimate(message);
 return total;
}
