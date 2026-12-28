/**
 * Compression window selection.
 *
 * The async Compresser works on the **uncompressed raw region**: everything
 * after the newest stored block, minus the protected tail. Windows are
 * **step-aligned** — a step is one agentic unit (an assistant response plus the
 * tool results it asked for), so a window never splits a tool call from its
 * results and never ends inside the newest, still-open exchange
 * (docs/ctx-runtime-model.md §2/§4).
 *
 * A window is a **bounded prefix** of a free segment: at least `minTokens`
 * (below that a model call is not worth it) and, because a step is atomic, at
 * most one step above `maxTokens`. A long free region therefore produces
 * several sequential blocks instead of one oversized call.
 *
 * Free segments are separated by material no window may touch: the protected
 * tail, entries a stored block already covers, and host summary boundaries
 * (`/tree` branch summaries, compaction entries), which are summarized by
 * another writer and stay raw forever. A boundary in the middle of the context
 * therefore does not stop compression of the material after it.
 *
 * Pure module: the runtime passes in what it derived from the host view.
 */

// The host supplies opaque messages. Selection uses only IDs, ordering and cost.

export type WindowEntry<M> = {
	entryId: string;
	ordinal: number | undefined;
	messages: M[];
	/** True when a step starts here (`isStepStartEntry`). */
	startsStep: boolean;
};

export type CompressionWindow<M> = {
	/** Entries whose content the generated block will cover, oldest first. */
	entries: WindowEntry<M>[];
	/** Same entries' ids, in order. */
	entryIds: string[];
	/** Entry right after the window; the host summarizer needs it as an anchor. */
	anchorEntryId: string;
	tokens: number;
	/** Host ordinals covered, for reporting. */
	fromOrdinal: number;
	toOrdinal: number;
	/** True when the first step alone already exceeds `maxTokens`. */
	oversized: boolean;
};

export type WindowInput<M> = {
	/** Context-order entries. */
	entries: readonly WindowEntry<M>[];
	/** Entry ids already covered by any stored block (committed or not). */
	coveredIds: ReadonlySet<string>;
	/** Entry ids inside the protected tail. */
	protectedIds: ReadonlySet<string>;
	/**
	 * Entry ids that are host-written summary boundaries. They are never covered
	 * and never crossed: a window ends before one and resumes after it.
	 */
	boundaryIds: ReadonlySet<string>;
	/** Tokens per entry id (real billing when known, estimate otherwise). */
	tokensByEntry: ReadonlyMap<string, number>;
	/** Windows below this size are not worth a model call. */
	minTokens: number;
	/** Upper bound; a single step may exceed it. */
	maxTokens: number;
};

/**
 * Returns the window to compress, or undefined when there is nothing worth
 * compressing (empty / too small / everything already covered or protected).
 */
export function selectCompressionWindow<M>(
	input: WindowInput<M>,
): CompressionWindow<M> | undefined {
	const { entries, coveredIds, tokensByEntry, minTokens, maxTokens } = input;

	// Skip only the contiguous covered prefix. A later candidate block must not
	// hide an earlier window whose compression is still missing.
	let startIndex = 0;
	while (
		startIndex < entries.length &&
		coveredIds.has(entries[startIndex].entryId)
	)
		startIndex += 1;

	// 2. Free segments: raw runs that no window may leave, delimited by covered
	//    material, the protected tail and boundary summaries.
	for (const segment of freeSegments(entries, startIndex, input)) {
		const window = windowInSegment(
			entries,
			segment,
			tokensByEntry,
			minTokens,
			maxTokens,
		);
		if (window) return window;
	}
	return undefined;
}

export function selectCompressionWindows<M>(
	input: WindowInput<M>,
): CompressionWindow<M>[] {
	const coveredIds = new Set(input.coveredIds);
	const windows: CompressionWindow<M>[] = [];
	while (true) {
		const window = selectCompressionWindow({ ...input, coveredIds });
		if (!window) return windows;
		windows.push(window);
		const before = coveredIds.size;
		for (const entryId of window.entryIds) coveredIds.add(entryId);
		if (coveredIds.size === before) return windows;
	}
}

type Segment = { start: number; end: number };

/** Raw runs between material no window may touch. */
function freeSegments<M>(
	entries: readonly WindowEntry<M>[],
	startIndex: number,
	input: WindowInput<M>,
): Segment[] {
	const segments: Segment[] = [];
	let start = -1;
	for (let i = startIndex; i < entries.length; i += 1) {
		const entry = entries[i];
		const blocked =
			input.coveredIds.has(entry.entryId) ||
			input.protectedIds.has(entry.entryId) ||
			input.boundaryIds.has(entry.entryId);
		if (blocked) {
			if (start >= 0) segments.push({ start, end: i - 1 });
			start = -1;
			continue;
		}
		if (start < 0) start = i;
	}
	if (start >= 0) segments.push({ start, end: entries.length - 1 });
	return segments;
}

