/**
 * Request-assembly projection.
 *
 * Everything the model sees is decided here (docs/ctx-runtime-model.md §3):
 * finished `[Compaction:N]` blocks replace the raw MessageBlocks they were
 * generated from, reduced compaction blocks disappear, reduced raw messages are
 * blanked in place, and ordinals respect signed content.
 *
 * The stored trajectory is never touched; the host rebuilds it unchanged on the
 * next materialization.
 *
 * Pure module: no host imports, so the unit tests run under plain Node.
 */

import {
	blankVisibleText,
	markedText,
	type MessageLike,
	sameMessage,
	tagVisibleText,
} from "./entries.ts";
import { contentFingerprint } from "./compressor.ts";
import { spentCallRanges, toolGroups, type SpentCallRange } from "./step-feedback.ts";
import type { ReduceTargetRecord } from "./store.ts";
import { intersectsProtected } from "./protected-tail.ts";

export type ProjectionBlock = {
	blockId: number;
	originalBlockIds: string[];
	change?: { preservedUserIds?: string[] };
	text: string;
	verified: boolean;
	sourceFingerprint?: string;
	sourceContentVersions?: string[];
	contextContentVersions?: string[];
	contextEntryIds?: string[];
	contextFingerprint?: string;
};

export type ProjectionState = {
	history?: import("./history-cut.ts").CutProjection;
	/**
	 * Blocks **committed by a trigger**, in block order. Candidates that no
	 * trigger has committed yet stay out of the request: substitution happens at
	 * trigger time only (docs/ctx-runtime-model.md §3).
	 */
	committedBlocks: ProjectionBlock[];
	/** Block ids deleted by a reduce trigger. */
	reducedBlocks: ReadonlySet<number>;
	/** Raw entry ids blanked by a reduce trigger. */
	reducedEntries: ReadonlySet<string>;
	/** Only new assistant marks may carry a proof for a complete interaction. */
	callMarks?: readonly ReduceTargetRecord[];
};

export type VisibleEntry = {
	entryId: string;
	ordinal: number | undefined;
	messages: MessageLike[];
	/**
	 * Step boundary, computed once in the snapshot (`isStepStartEntry`): the
	 * window and the protected tail must agree with the step indexes the request
	 * is projected with. A step is the smallest compressible unit — an assistant
	 * response plus the tool results it asked for.
	 */
	startsStep: boolean;
	/**
	 * True for host-written summaries (`/tree` branch summaries, compaction
	 * entries): opaque boundaries that are never tagged, never covered and never
	 * reduced (docs/ctx-runtime-model.md §7.2).
	 */
	boundary: boolean;
	/** Host fingerprint includes effective source/edit identity, not just text. */
	contentVersion?: string;
};

export type PendingBlockReason =
	| "unverified"
	| "content-changed"
	| "missing-source"
	| "boundary-source"
	| "protected"
	| "incomplete-tool-pair"
	| "out-of-prefix";
export type ProjectionOutcome = {
	messages: MessageLike[];
	entryPatches: { entryId: string; messages: MessageLike[] }[];
	spentCalls: SpentCallRange[];
	/** Blocks actually substituted into this request. */
	appliedBlockIds: number[];
	/** Blocks held back, with the reason. */
	pendingBlocks: { blockId: number; reason: PendingBlockReason }[];
	/** Entries blanked in this request. */
	omittedEntries: string[];
	/** Messages that received or already had an `[#N]` tag. */
	tagged: number;
	/** False when the incoming messages did not match the entry-derived ones. */
	aligned: boolean;
};

function blockMarker(blockId: number): string {
	return `[Compaction:${blockId}]`;
}

/** One evidence span can own several disjoint runs. Only its first run carries prose. */
export function replacementRuns(block: ProjectionBlock): string[][] {
	const retained = new Set(block.change?.preservedUserIds);
	if (!retained.size) return [block.originalBlockIds];
	const runs: string[][] = [];
	let run: string[] | undefined;
	for (const id of block.originalBlockIds) {
		if (retained.has(id)) { run = undefined; continue; }
		if (!run) runs.push(run = []);
		run.push(id);
	}
	return runs;
}

