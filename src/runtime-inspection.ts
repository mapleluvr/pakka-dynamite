/**
 * Pure, read-only snapshot projection/change/artifact formatters for the
 * Dynamite read model. Performs zero mutations and zero model calls.
 */
import type { CompactionArtifacts } from "./artifacts.ts";
import { contentFingerprint } from "./compressor.ts";
import type { DynamiteConfig } from "./config.ts";
import { coveredEntryIds } from "./projection.ts";
import { changeReceipt } from "./context-change.ts";
import type { MessageLike } from "./entries.ts";
import {
	appliedBlockIds,
	appliedCommittedBlocks,
	candidates as candidateBlocks,
	committedBlocks,
	surveyFor,
	type Snapshot,
} from "./snapshot.ts";
import type { BlockRecord } from "./store.ts";
import { estimateTokens } from "./tokenizer.ts";

export type ProjectionSpanKind =
	| "p1"
	| "raw"
	| "reduced"
	| "queued-compress"
	| "queued-reduce"
	| "residual-pending"
	| "raw-blocked"
	| "protected"
	| "boundary";

export type ProjectionSpanView = {
	id: string;
	kind: ProjectionSpanKind;
	fromOrdinal: number | null;
	toOrdinal: number | null;
	entryCount: number;
	entryIds: string[];
	entryIdsTruncated: boolean;
	blockId: number | null;
	changeId: string | null;
	resident: boolean;
	residentTokens: number;
	rawTokens: number;
	projectedTokens: number | null;
	sourceStatus: "current" | "stale" | null;
	docId: string | null;
	docVersion: string | null;
	preview: string;
};

export type ProjectionInspection = {
	applicationMode: DynamiteConfig["applicationMode"];
	autoCompress: boolean;
	enabled: boolean;
	forceThresholdPercentage: number | null;
	threshold: DynamiteConfig["threshold"];
	occupancy: { tokens: number; percent: number; contextWindow: number } | null;
	requestEstimate: number;
	forceLimitTokens: number | null;
	forceOver: boolean;
	compression: "idle" | "in flight";
	blocks: {
		committedCount: number;
		committedIds: number[];
		candidateCount: number;
		candidateIds: number[];
		throughStep: number;
	};
	queue: {
		count: number;
		tokens: number;
		thresholdTokens: number;
		reduceCount: number;
		changeCount: number;
	};
	protectedTail: {
		steps: number;
		tokens: number;
		entryCount: number;
	};
	totalEntries: number;
	totalSpans: number;
	offset: number;
	nextOffset: number | null;
	spans: ProjectionSpanView[];
	lastTrigger: {
		cause: string;
		appliedBlockIds: number[];
		tokensBefore: number;
	} | null;
};

export type ChangeCompressionItem = {
	id: string;
	blockId: number;
	state: "queued" | "applied" | "conflict" | "superseded";
	sourceEntryIds: string[];
	sourceCount: number;
	sourceTruncated: boolean;
	residualEntryIds: string[];
	residualCount: number;
	fromOrdinal: number | null;
	toOrdinal: number | null;
	reason: string | null;
	replacementPreview: string;
	estimatedSourceTokens: number;
	estimatedReplacementTokens: number;
	applicable: boolean;
};

export type ChangeReduceItem = {
	kind: "message" | "block";
	label: string;
	entryId: string | null;
	blockId: number | null;
	ordinal: number | null;
	tokens: number;
	countable: boolean;
	reason: string | null;
	source: "user" | "model" | null;
};

export type BackgroundCandidateItem = {
	blockId: number;
	fromOrdinal: number | null;
	toOrdinal: number | null;
	sourceCount: number;
	sourceEntryIds: string[];
	sourceTruncated: boolean;
	rawTokens: number;
	summaryTokens: number;
	sourceStatus: "current" | "stale";
	preview: string;
	applyPolicy: DynamiteConfig["applicationMode"];
};

