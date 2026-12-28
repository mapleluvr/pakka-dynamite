/**
 * Per-request snapshot: the host's view of the session joined with the
 * dynamite store state, plus everything derived from them (ordinals, protected
 * tail, per-entry tokens, turn indexes).
 *
 * Pure calculation over an atomic host frame; no filesystem acquisition.
 */

import { cutProjection, restoreCuts, type CutProjection } from "./history-cut.ts";
import type { RuntimeFrame } from "./ports.ts";
import {
	type AccountingEntry,
	accountTokens,
	type TokenAccounting,
} from "./accounting.ts";
import {
	ancestorIds,
	type EntryLike,
	isBoundaryEntry,
	isExcludedFromContextEntry,
	isStepStartEntry,
	isTurnStartEntry,
	type MessageLike,
	ordinalMap,
} from "./entries.ts";
import { lineageValid, snapshotMembership, type ProtectedConfig } from "./core/index.ts";
import {
	blockReadiness,
	coveredEntryIds,
	selectAppliedBlocks,
	sourceOrderedBlocks,
	type ProjectionBlock,
	type ProjectionState,
	type VisibleEntry,
} from "./projection.ts";
import { queueTokenWeights } from "./step-feedback.ts";
import { type QueueItemState, surveyQueue } from "./queue.ts";
import {
	type BlockRecord,
	foldRecords,
	decodeRecords,
	type StoreRecord,
	type SessionIdentityInput,
	type StoreState,
} from "./store.ts";

import { pairProjection } from "./tool-pairs.ts";

export type Snapshot = {
	identity: SessionIdentityInput;
	path: string;
	frame: RuntimeFrame;
	records: StoreRecord[];
	byId: Map<string, EntryLike>;
	ordinals: Map<string, number>;
	entryIdByOrdinal: Map<number, string>;
	leafId: string | null;
	state: StoreState;
	history?: CutProjection;
	visible: VisibleEntry[];
	/** Messages used only to align the hook transcript, including Pi-excluded entries. */
	alignmentEntries: VisibleEntry[];
	visibleIds: Set<string>;
	/**
	 * Entry ids that are host-written summary boundaries (`/tree` branch
	 * summaries, compaction entries): never numbered, never compressed, never
	 * reduced, never covered (docs/ctx-runtime-model.md §7.2).
	 */
	boundaryIds: Set<string>;
	protectedIds: Set<string>;
	tokensByEntry: Map<string, number>;
	/** Tokens per entry, with where each number came from. */
	accounting: TokenAccounting;
	/** Step index per visible entry (agentic steps, the compressible unit). */
	stepByEntry: Map<string, number>;
	currentStep: number;
	/** Turn index per visible entry (host turn boundaries, reporting only). */
	turnByEntry: Map<string, number>;
	currentTurn: number;
};

export type SnapshotInput = { frame: RuntimeFrame; protectedTail: ProtectedConfig };

