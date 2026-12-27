import type { ToolEntry } from "./step-feedback.ts";
import { computeProtectedTail, intersectsProtected, type ProtectedConfig } from "./protection.ts";

/** Derive membership and protection from one effective snapshot. Hidden cut sources
 * stay addressable in the host archive but never count toward the protected floor. */
export function snapshotMembership(
	visible: readonly {entryId: string; startsStep: boolean}[],
	weights: ReadonlyMap<string, number>,
	config: ProtectedConfig,
	excluded?: ReadonlySet<string>,
) {
	const visibleIds = new Set<string>();
	const entries = [];
	for (const {entryId, startsStep} of visible) {
		if (excluded?.has(entryId)) continue;
		visibleIds.add(entryId);
		entries.push({entryId, startsStep, tokens: weights.get(entryId) ?? 0});
	}
	return { visibleIds, protectedIds: computeProtectedTail(entries, config).ids };
}

export function sourceRefusal(
	verified: boolean, ids: readonly string[], visible: ReadonlySet<string>,
	protectedIds: ReadonlySet<string>, boundaries: ReadonlySet<string>,
) {
	if (!verified) return "unverified";
	if (!ids.length || !ids.every(id => visible.has(id))) return "missing-source";
	if (intersectsProtected(ids, boundaries)) return "boundary-source";
	if (intersectsProtected(ids, protectedIds)) return "protected";
}

/** A retained input separates two distinct host replacements. */
export function replacementRuns(ids: readonly string[], retained: ReadonlySet<string>) {
	const runs: string[][] = [];
	let run: string[] | undefined;
	for (const id of ids) {
		if (retained.has(id)) { run = undefined; continue; }
		if (!run) runs.push(run = []);
		run.push(id);
	}
	return runs;
}

export function coverageOf<T>(blocks: readonly T[], runs: (block: T) => readonly (readonly string[])[]) {
	const covered = new Set<string>();
	for (const b of blocks) for (const run of runs(b)) for (const id of run) covered.add(id);
	return covered;
}

function nativeToolCallIds(message: ToolEntry["messages"][number]): string[] {
	if (message.role !== "assistant" || !Array.isArray(message.content))
		return [];
	return message.content.flatMap((part) =>
		part &&
		typeof part === "object" &&
		part.type === "toolCall" &&
		typeof part.id === "string"
			? [part.id]
			: [],
	);
}

function nativeToolResultId(message: ToolEntry["messages"][number]): string | undefined {
	return message.role === "toolResult" && typeof message.toolCallId === "string"
		? message.toolCallId
		: undefined;
}

/**
 * Checks native call/result associations in the current visible projection.
 * A block must cover both sides of every association it touches.
 */
export function splitNativePair(
	runs: readonly (readonly string[])[],
	visible: readonly ToolEntry[],
): string[] | undefined {
	const owner = new Map<string, number>();
	for (const [index, ids] of runs.entries()) for (const id of ids) owner.set(id, index);
	// Long sessions usually have one appearance per side. Store only the run
	// number on the happy path. A repeated ID in multiple runs stays ambiguous.
	const outside = -1, mixed = -2;
	const calls = new Map<string, number>(), results = new Map<string, number>();
	const add = (index: Map<string, number>, id: string, run: number) => {
		const prior = index.get(id);
		index.set(id, prior === undefined || prior === run ? run : mixed);
	};
	for (const entry of visible) {
		const run = owner.get(entry.entryId) ?? outside;
		for (const m of entry.messages) {
			if (m.role === "assistant" && Array.isArray(m.content)) {
				for (const p of m.content)
					if (p?.type === "toolCall" && typeof p.id === "string") add(calls, p.id, run);
			}
			const id = nativeToolResultId(m);
			if (id) add(results, id, run);
		}
	}
	for (const [id, run] of calls) {
		const result = results.get(id);
		if (result === undefined || (result === run && run !== mixed)) continue;
		const group = new Set<string>(), siblings = new Set<string>();
		for (const entry of visible) {
			const ids = entry.messages.flatMap(nativeToolCallIds);
			if (!ids.includes(id)) continue;
			group.add(entry.entryId);
			for (const sibling of ids) siblings.add(sibling);
		}
		return visible.filter(e => group.has(e.entryId) ||
			e.messages.some(m => siblings.has(nativeToolResultId(m) ?? ""))).map(e => e.entryId);
	}
}

/** Revalidate dependencies even after retirement. Only an uncommitted root
 * requires its immediate parents to still be the incumbent summaries. IDs
 * decrease along edges, so corrupt cycles cannot recurse forever. */
export function lineageValid<T extends {blockId: number; change?: {replaces?: number[]}}>(
	root: T, state: {blocks: ReadonlyMap<number,T>; committedBlockIds: ReadonlySet<number>},
	current: (block: T) => boolean,
): boolean {
	if (!root.change?.replaces?.length) return true;
	const seen = new Set<number>();
	const todo = [root];
	while (todo.length) {
		const block = todo.pop()!;
		for (const id of block.change?.replaces ?? []) {
			if (id >= block.blockId) return false;
			if (block === root && !state.committedBlockIds.has(root.blockId) && !state.committedBlockIds.has(id)) return false;
			if (seen.has(id)) continue;
			const parent = state.blocks.get(id);
			if (!parent || !current(parent)) return false;
			seen.add(id);
			todo.push(parent);
		}
	}
	return true;
}

/** Apply a stable prefix in the order defined by the host's proven history. */
export function projectionPrefix<T extends { blockId: number }, R extends string>(
	ordered: readonly T[],
	check: (block: T) => { ready: true } | { ready: false; reason: R },
) {
	const applied: T[] = [];
	const pending: { blockId: number; reason: R | "out-of-prefix" }[] = [];
	for (const block of ordered) {
		const { blockId } = block;
		if (pending.length) pending.push({ blockId, reason: "out-of-prefix" });
		else {
			const readiness = check(block);
			if (readiness.ready) applied.push(block);
			else pending.push({ blockId, reason: readiness.reason });
		}
	}
	return { applied, pending };
}