export type ChangesInspection = {
	applicationMode: DynamiteConfig["applicationMode"];
	ctxCompressEnabled: boolean;
	compressions: ChangeCompressionItem[];
	reduces: ChangeReduceItem[];
	backgroundCandidates: BackgroundCandidateItem[];
};

export type ArtifactBlockInspection = {
	blockId: number;
	runId: string;
	committed: boolean;
	resident: boolean;
	retired: boolean;
	isAgentChange: boolean;
	fromOrdinal: number | null;
	toOrdinal: number | null;
	sourceCount: number;
	sourceEntryIds: string[];
	sourceTruncated: boolean;
	sourceStatus: "current" | "stale";
	summaryTokens: number;
	rawTokens: number;
	p1Preview: string;
	docId: string;
	docVersion: string | null;
	artifacts: CompactionArtifacts | null;
};

export type ArtifactsInspection = {
	total: number;
	offset: number;
	nextOffset: number | null;
	items: ArtifactBlockInspection[];
};

const MAX_SPAN_IDS = 64;
const clip = (value: string, max: number) =>
	value.length <= max ? value : value.slice(0, Math.max(0, max - 1)) + "…";

function messagePreview(messages: readonly MessageLike[]): string {
	const parts: string[] = [];
	for (const message of messages) {
		const role = message.role ? `[${message.role}] ` : "";
		if (typeof message.content === "string" && message.content.trim()) {
			parts.push(role + message.content.trim());
		} else if (Array.isArray(message.content)) {
			const text = message.content
				.flatMap((item) =>
					item.type === "text" && item.text
						? [item.text]
						: item.type === "toolCall" && item.name
							? [`tool:${item.name}`]
							: [],
				)
				.join(" ")
				.trim();
			if (text) parts.push(role + text);
		} else if (message.summary) {
			parts.push(role + message.summary.trim());
		} else if (message.command) {
			parts.push(role + "$ " + message.command.trim());
		}
		if (parts.join(" ").length >= 240) break;
	}
	return clip(parts.join(" · ").replace(/\s+/g, " ").trim(), 240);
}

function blockSourceStatus(snapshot: Snapshot, block: BlockRecord): "current" | "stale" {
	const matches = (
		ids: readonly string[],
		versions: readonly string[] | undefined,
		fingerprint: string | undefined,
	) => {
		const entries = ids.map((id) => snapshot.visible.find((entry) => entry.entryId === id));
		return (
			!!versions &&
			versions.length === ids.length &&
			entries.every((entry, index) => entry && entry.contentVersion === versions[index]) &&
			(ids.length === 0 ||
				(!!fingerprint &&
					contentFingerprint(entries.flatMap((entry) => entry!.messages)) === fingerprint))
		);
	};
	return matches(block.originalBlockIds, block.sourceContentVersions, block.sourceFingerprint) &&
		matches(block.contextEntryIds ?? [], block.contextContentVersions, block.contextFingerprint)
		? "current"
		: "stale";
}

function ordinalBounds(snapshot: Snapshot, entryIds: readonly string[]) {
	let from: number | null = null;
	let to: number | null = null;
	for (const id of entryIds) {
		const ord = snapshot.ordinals.get(id);
		if (ord === undefined) continue;
		if (from === null || ord < from) from = ord;
		if (to === null || ord > to) to = ord;
	}
	return { fromOrdinal: from, toOrdinal: to };
}

function sumEntryTokens(snapshot: Snapshot, entryIds: readonly string[]): number {
	let total = 0;
	for (const id of entryIds) total += snapshot.tokensByEntry.get(id) ?? 0;
	return total;
}

function boundSlice(ids: readonly string[], max = MAX_SPAN_IDS) {
	return {
		items: ids.slice(0, max),
		truncated: ids.length > max,
	};
}