export function buildSnapshot(input: SnapshotInput): Snapshot {
	const { frame } = input;
	const identity = frame.session;
	const byId = new Map(frame.fileEntries.map((entry) => [entry.id, entry]));
	const records = decodeRecords(frame.artifacts.records);
	const state = foldRecords(records, ancestorIds(byId, frame.leafId));
	const raw = new Map(frame.rawMessages.map(({ entryId, messages }) => [entryId, [...messages]]));
	const effective = new Map(frame.contextEntries.map(({ entry, messages }) => [entry.id, [...messages]]));

	// Raw messages establish stable ordinals. Canonical messages describe the
	// context-hook view used for steps, accounting and compression visibility.
	const messagesByEntry = new Map<string, MessageLike[]>();
	const messagesFor = (entry: EntryLike): MessageLike[] => {
		const cached = messagesByEntry.get(entry.id);
		if (cached) return cached;
		const messages = raw.get(entry.id) ?? [];
		messagesByEntry.set(entry.id, messages);
		return messages;
	};
	const contextMessagesFor = (entry: EntryLike): MessageLike[] =>
		effective.get(entry.id) ?? messagesFor(entry);
	const ordinals = ordinalMap(frame.fileEntries, (entry) => {
		const messages = messagesFor(entry);
		return (
			messages.length > 0 &&
			!isBoundaryEntry(entry, messages) &&
			!(frame.protectedBoundaryIds?.includes(entry.id) ?? false) &&
			!isExcludedFromContextEntry(messages)
		);
	});
	const entryIdByOrdinal = new Map<number, string>();
	for (const [entryId, ordinal] of ordinals)
		entryIdByOrdinal.set(ordinal, entryId);

	const visible: VisibleEntry[] = [];
	const alignmentEntries: VisibleEntry[] = [];
	const boundaryIds = new Set<string>();
	const turnByEntry = new Map<string, number>();
	const stepByEntry = new Map<string, number>();
	const accountingEntries: AccountingEntry[] = [];
	let turn = 0;
	let step = 0;
	for (const { entry, contentVersion } of frame.contextEntries) {
		const messages = contextMessagesFor(entry);
		if (messages.length === 0) continue;
		const boundary = isBoundaryEntry(entry, messages) || (frame.protectedBoundaryIds?.includes(entry.id) ?? false);
		const excludedFromContext = isExcludedFromContextEntry(messages);
		if (boundary) boundaryIds.add(entry.id);
		const ordinal = ordinals.get(entry.id);
		const visibleEntry: VisibleEntry = {
			entryId: entry.id,
			ordinal,
			messages,
			startsStep: !excludedFromContext && isStepStartEntry(entry, messages),
			boundary,
			contentVersion,
		};
		alignmentEntries.push(visibleEntry);
		if (excludedFromContext || (ordinal === undefined && !boundary)) continue;

		const startsTurn = isTurnStartEntry(entry, messages);
		if (startsTurn) turn += 1;
		if (visibleEntry.startsStep) step += 1;
		visible.push(visibleEntry);
		accountingEntries.push({ entryId: entry.id, messages });
		turnByEntry.set(entry.id, turn);
		stepByEntry.set(entry.id, step);
	}

	// Real billing first (input + cacheRead + cacheWrite differencing), estimator
	// only for the split inside a measured group and for unbilled entries.
	const accounting = accountTokens({ entries: accountingEntries });
	const tokensByEntry = accounting.tokensByEntry;

	const history = restoreCuts(frame, visible, state.cuts ?? []);
	for (const id of history?.ids ?? []) boundaryIds.add(id);
	const { visibleIds, protectedIds } = snapshotMembership(visible, tokensByEntry, input.protectedTail, history?.ids);

	return {
		identity,
		path: frame.artifacts.key,
		frame,
		records,
		byId,
		ordinals,
		entryIdByOrdinal,
		leafId: frame.leafId,
		state,
		visible,
		alignmentEntries,
		history,
		visibleIds,
		boundaryIds,
		protectedIds,
		tokensByEntry,
		accounting,
		stepByEntry,
		currentStep: step,
		turnByEntry,
		currentTurn: turn,
	};
}

/** A candidate stays local until the host validates the actual encoded payload and commits the delta. */
export function withHistoryCut(snapshot: Snapshot, additional: readonly string[]): Snapshot {
	const ids = new Set([...(snapshot.history?.ids ?? []), ...additional]);
	return {...snapshot, history:cutProjection(snapshot.visible,ids),
		visibleIds:new Set([...snapshot.visibleIds].filter(id=>!ids.has(id))),
		boundaryIds:new Set([...snapshot.boundaryIds,...ids])};
}

export function validParents(block: BlockRecord, snapshot: Snapshot) {
	return lineageValid(block, snapshot.state, prior =>
		!!prior.sourceFingerprint && !!prior.sourceContentVersions &&
		(!prior.contextEntryIds?.length || !!prior.contextFingerprint && !!prior.contextContentVersions) &&
		blockReadiness(prior, snapshot.visibleIds, snapshot.protectedIds, snapshot.boundaryIds, snapshot.visible).ready);
}

/** Blocks a trigger has committed, in current source order. */
export function committedBlocks(snapshot: Snapshot): BlockRecord[] {
	const blocks: BlockRecord[] = [];
	for (const blockId of snapshot.state.committedBlockIds) {
		const block = snapshot.state.blocks.get(blockId);
		if (!block || snapshot.state.retiredBlockIds.has(blockId)) continue;
		const readiness = blockReadiness(
			projectionBlocks([block])[0],
			snapshot.visibleIds,
			snapshot.protectedIds,
			snapshot.boundaryIds,
			snapshot.visible,
		);
		// A source/context edit retires the old block from the active request
		// without deleting its durable history. Strictly unverifiable records stay
		// in the fold and continue to fail closed at publication.
		if (readiness.ready && validParents(block, snapshot)) blocks.push(block);
	}
	return sourceOrderedBlocks(blocks, snapshot.visible);
}