/** The bounded, step-aligned window inside one free segment, if any. */
function windowInSegment<M>(
	entries: readonly WindowEntry<M>[],
	segment: Segment,
	tokensByEntry: ReadonlyMap<string, number>,
	minTokens: number,
	maxTokens: number,
): CompressionWindow<M> | undefined {
	const startIndex = segment.start;
	const lastFree = segment.end;

	// A window never starts mid-step: skip a partial opening step (and never start
	// at a boundary, which is excluded from the segment already).
	let first = startIndex;
	while (first <= lastFree && !entries[first].startsStep) first += 1;
	if (first > lastFree) return undefined;

	// Complete steps only: when the segment ends mid-step (the protected tail or a
	// boundary started inside it), that partial step is left for later.
	const stepStarts: number[] = [first];
	for (let i = first + 1; i <= lastFree; i += 1) {
		if (entries[i].startsStep) stepStarts.push(i);
	}
	let steps = stepStarts.map((start, index) => ({
		start,
		end: (stepStarts[index + 1] ?? lastFree + 1) - 1,
	}));
	const afterFree = entries[lastFree + 1];
	if (afterFree && !afterFree.startsStep) steps = steps.slice(0, -1);
	if (steps.length === 0) return undefined;

	// Step-aligned starts are tried in order, so a small leading step cannot block
	// every later window (it stays raw — it is below `minTokens` by definition).
	for (let index = 0; index < steps.length; index += 1) {
		let tokens = 0;
		let endIndex = -1;
		let oversized = false;
		for (let cursor = index; cursor < steps.length; cursor += 1) {
			const step = steps[cursor];
			let stepTokens = 0;
			for (let i = step.start; i <= step.end; i += 1) {
				stepTokens += tokensByEntry.get(entries[i].entryId) ?? 0;
			}
			if (endIndex < 0) {
				// A step is atomic: the first one is always taken, even over the cap.
				oversized = stepTokens > maxTokens;
				tokens = stepTokens;
				endIndex = step.end;
				continue;
			}
			if (tokens + stepTokens > maxTokens) break;
			tokens += stepTokens;
			endIndex = step.end;
		}
		if (endIndex < 0 || tokens < minTokens) continue;

		// Nothing would be kept: better to skip than to compress the whole session.
		const anchor = entries[endIndex + 1];
		if (!anchor) continue;

		const windowEntries = entries.slice(steps[index].start, endIndex + 1);
		const fromOrdinal = windowEntries[0].ordinal;
		const toOrdinal = windowEntries[windowEntries.length - 1].ordinal;
		if (fromOrdinal === undefined || toOrdinal === undefined) continue;
		return {
			entries: windowEntries,
			entryIds: windowEntries.map((entry) => entry.entryId),
			anchorEntryId: anchor.entryId,
			tokens,
			fromOrdinal,
			toOrdinal,
			oversized,
		};
	}
	return undefined;
}

/** Flattens a window into the messages handed to the summarizer. */
export function windowMessages<M>(window: CompressionWindow<M>): M[] {
	const messages: M[] = [];
	for (const entry of window.entries) messages.push(...entry.messages);
	return messages;
}

/** Step-aligned entries handed over as read-only previous context. */
export type ContextSelection<M> = { entries: WindowEntry<M>[] };

/**
 * The last `steps` step-aligned entries before `windowStartIndex`.
 *
 * This is the material the summarizer reads for continuity but must not
 * summarize: it is already covered by stored blocks. The selection
 *
 * - always opens on a step start (a leading partial step is dropped, so a
 *   tool result never arrives without the call that asked for it),
 * - never crosses a host summary boundary (`ordinal === undefined`), because
 *   material before a boundary belongs to another writer's generation,
 * - returns fewer steps when fewer exist, and `undefined` when there is
 *   nothing before the window (the first compression of a session).
 */
export function contextStepsBefore<M>(
	entries: readonly WindowEntry<M>[],
	windowStartIndex: number,
	steps: number,
): ContextSelection<M> | undefined {
	if (steps <= 0 || windowStartIndex <= 0) return undefined;
	let startIndex = -1;
	let found = 0;
	for (let i = windowStartIndex - 1; i >= 0; i -= 1) {
		const entry = entries[i];
		if (entry.ordinal === undefined) break;
		if (!entry.startsStep) continue;
		found += 1;
		startIndex = i;
		if (found === steps) break;
	}
	if (startIndex < 0) return undefined;
	const selection = entries.slice(startIndex, windowStartIndex);
	return selection.length > 0 ? { entries: selection } : undefined;
}