export function buildProjectionInspection(input: {
	snapshot: Snapshot;
	config: DynamiteConfig;
	requestEstimate: number;
	inFlight: boolean;
	throughStep: number;
	offset?: number;
	limit?: number;
}): ProjectionInspection {
	const { snapshot, config, requestEstimate, inFlight, throughStep } = input;
	const offset = Math.max(0, Math.trunc(input.offset ?? 0));
	const limit = Math.min(128, Math.max(1, Math.trunc(input.limit ?? 64)));
	const committed = appliedCommittedBlocks(snapshot);
	const ready = candidateBlocks(snapshot);
	const survey = surveyFor(snapshot, committedBlocks(snapshot));
	const reducedBlocks = appliedBlockIds(snapshot);
	const reducedEntries = new Set(
		snapshot.state.applied.flatMap((t) => (t.kind === "message" ? [t.entryId] : [])),
	);
	const pendingReduceEntries = new Set(
		snapshot.state.pending.flatMap((t) => (t.kind === "message" ? [t.entryId] : [])),
	);
	const pendingReduceBlocks = new Set(
		snapshot.state.pending.flatMap((t) => (t.kind === "block" ? [t.blockId] : [])),
	);
	const blockByEntry = new Map<string, BlockRecord>();
	for (const block of committed) {
		for (const id of coveredEntryIds([block])) blockByEntry.set(id, block);
	}
	const queuedChangeByEntry = new Map<string, BlockRecord>();
	const residualByEntry = new Map<string, { changeId: string; blockId: number }>();
	const queuedChanges: BlockRecord[] = [];
	for (const block of snapshot.state.blocks.values()) {
		if (!block.change) continue;
		const receipt = changeReceipt(block, snapshot);
		if (receipt.state === "queued") {
			queuedChanges.push(block);
			for (const id of coveredEntryIds([block])) queuedChangeByEntry.set(id, block);
			for (const id of receipt.residualEntryIds) {
				residualByEntry.set(id, { changeId: block.change.id, blockId: block.blockId });
			}
		}
	}
	const readyCandidateEntries = coveredEntryIds(ready);
	const usage = snapshot.frame.usage;
	const occupancy =
		usage?.tokens !== undefined &&
		usage.percent !== undefined &&
		usage.contextWindow !== undefined
			? {
					tokens: usage.tokens,
					percent: usage.percent,
					contextWindow: usage.contextWindow,
				}
			: null;
	const forceLimitTokens =
		usage?.contextWindow && config.forceThresholdPercentage !== null
			? Math.ceil((usage.contextWindow * config.forceThresholdPercentage) / 100)
			: null;
	const forceOver = forceLimitTokens !== null && requestEstimate >= forceLimitTokens;

	type RawAcc = {
		kind: ProjectionSpanKind;
		block: BlockRecord | null;
		change: BlockRecord | null;
		residualOf: { changeId: string; blockId: number } | null;
		entryIds: string[];
		ordinals: number[];
		rawTokens: number;
		firstMessages: readonly MessageLike[];
	};
	const groups: RawAcc[] = [];
	for (const entry of snapshot.visible) {
		const id = entry.entryId;
		const appliedBlock = blockByEntry.get(id) ?? null;
		const queuedChange = queuedChangeByEntry.get(id) ?? null;
		const residualOf = residualByEntry.get(id) ?? null;
		let kind: ProjectionSpanKind;
		if (entry.boundary || snapshot.boundaryIds.has(id)) kind = "boundary";
		else if (snapshot.protectedIds.has(id)) kind = "protected";
		else if (queuedChange) kind = "queued-compress";
		else if (residualOf) kind = "residual-pending";
		else if (appliedBlock) {
			kind = reducedBlocks.has(appliedBlock.blockId)
				? "reduced"
				: pendingReduceBlocks.has(appliedBlock.blockId)
					? "queued-reduce"
					: "p1";
		} else if (reducedEntries.has(id)) kind = "reduced";
		else if (pendingReduceEntries.has(id)) kind = "queued-reduce";
		else if (forceOver && !readyCandidateEntries.has(id)) kind = "raw-blocked";
		else kind = "raw";

		const prev = groups.at(-1);
		const sameGroup =
			prev &&
			prev.kind === kind &&
			(prev.block?.blockId ?? null) === (appliedBlock?.blockId ?? null) &&
			(prev.change?.change?.id ?? null) === (queuedChange?.change?.id ?? null) &&
			(prev.residualOf?.changeId ?? null) === (residualOf?.changeId ?? null);
		const entryTokens = snapshot.tokensByEntry.get(id) ?? 0;
		if (sameGroup) {
			prev.entryIds.push(id);
			if (entry.ordinal !== undefined) prev.ordinals.push(entry.ordinal);
			prev.rawTokens += entryTokens;
		} else {
			groups.push({
				kind,
				block: appliedBlock,
				change: queuedChange,
				residualOf,
				entryIds: [id],
				ordinals: entry.ordinal !== undefined ? [entry.ordinal] : [],
				rawTokens: entryTokens,
				firstMessages: entry.messages,
			});
		}
	}

	const allSpans: ProjectionSpanView[] = groups.map((group, idx) => {
		const sliced = boundSlice(group.entryIds);
		const fromOrdinal = group.ordinals.length ? Math.min(...group.ordinals) : null;
		const toOrdinal = group.ordinals.length ? Math.max(...group.ordinals) : null;
		const resident = group.kind !== "reduced";
		const blockSummaryTokens = group.block
			? estimateTokens([{ role: "assistant", content: group.block.text }])
			: 0;
		const changeSummaryTokens = group.change
			? estimateTokens([{ role: "assistant", content: group.change.text }])
			: null;
		let residentTokens = group.rawTokens;
		let projectedTokens: number | null = null;
		if (group.kind === "reduced") {
			residentTokens = 0;
		} else if (group.kind === "p1" && group.block) {
			residentTokens = blockSummaryTokens;
		} else if (group.kind === "queued-reduce") {
			residentTokens = group.block ? blockSummaryTokens : group.rawTokens;
			projectedTokens = 0;
		} else if (group.kind === "queued-compress" && group.change) {
			residentTokens = group.block ? blockSummaryTokens : group.rawTokens;
			projectedTokens = changeSummaryTokens;
		} else if (group.kind === "residual-pending") {
			residentTokens = group.block
				? Math.round(
						(blockSummaryTokens * group.entryIds.length) /
							Math.max(1, coveredEntryIds([group.block]).size),
					)
				: group.rawTokens;
			projectedTokens = group.rawTokens;
		}
		const targetBlock = group.change ?? group.block;
		const docId =
			group.kind === "p1" && group.block
				? `block:${group.block.blockId}`
				: group.entryIds[0]
					? `entry:${group.entryIds[0]}`
					: null;
		const preview =
			group.kind === "p1" && group.block
				? clip(group.block.text.replace(/\s+/g, " ").trim(), 240)
				: group.kind === "queued-compress" && group.change
					? clip(group.change.text.replace(/\s+/g, " ").trim(), 240)
					: messagePreview(group.firstMessages);
		return {
			id: `span-${idx}-${group.kind}`,
			kind: group.kind,
			fromOrdinal,
			toOrdinal,
			entryCount: group.entryIds.length,
			entryIds: sliced.items,
			entryIdsTruncated: sliced.truncated,
			blockId: targetBlock?.blockId ?? group.residualOf?.blockId ?? null,
			changeId: group.change?.change?.id ?? group.residualOf?.changeId ?? null,
			resident,
			residentTokens,
			rawTokens: group.rawTokens,
			projectedTokens,
			sourceStatus: targetBlock ? blockSourceStatus(snapshot, targetBlock) : null,
			docId,
			docVersion: null,
			preview,
		};
	});

	const page = allSpans.slice(offset, offset + limit);
	const lastTrigger = snapshot.state.cursor?.lastTrigger;
	return {
		applicationMode: config.applicationMode,
		autoCompress: config.autoCompress,
		enabled: config.enabled,
		forceThresholdPercentage: config.forceThresholdPercentage,
		threshold: structuredClone(config.threshold),
		occupancy,
		requestEstimate,
		forceLimitTokens,
		forceOver,
		compression: inFlight ? "in flight" : "idle",
		blocks: {
			committedCount: committed.length,
			committedIds: committed.map((b) => b.blockId).slice(0, 128),
			candidateCount: ready.length,
			candidateIds: ready.map((b) => b.blockId).slice(0, 128),
			throughStep,
		},
		queue: {
			count: snapshot.state.pending.length + queuedChanges.length,
			tokens: survey.queuedTokens,
			thresholdTokens: config.queueThresholdTokens,
			reduceCount: snapshot.state.pending.length,
			changeCount: queuedChanges.length,
		},
		protectedTail: {
			steps: config.protectedTail.steps,
			tokens: config.protectedTail.tokens,
			entryCount: snapshot.protectedIds.size,
		},
		totalEntries: snapshot.visible.length,
		totalSpans: allSpans.length,
		offset,
		nextOffset: offset + page.length < allSpans.length ? offset + page.length : null,
		spans: page,
		lastTrigger: lastTrigger
			? {
					cause: lastTrigger.cause,
					appliedBlockIds: [...lastTrigger.appliedBlockIds].slice(0, 64),
					tokensBefore: lastTrigger.tokensBefore,
				}
			: null,
	};
}