export function appliedCommittedBlocks(snapshot: Snapshot): BlockRecord[] {
	const committed = committedBlocks(snapshot);
	const applied = selectAppliedBlocks(
		projectionBlocks(committed),
		snapshot.visible,
		snapshot.visibleIds,
		snapshot.protectedIds,
		snapshot.boundaryIds,
	).applied;
	const ids = new Set(applied.map((block) => block.blockId));
	return committed.filter((block) => ids.has(block.blockId));
}

function activeCandidateBlocks(snapshot: Snapshot): BlockRecord[] {
	return candidates(snapshot);
}

export function activeCoverageBlocks(snapshot: Snapshot): BlockRecord[] {
	const byId = new Map<number, BlockRecord>();
	for (const block of [...appliedCommittedBlocks(snapshot), ...activeCandidateBlocks(snapshot)])
		byId.set(block.blockId, block);
	return sourceOrderedBlocks([...byId.values()], snapshot.visible);
}

export function projectionBlocks(
	blocks: readonly BlockRecord[],
): ProjectionBlock[] {
	return blocks.map((block) => ({
		blockId: block.blockId,
		change: block.change,
		originalBlockIds: block.originalBlockIds,
		text: block.text,
		verified: block.verified,
		sourceFingerprint: block.sourceFingerprint,
		sourceContentVersions: block.sourceContentVersions,
		contextContentVersions: block.contextContentVersions,
		contextEntryIds: block.contextEntryIds,
		contextFingerprint: block.contextFingerprint,
	}));
}

export function appliedBlockIds(snapshot: Snapshot): Set<number> {
	const ids = new Set<number>();
	for (const target of snapshot.state.applied) {
		if (target.kind === "block") ids.add(target.blockId);
	}
	return ids;
}

function appliedEntryIds(snapshot: Snapshot): Set<string> {
	const ids = new Set<string>();
	for (const target of snapshot.state.applied) {
		if (target.kind === "message") ids.add(target.entryId);
	}
	return ids;
}

export function projectionState(snapshot: Snapshot): ProjectionState {
	return {
		history: snapshot.history,
		committedBlocks: projectionBlocks(committedBlocks(snapshot)),
		reducedBlocks: appliedBlockIds(snapshot),
		reducedEntries: appliedEntryIds(snapshot),
		addresses: snapshot.state.addresses,
		callMarks: snapshot.state.applied,
	};
}

/**
 * Verified blocks whose sources are still visible and unprotected, in source
 * order. Blocks only become candidates as a prefix: a hole stops the scan so a
 * later block can never overtake an earlier one.
 */
export function candidates(snapshot: Snapshot): BlockRecord[] {
	const paired = pairProjection(snapshot).occupied;
	const all = sourceOrderedBlocks([...snapshot.state.blocks.values()], snapshot.visible);
	const result: BlockRecord[] = [];
	for (const block of all) {
		if (block.originalBlockIds.some(id=>paired.has(id)) || !validParents(block, snapshot)) continue;
		if (snapshot.state.committedBlockIds.has(block.blockId) || snapshot.state.retiredBlockIds.has(block.blockId)) continue;
		// Late background candidates cannot reclaim an Agent-owned source range.
		if (!block.change && [...snapshot.state.committedBlockIds].some(id => {
			const active = snapshot.state.blocks.get(id);
			return active?.change && active.originalBlockIds.some(source => block.originalBlockIds.includes(source));
		})) continue;
		const readiness = blockReadiness(
			block,
			snapshot.visibleIds,
			snapshot.protectedIds,
			snapshot.boundaryIds,
			snapshot.visible,
		);
		if (!readiness.ready) {
			if (["content-changed", "missing-source", "boundary-source", "incomplete-tool-pair"].includes(readiness.reason)) continue;
			break;
		}
		result.push(block);
	}
	return result;
}

export function surveyFor(
	snapshot: Snapshot,
	_committed: readonly BlockRecord[],
): { items: QueueItemState[]; queuedTokens: number } {
	const available = new Set<number>();
	for (const block of activeCoverageBlocks(snapshot)) {
		if (block.verified) available.add(block.blockId);
	}
	const covered = coveredEntryIds(
		projectionBlocks(appliedCommittedBlocks(snapshot)),
	);
	return surveyQueue({
		pending: snapshot.state.pending,
		visibleIds: snapshot.visibleIds,
		protectedIds: snapshot.protectedIds,
		boundaryIds: snapshot.boundaryIds,
		coveredIds: covered,
		tokensByEntry: queueTokenWeights(snapshot.alignmentEntries, snapshot.state,
			snapshot.protectedIds, covered, snapshot.tokensByEntry),
		availableBlockIds: available,
		reducedBlockIds: appliedBlockIds(snapshot),
	});
}