/** Produce one host order independently of operation type or application time. */
export function orderedReplacements<T extends { sourceEntryIds: readonly string[] }>(
	visible: readonly VisibleEntry[], ranges: readonly T[], protectedIds: ReadonlySet<string>,
): T[] {
	if (!ranges.length) return [];
	const positions = new Map(visible.map((e, i) => [e.entryId, i]));
	const start = (r: T) => positions.get(r.sourceEntryIds[0]) ?? -1;
	const ordered = [...ranges].sort((a,b) => start(a) - start(b));
	let last = -1;
	for (const range of ordered) {
		const at = start(range);
		if (at <= last || range.sourceEntryIds.some((id,i) => {
			const entry = visible[at+i];
			return entry?.entryId !== id || entry.boundary || protectedIds.has(id);
		})) throw Error("Overlapping, missing, noncontiguous or protected replacement");
		last = at + range.sourceEntryIds.length - 1;
	}
	return ordered;
}

/** Raw entries replaced by the given (committed) blocks. */
export function coveredEntryIds(
	blocks: readonly ProjectionBlock[],
): Set<string> {
	const ids = new Set<string>();
	for (const block of blocks) {
		for (const run of replacementRuns(block)) for (const id of run) ids.add(id);
	}
	return ids;
}

/** A compaction block becomes one user-role message, as the host does for summaries. */
function blockMessage(block: ProjectionBlock, timestamp?: number): MessageLike {
	return {
		role: "user",
		content: [
			{ type: "text", text: `${blockMarker(block.blockId)}\n${block.text}` },
		],
		timestamp: timestamp ?? Date.now(),
	};
}

/**
 * Aligns the incoming request messages with the messages derived from the
 * visible entries. Returns the entry id per incoming index, or undefined when
 * the two sequences diverge.
 */
function alignMessages(
	incoming: readonly MessageLike[],
	expected: readonly { entryId: string; messages: MessageLike[] }[],
): { ok: true; perIndex: (string | undefined)[] } | { ok: false; at: number } {
	const perIndex: (string | undefined)[] = [];
	const expectedCount = expected.reduce(
		(sum, entry) => sum + entry.messages.length,
		0,
	);
	let cursor = 0;
	for (const entry of expected) {
		for (const message of entry.messages) {
			const actual = incoming[cursor];
			if (!actual || !sameMessage(actual, message))
				return { ok: false, at: cursor };
			perIndex.push(entry.entryId);
			cursor += 1;
		}
	}
	for (let index = expectedCount; index < incoming.length; index += 1)
		perIndex.push(undefined);
	return { ok: true, perIndex };
}

/**
 * Readiness of a block for the request: verified, every source still visible,
 * none of them protected, and none of them a boundary summary. This is the
 * single policy shared by the projection prefix and the compressor's candidate
 * scan.
 */