export function buildChangesInspection(
	snapshot: Snapshot,
	config: DynamiteConfig,
): ChangesInspection {
	const ready = candidateBlocks(snapshot);
	const readyIds = new Set(ready.map((b) => b.blockId));
	const compressions: ChangeCompressionItem[] = [...snapshot.state.blocks.values()]
		.filter((block) => block.change)
		.map((block) => {
			const receipt = changeReceipt(block, snapshot);
			const sliced = boundSlice(receipt.sourceEntryIds);
			const bounds = ordinalBounds(snapshot, receipt.sourceEntryIds);
			return {
				id: receipt.id,
				blockId: receipt.blockId,
				state: receipt.state,
				sourceEntryIds: sliced.items,
				sourceCount: receipt.sourceEntryIds.length,
				sourceTruncated: sliced.truncated,
				residualEntryIds: receipt.residualEntryIds.slice(0, MAX_SPAN_IDS),
				residualCount: receipt.residualEntryIds.length,
				...bounds,
				reason: receipt.reason ?? block.change?.reason ?? null,
				replacementPreview: clip(block.text.replace(/\s+/g, " ").trim(), 240),
				estimatedSourceTokens: sumEntryTokens(snapshot, receipt.sourceEntryIds),
				estimatedReplacementTokens: estimateTokens([
					{ role: "assistant", content: block.text },
				]),
				applicable: receipt.state === "queued" && readyIds.has(block.blockId),
			};
		})
		.slice(-128);

	// Recover latest queue record reason/source for each pending target.
	const reduceMeta = new Map<string, { reason: string | null; source: "user" | "model" | null }>();
	const keyOf = (t: { kind: "message"; entryId: string } | { kind: "block"; blockId: number }) =>
		t.kind === "message" ? `m:${t.entryId}` : `b:${t.blockId}`;
	for (const rec of snapshot.records) {
		if (rec.type === "reduce" && rec.op === "queue") {
			for (const target of rec.targets) {
				reduceMeta.set(keyOf(target), {
					reason: rec.reason ?? null,
					source: rec.source ?? null,
				});
			}
		}
	}

	const survey = surveyFor(snapshot, committedBlocks(snapshot));
	const reduces: ChangeReduceItem[] = survey.items.slice(0, 128).map((item) => {
		const meta = reduceMeta.get(keyOf(item.target));
		if (item.target.kind === "block") {
			return {
				kind: "block",
				label: `Compaction:${item.target.blockId}`,
				entryId: null,
				blockId: item.target.blockId,
				ordinal: null,
				tokens: item.tokens,
				countable: item.countable,
				reason: item.reason ?? meta?.reason ?? null,
				source: meta?.source ?? null,
			};
		}
		const ordinal = snapshot.ordinals.get(item.target.entryId) ?? null;
		return {
			kind: "message",
			label: ordinal !== null ? `#${ordinal}` : item.target.entryId,
			entryId: item.target.entryId,
			blockId: null,
			ordinal,
			tokens: item.tokens,
			countable: item.countable,
			reason: item.reason ?? meta?.reason ?? null,
			source: meta?.source ?? null,
		};
	});

	const backgroundCandidates: BackgroundCandidateItem[] = ready
		.filter((block) => !block.change)
		.slice(0, 64)
		.map((block) => {
			const sliced = boundSlice(block.originalBlockIds);
			const bounds = ordinalBounds(snapshot, block.originalBlockIds);
			return {
				blockId: block.blockId,
				...bounds,
				sourceCount: block.originalBlockIds.length,
				sourceEntryIds: sliced.items,
				sourceTruncated: sliced.truncated,
				rawTokens: sumEntryTokens(snapshot, block.originalBlockIds),
				summaryTokens: estimateTokens([{ role: "assistant", content: block.text }]),
				sourceStatus: blockSourceStatus(snapshot, block),
				preview: clip(block.text.replace(/\s+/g, " ").trim(), 240),
				applyPolicy: config.applicationMode,
			};
		});

	return {
		applicationMode: config.applicationMode,
		ctxCompressEnabled: config.applicationMode === "only-force-push",
		compressions,
		reduces,
		backgroundCandidates,
	};
}

