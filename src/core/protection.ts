/**
 * Protected tail computation.
 *
 * The tail is protected by two independent conditions; satisfying either one is
 * enough (docs/ctx-runtime-model.md §4):
 *
 *   last N steps   ||   last M tokens
 *
 * A step is one agentic unit — an assistant response plus the tool results it
 * asked for — and starts where the host allows a cut (`isStepStartEntry` in
 * entries.ts, mirroring the host's `findValidCutPoints`): at a user-like message
 * or at an assistant message, never at a tool result. The caller computes that
 * flag once and this module only walks it; the newest (possibly incomplete) step
 * counts as one step.
 */

export type ProtectedConfig = { steps: number; tokens: number };

/** A reduction-only overlay. Only an attested instruction ends the active turn;
 * tool receipts and derived material can share its transport role. */
export function turnProtection<T>(
  entries: readonly T[],
  tail: ReadonlySet<string>,
  instruction: (entry: T) => boolean,
  atomic: (entry: T) => string | undefined,
) {
  const protectedIds = new Set(tail);
  let boundary = entries.length - 1;
  for (; boundary >= 0 && !instruction(entries[boundary]); boundary--) {
    const id = atomic(entries[boundary]);
    if (id !== undefined) protectedIds.add(id);
  }
  return { protectedIds, boundary };
}

/** The step rule must protect more than the newest step. */
export const MIN_PROTECTED_STEPS = 2;

export type ProtectedEntry = {
	entryId: string;
	/** Step boundary for this entry (`isStepStartEntry`). */
	startsStep: boolean;
	/** Tokens this entry contributes to the request (real billing when known). */
	tokens: number;
};

export type ProtectedResult = {
	/** Entry ids inside the protected tail. */
	ids: Set<string>;
	/** Entry id where the protected region starts, when any. */
	boundaryEntryId?: string;
	/** Tokens accumulated inside the protected region. */
	tokens: number;
	/** Steps counted inside the protected region. */
	steps: number;
};

/** Clamps a config so the tail can never protect less than the floor. */
export function normalizeProtectedTail(
	config: ProtectedConfig,
): ProtectedConfig {
	return {
		steps: Math.max(MIN_PROTECTED_STEPS, Math.floor(config.steps)),
		tokens: Math.max(0, Math.floor(config.tokens)),
	};
}

/**
 * Walks entries newest → oldest and marks everything reachable while either
 * condition still holds.
 */
export function computeProtectedTail(
	entries: readonly ProtectedEntry[],
	config: ProtectedConfig,
): ProtectedResult {
	const limit = normalizeProtectedTail(config);
	const ids = new Set<string>();
	let tokens = 0;
	let steps = 0;
	let boundaryEntryId: string | undefined;

	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];

		// The entry is protected when either rule still holds before it starts.
		const protectedByTokens = tokens < limit.tokens;
		const protectedBySteps = steps < limit.steps;
		if (!protectedByTokens && !protectedBySteps) break;

		ids.add(entry.entryId);
		boundaryEntryId = entry.entryId;
		tokens += entry.tokens;
		if (entry.startsStep) steps += 1;
	}

	return { ids, boundaryEntryId, tokens, steps };
}

/** True when any of the given entry ids is inside the protected tail. */
export function intersectsProtected(
	entryIds: readonly string[],
	protectedIds: ReadonlySet<string>,
): boolean {
	return entryIds.some((id) => protectedIds.has(id));
}