function nativeToolCallIds(message: MessageLike): string[] {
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

function nativeToolResultId(message: MessageLike): string | undefined {
	return message.role === "toolResult" && typeof message.toolCallId === "string"
		? message.toolCallId
		: undefined;
}

/**
 * Checks Pi-native call/result associations in the current visible projection.
 * A block must cover both sides of every association it touches.
 */
function hasCompleteNativeToolPairs(
	block: ProjectionBlock,
	visible: readonly VisibleEntry[],
): boolean {
	// Check each real replacement: preserving a turn in a source span can
	// separate two previously adjacent pieces of the same native group.
	const owner = new Map<string, number>();
	for (const [index, ids] of replacementRuns(block).entries())
		for (const id of ids) owner.set(id, index);
	const calls = new Map<string, Set<string>>();
	const results = new Map<string, Set<string>>();
	for (const entry of visible) {
		for (const message of entry.messages) {
			for (const callId of nativeToolCallIds(message)) {
				const ids = calls.get(callId) ?? new Set<string>();
				ids.add(entry.entryId);
				calls.set(callId, ids);
			}
			const resultId = nativeToolResultId(message);
			if (!resultId) continue;
			const ids = results.get(resultId) ?? new Set<string>();
			ids.add(entry.entryId);
			results.set(resultId, ids);
		}
	}

	const ids = new Set([...calls.keys(), ...results.keys()]);
	for (const id of ids) {
		const callEntries = calls.get(id) ?? new Set<string>();
		const resultEntries = results.get(id) ?? new Set<string>();
		if (callEntries.size === 0 || resultEntries.size === 0) continue;
		const associated = [...callEntries, ...resultEntries];
		if (associated.some(entryId => owner.get(entryId) !== owner.get(associated[0]))) return false;
	}
	return true;
}

export function blockContentMatches(block: ProjectionBlock, visible: readonly VisibleEntry[]): boolean {
	const positions = new Map(visible.map((e,i) => [e.entryId,i]));
	const resolve = (ids: readonly string[]): MessageLike[] | undefined => {
		const indexes = ids.map((id) => positions.get(id) ?? -1);
		if (indexes.some((index, at) => index < 0 || (at > 0 && index !== indexes[at - 1] + 1))) return undefined;
		return indexes.flatMap((index) => visible[index].messages);
	};
	const versionsMatch = (ids: readonly string[], versions: readonly string[]) => ids.length === versions.length && ids.every((id, index) => visible[positions.get(id) ?? -1]?.contentVersion === versions[index]);
	if (block.sourceContentVersions && !versionsMatch(block.originalBlockIds, block.sourceContentVersions)) return false;
	if (block.contextContentVersions && !versionsMatch(block.contextEntryIds ?? [], block.contextContentVersions)) return false;
	if (block.sourceFingerprint && contentFingerprint(resolve(block.originalBlockIds) ?? []) !== block.sourceFingerprint) return false;
	if (block.contextFingerprint && contentFingerprint(resolve(block.contextEntryIds ?? []) ?? []) !== block.contextFingerprint) return false;
	return true;
}

export function blockReadiness(
	block: ProjectionBlock,
	visibleIds: ReadonlySet<string>,
	protectedIds: ReadonlySet<string>,
	boundaryIds: ReadonlySet<string>,
	visible: readonly VisibleEntry[] = [],
): { ready: true } | { ready: false; reason: PendingBlockReason } {
	if (!block.verified) return { ready: false, reason: "unverified" };
	if (!block.originalBlockIds.every((id) => visibleIds.has(id)))
		return { ready: false, reason: "missing-source" };
	// A block written before the boundary rule existed (or by an older build) may
	// claim a host summary as its source: it must never apply again.
	if (intersectsProtected(block.originalBlockIds, boundaryIds))
		return { ready: false, reason: "boundary-source" };
	if (intersectsProtected(block.originalBlockIds, protectedIds))
		return { ready: false, reason: "protected" };
	const retained = block.change?.preservedUserIds;
	if (retained?.length) {
		const ids = new Set(retained), span = new Set(block.originalBlockIds);
		const users = visible.filter(e => ids.has(e.entryId));
		if (users.length !== retained.length || retained.length >= block.originalBlockIds.length ||
			users.some((e,i) => e.entryId !== retained[i] || !span.has(e.entryId) ||
				!e.messages.every(m => m.role === "user"))) return {ready:false, reason:"content-changed"};
	}
	if (!hasCompleteNativeToolPairs(block, visible))
		return { ready: false, reason: "incomplete-tool-pair" };
	if (!blockContentMatches(block, visible)) return { ready: false, reason: "content-changed" };
	return { ready: true };
}

/** Stable block IDs identify records; current source position determines request order. */
export function sourceOrderedBlocks<T extends ProjectionBlock>(blocks: readonly T[], visible: readonly VisibleEntry[]): T[] {
	const positions = new Map(visible.map((entry, index) => [entry.entryId, index]));
	// Unknown sources precede verifiable ranges so prefix selection stays closed
	// until readiness rejects them; absent provenance must never be sorted away.
	return [...blocks].sort((a, b) =>
		(positions.get(a.originalBlockIds[0]) ?? -1) - (positions.get(b.originalBlockIds[0]) ?? -1) || a.blockId - b.blockId);
}

/**
 * Decides which committed blocks land in this request: the longest prefix whose
 * source entries are all visible, none of which sits in the protected tail, and
 * none of which is a boundary summary.
 */
export function selectAppliedBlocks(
	blocks: readonly ProjectionBlock[],
	visible: readonly VisibleEntry[],
	visibleIds: ReadonlySet<string>,
	protectedIds: ReadonlySet<string>,
	boundaryIds: ReadonlySet<string>,
): {
	applied: ProjectionBlock[];
	pending: { blockId: number; reason: PendingBlockReason }[];
} {
	const ordered = sourceOrderedBlocks(blocks, visible);
	const applied: ProjectionBlock[] = [];
	const pending: { blockId: number; reason: PendingBlockReason }[] = [];
	let prefixClosed = false;

	for (const block of ordered) {
		if (prefixClosed) {
			pending.push({ blockId: block.blockId, reason: "out-of-prefix" });
			continue;
		}
		const readiness = blockReadiness(
			block,
			visibleIds,
			protectedIds,
			boundaryIds,
			visible,
		);
		if (!readiness.ready) {
			pending.push({ blockId: block.blockId, reason: readiness.reason });
			prefixClosed = true;
			continue;
		}
		applied.push(block);
	}
	return { applied, pending };
}

/**
 * Projects the request. When alignment fails the incoming messages are returned
 * unchanged and `aligned` is false: a mis-aligned request must not be rewritten.
 */
export function project(input: {
	messages: MessageLike[];
	visible: VisibleEntry[];
	/** Messages used only to align context-hook entries that are not model-visible. */
	alignmentEntries?: VisibleEntry[];
	/** Group replacement permitted only for this exact, completely aligned request. */
	edited?: SpentCallRange[];
	state: ProjectionState;
	protectedIds: ReadonlySet<string>;
	/** Entry ids that are host-written summary boundaries (never rewritten). */
	boundaryIds: ReadonlySet<string>;
}): ProjectionOutcome {
	const { messages, visible, state, protectedIds, boundaryIds } = input;
	const visibleIds = new Set(visible.map(entry => entry.entryId).filter(id => !state.history?.ids.has(id)));
	const ordinalByEntry = new Map(
		visible.map((entry) => [entry.entryId, entry.ordinal]),
	);

	const { applied, pending } = selectAppliedBlocks(
		state.committedBlocks,
		visible,
		visibleIds,
		protectedIds,
		boundaryIds,
	);
	// Every applied block owns its source entries, including reduced ones: a
	// deleted block must not resurrect the raw messages it replaced.
	const blockByEntry = new Map<string, ProjectionBlock>();
	const reducedApplied = new Set<number>();
	for (const block of applied) {
		if (state.reducedBlocks.has(block.blockId)) reducedApplied.add(block.blockId);
		for (const entryId of coveredEntryIds([block])) {
			if (blockByEntry.has(entryId)) throw Error("Overlapping active summaries");
			blockByEntry.set(entryId, block);
		}
	}

	const alignmentEntries = input.alignmentEntries ?? visible;
	const alignment = alignMessages(
		messages,
		alignmentEntries.map((entry) => ({
			entryId: entry.entryId,
			messages: entry.messages,
		})),
	);
	if (!alignment.ok) {
		return {
			messages,
			entryPatches: [], spentCalls: [],
			appliedBlockIds: [],
			pendingBlocks: pending,
			omittedEntries: [],
			tagged: 0,
			aligned: false,
		};
	}

	const out: MessageLike[] = [];
	const patches = new Map<string, MessageLike[]>();
	function native(id: string, message: MessageLike) {
		out.push(message);
		const group = patches.get(id) ?? [];
		group.push(message);
		patches.set(id, group);
	}
	const emittedBlocks = new Set<number>();
	const omittedEntries: string[] = [];
	let tagged = 0;
	const totalExpected = alignmentEntries.reduce(
		(sum, entry) => sum + entry.messages.length,
		0,
	);

	// An extra tail can contain another result. Recheck proofs against the
	// actual hook messages, including changes introduced by other plugins.
	const spent = new Map<string, SpentCallRange>();
	if (input.edited?.length && totalExpected === messages.length) {
		const entries = new Map(alignmentEntries.map(e=>[e.entryId,e]));
		for (const range of input.edited) {
			if (range.sourceEntryIds.some(id=>!visibleIds.has(id)||blockByEntry.has(id)||!entries.has(id)||protectedIds.has(id))) continue;
			for (const id of range.sourceEntryIds) spent.set(id,range);
		}
	}
	if (state.callMarks?.some(t => t.kind === "message" && t.callGroup) && totalExpected === messages.length) {
		let offset = 0;
		const effective = alignmentEntries.map(entry => {
			const start = offset;
			offset += entry.messages.length;
			return {...entry, messages: messages.slice(start, offset)};
		});
		for (const range of spentCallRanges(effective, state.callMarks, protectedIds, new Set(blockByEntry.keys()))) {
			if (range.sourceEntryIds.every(id => visibleIds.has(id) && state.reducedEntries.has(id)))
				for (const id of range.sourceEntryIds) spent.set(id, range);
		}
	}

	const spentCalls = [...new Set(spent.values())];
	orderedReplacements(visible, [
		...applied.flatMap(b => replacementRuns(b).map(sourceEntryIds => ({sourceEntryIds}))), ...spentCalls,
		...(state.history?.runs ?? []),
	], protectedIds);
	// A signed reply can bind even an empty thinking block to the original text.
	// Compute addresses from surviving entries on each projection, never from a
	// self-reported number or a stale association after a range has left the view.
	const pendingAddresses: number[] = [];
	let carriers: Set<string> | undefined;
	function isCarrier(id: string) {
		if (totalExpected !== messages.length) return false;
		if (!carriers) {
			carriers = new Set();
			for (const g of toolGroups(alignmentEntries)) {
				const group = alignmentEntries.slice(g.start, g.start + 1 + g.calls.length);
				if (group.every(e => visibleIds.has(e.entryId) && !blockByEntry.has(e.entryId) && !spent.has(e.entryId))) {
					const receipt = group.slice(1).find(e => !state.reducedEntries.has(e.entryId));
					if (receipt) carriers.add(receipt.entryId);
				}
			}
		}
		return carriers.has(id);
	}
	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (index >= totalExpected) {
			out.push(message);
			continue;
		}
		const entryId = alignment.perIndex[index];
		if (!entryId) {
			out.push(message);
			continue;
		}

		if (state.history?.ids.has(entryId)) {
			omittedEntries.push(entryId);
			const marker = state.history.runs[0];
			if (entryId === marker.sourceEntryIds[0] && alignment.perIndex[index-1] !== entryId)
				out.push({role:"user",content:[{type:"text",text:marker.summary!}],timestamp:message.timestamp});
			continue;
		}

		// Opaque summaries and hook-only messages are passed through unchanged.
		if (boundaryIds.has(entryId) || !visibleIds.has(entryId)) {
			out.push(message);
			continue;
		}

		const block = blockByEntry.get(entryId);
		if (block) {
			if (emittedBlocks.has(block.blockId)) continue;
			emittedBlocks.add(block.blockId);
			if (reducedApplied.has(block.blockId)) continue;
			out.push(blockMessage(block, message.timestamp));
			continue;
		}

		const range = spent.get(entryId);
		if (range) {
			omittedEntries.push(entryId);
			if (entryId === range.sourceEntryIds[0])
				out.push({ role: "user", content: [{type:"text", text:range.summary}], timestamp: message.timestamp });
			continue;
		}

		const ordinal = ordinalByEntry.get(entryId);
		if (ordinal === undefined) {
			out.push(message);
			continue;
		}

		if (state.reducedEntries.has(entryId)) {
			omittedEntries.push(entryId);
			const omittedMarker = `[#${ordinal} omitted]`;
			native(entryId, markedText(message) === omittedMarker ? message : blankVisibleText(message, omittedMarker));
			continue;
		}

		if (message.role === "assistant" && message.api === "anthropic-messages" && Array.isArray(message.content) &&
			message.content.some(p => p.type === "thinking" && p.thinkingSignature?.trim())) {
			native(entryId, message);
			if (message.stopReason !== "aborted" && message.stopReason !== "error" &&
				message.content.some(p => p.type === "text" && p.text?.trim()) &&
				!message.content.some(p => p.type === "toolCall") &&
				!message.content.at(-1)?.text?.trimEnd().endsWith(`\n\n[#${ordinal}]`))
				pendingAddresses.push(ordinal);
			continue;
		}
		let marker = `[#${ordinal}] `;
		if (message.role === "toolResult" && pendingAddresses.length && isCarrier(entryId)) {
			marker += `[prior signed assistant replies in order: ${pendingAddresses.map(n => `#${n}`).join(", ")}; use these entry numbers over self-tags] `;
			pendingAddresses.length = 0;
		}
		native(entryId, markedText(message).startsWith(marker) ? message : tagVisibleText(message, marker));
		tagged += 1;
	}

	return {
		messages: out,
		entryPatches: [...patches].map(([entryId,messages]) => ({entryId,messages})),
		spentCalls,
		appliedBlockIds: applied.map((block) => block.blockId),
		pendingBlocks: pending,
		omittedEntries,
		tagged,
		aligned: true,
	};
}