export function buildArtifactsInspection(
	snapshot: Snapshot,
	options?: { offset?: number; limit?: number },
): ArtifactsInspection {
	const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
	const limit = Math.min(32, Math.max(1, Math.trunc(options?.limit ?? 16)));
	const applied = new Set(appliedCommittedBlocks(snapshot).map((b) => b.blockId));
	const reducedBlocks = appliedBlockIds(snapshot);
	const all = [...snapshot.state.blocks.values()].sort((a, b) => a.blockId - b.blockId);
	const slice = all.slice(offset, offset + limit);
	const items: ArtifactBlockInspection[] = slice.map((block) => {
		const bounds = ordinalBounds(snapshot, block.originalBlockIds);
		const sliced = boundSlice(block.originalBlockIds);
		const committed = snapshot.state.committedBlockIds.has(block.blockId);
		const retired = snapshot.state.retiredBlockIds.has(block.blockId);
		const resident = applied.has(block.blockId) && !reducedBlocks.has(block.blockId);
		return {
			blockId: block.blockId,
			runId: block.runId,
			committed,
			resident,
			retired,
			isAgentChange: !!block.change,
			...bounds,
			sourceCount: block.originalBlockIds.length,
			sourceEntryIds: sliced.items,
			sourceTruncated: sliced.truncated,
			sourceStatus: blockSourceStatus(snapshot, block),
			summaryTokens: estimateTokens([{ role: "assistant", content: block.text }]),
			rawTokens: sumEntryTokens(snapshot, block.originalBlockIds),
			p1Preview: clip(block.text, 800),
			docId: `block:${block.blockId}`,
			docVersion: null,
			artifacts: block.artifacts ? structuredClone(block.artifacts) : null,
		};
	});
	return {
		total: all.length,
		offset,
		nextOffset: offset + items.length < all.length ? offset + items.length : null,
		items,
	};
}
