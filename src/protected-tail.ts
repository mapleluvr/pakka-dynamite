import type { ProtectedConfig } from "./core/protection.ts";
export { computeProtectedTail, intersectsProtected, MIN_PROTECTED_STEPS, normalizeProtectedTail } from "./core/protection.ts";
export type { ProtectedConfig, ProtectedEntry, ProtectedResult } from "./core/protection.ts";

// Local defaults; both hosts apply the same step and token floors.
export const DEFAULT_PROTECTED_TAIL: ProtectedConfig = {
	steps: 10,
	tokens: 20000,
};
