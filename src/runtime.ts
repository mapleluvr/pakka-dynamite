/**
 * Headless Dynamite runtime engine.
 *
 * Reads atomic data through HostView and appends records through injected ports.
 * Authorization, physical storage, model routing and credentials belong to the
 * host. No mutable Pi/session/registry object enters this production runtime.
 *
 * Semantics follow docs/ctx-runtime-model.md: queued work changes requests only
 * when a trigger applies it; `/ctx-flush` can force that trigger.
 */

import { type DynamiteConfig, normalizeConfig } from "./config.ts";
import { pairView, pairProjection, type PairSubmission, type PairReceipt } from "./tool-pairs.ts";
import { createRequestPlanner, materialMeter } from "./application-policy.ts";
import { completedCompressionCalls } from "./compression-call-projection.ts";
import { requestEvidence, planReduction, type ReductionReceipt } from "./step-feedback.ts";
import { knownWindow, tokenCount } from "./accounting.ts";
import { estimateMessageTokens, estimateTokens, weightedText } from "./tokenizer.ts";
import { changeReceipt, resolveCompression, submissionDigest, type CompressionSubmission, type CompressionReceipt } from "./context-change.ts";
import {
	compressWindow,
	contentFingerprint,
	type CompressionOutcome,
	type SummaryContext,
} from "./compressor.ts";
import { type MessageLike, sameMessage } from "./entries.ts";
import {
	blockReadiness,
	coveredEntryIds,
	project,
	replacementRuns,
	type ProjectionOutcome,
} from "./projection.ts";
import type { ContextCompilation } from "./context-compiler.ts";
import { type QueueTarget, selectTriggerTargets } from "./queue.ts";
import {
	activeCoverageBlocks,
	appliedCommittedBlocks,
	buildSnapshot,
	candidates as candidateBlocks,
	committedBlocks,
	projectionBlocks,
	projectionState,
	type Snapshot,
	surveyFor,
} from "./snapshot.ts";
import {
	type BlockRecord,
	commitBlockIds,
	encodeRecord,
	modelTimeline,
	newRecordId,
	type ReduceRecord,
	type RunRecord,
	type StoreRecord,
	type TriggerCause,
	type CursorRecord,
	totalUsage,
} from "./store.ts";
import { makeSummarizer } from "./summarizer.ts";
import type {
	HostBase,
	HostView,
	RuntimeFrame,
	RuntimeLifecycle,
	CompressionJob,
	CompressionScope,
	ProjectionResult,
} from "./ports.ts";
import {
	buildArtifactsInspection,
	buildChangesInspection,
	buildProjectionInspection,
	type ArtifactsInspection,
	type ChangesInspection,
	type ProjectionInspection,
} from "./runtime-inspection.ts";
export type {
	ArtifactBlockInspection,
	ArtifactsInspection,
	BackgroundCandidateItem,
	ChangeCompressionItem,
	ChangeReduceItem,
	ChangesInspection,
	ProjectionInspection,
	ProjectionSpanKind,
	ProjectionSpanView,
} from "./runtime-inspection.ts";
export type { HostBase, HostView } from "./ports.ts";
import { parseTags, type TagTarget } from "./tags.ts";
import {
	contextStepsBefore,
	selectCompressionWindows,
	type CompressionWindow,
	type WindowEntry,
	windowMessages,
} from "./window.ts";

export type NotifyLevel = "info" | "warning" | "error";

export type QueueResult = ReductionReceipt;

export type CompressionModelAttempt = {
	model: { provider: string; id: string };
};

/** Everything an async compression batch needs from the host. */
export type CompressionTrigger = CompressionModelAttempt & {
	/** Ordered fallbacks after the primary compressor. */
	fallbacks?: CompressionModelAttempt[];
	/** Calls per model for each fixed window, including its first call. */
	attemptsPerModel?: number;
	signal?: AbortSignal;
};

type FixedWindowPlan = {
	scope?: CompressionScope;
	window: CompressionWindow;
	stepRange: { from: number; to: number };
	context?: SummaryContext;
	windowFingerprint?: string;
	targetContentVersions?: string[];
	contextContentVersions?: string[];
	contextFingerprint?: string;
};

/**
 * Called after projection with the config in force and the snapshot that was
 * already built for this request. Returning a trigger starts one async run with
 * that same snapshot, so a request needs one snapshot, not two.
 */
export type CompressionStarter = (
	config: DynamiteConfig,
	snapshot: Snapshot,
) => CompressionTrigger | undefined;

type Candidates = { backgroundCount: number; activeCount: number; pairCount: number; reduceCount: number };
type Selection = { blockCount: number; reduceCount: number; pairCount: number };
export type FlushResult = {
	ok: boolean;
	message: string;
	artifactVersion: string;
	applied: Selection & { blockIds: number[] };
	remaining: Candidates;
};
export type ArtifactView = Readonly<{
	blockId: number;
	runId: string;
	sourceEntryIds: readonly string[];
	contextEntryIds: readonly string[];
	sourceContentVersions: readonly string[];
	contextContentVersions: readonly string[];
	sourceFingerprint?: string;
	contextFingerprint?: string;
	sourceStatus: "current" | "stale";
	artifacts: import("./artifacts.ts").CompactionArtifacts;
}>;

/**
 * Structured runtime state behind the `/dynamite` Status category. Formatting
 * lives in the panel module, so every host renders identical text for the same
 * state.
 */
export type DynamiteStatus = {
	/** Ordinary application only. Positive net material tokens mean estimated savings. */
	application?: { artifactVersion: string; candidates: Candidates; eligible: Selection; estimatedNetTokens: number };
	/** Last measured request occupancy; absent before the first measurement. */
	occupancy?: { tokens: number; percent: number; contextWindow: number };
	/** Committed blocks and the step the cursor has compressed through. */
	blocks: { count: number; throughStep: number };
	/** Reduce targets still waiting for a trigger. */
	queue: { count: number; tokens: number };
	compression: "idle" | "in flight";
	/** Most recent compression run, when the ledger holds one. */
	lastRun?: {
		outcome: RunRecord["outcome"];
		stepRange?: string;
		input: number;
		output: number;
		usageStatus?: RunRecord["usageStatus"];
	};
	/** Reason the most recent failed run gave, when the ledger holds one. */
	lastFailure?: string;
};

const NOTIFY_THROTTLE_MS = 60_000;

/**
 * How often one unchanged window may be tried before it waits for a cooldown.
 * Without this, a permanently failing window (bad model, auth error, rejected
 * summary) would re-run on every single request.
 */
const MAX_WINDOW_ATTEMPTS = 3;

/** How long a window waits after `MAX_WINDOW_ATTEMPTS` failures. */
const WINDOW_RETRY_COOLDOWN_MS = 10 * 60_000;

/**
 * Hard ceiling for one summarizer call. A hung provider must not keep the
 * session's compression slot busy forever.
 */
const COMPRESSION_TIMEOUT_MS = 5 * 60_000;

class AdoptionConflict extends Error {}

export class DynamiteRuntime {
	readonly #planner = createRequestPlanner();
	readonly #notifications = new Map<string, number>();
	readonly #delegates = new Map<string, Promise<CompressionReceipt>>();
	readonly #base: HostBase;
	readonly #stop = new AbortController();
	readonly #storageFaults = new Map<string, string>();
	readonly #blockJobs = new Map<
		string,
		{
			job: CompressionJob;
			scope: CompressionScope;
			lifecycle: RuntimeLifecycle;
		}
	>();
	/** Set by the host's session-shutdown hook; see `shutdown()`. */
	#shutDown = false;
	/** Store paths with a compression run in flight (one run per session). */
	readonly #inFlight = new Set<string>();
	/** Failed windows retain their original ranges and messages across hook retries. */
	readonly #pendingCompressionPlans = new Map<string, FixedWindowPlan[]>();
	/** Retry gate per store path (see `windowGate`). */
	readonly #attempts = new Map<string, { signature: string; count: number; retryAfterMs: number }>();

	constructor(base: HostBase) {
		this.#base = base;
	}

	/**
	 * Stops future attempts and aborts every engine-owned signal. Late outcomes
	 * may enter the host audit port, never active blocks or stale notifications.
	 */
	shutdown(): void {
		this.#shutDown = true;
		this.#stop.abort(new Error("Dynamite shutdown"));
	}

	// ------------------------------------------------------------------ context

	/** Context hook: returns the messages the provider should receive. */
	async onContext(
		messages: MessageLike[],
		view: HostView,
		startCompression?: CompressionStarter,
	): Promise<MessageLike[]> {
		const config = this.config(view);
		if (!config.enabled) return messages;

		const snapshot = await this.#snapshot(view, config);
		const first = this.#projectOnce(snapshot, messages);
		if (!first.aligned) {
			this.#notifyThrottled(
				view,
				"request does not match session entries; projection skipped for this call",
				"warning",
			);
			throw new Error("request does not match session entries; projection rejected");
		}
		const survey = surveyFor(snapshot, committedBlocks(snapshot));
		const decision = this.#plan(snapshot, config, survey, first, messages);

		let projected = first.messages;
		let current = snapshot;
		if (decision.apply) {
			const committed = await this.#commitTrigger(view, snapshot, decision.cause, survey, decision.reason);
			if (committed.changed) {
				// Re-project so the triggering request already carries the substitution.
				current = await this.#afterTrigger(view, config, snapshot, committed.artifactVersion!);
				const second = this.#projectOnce(current, messages);
				if (!second.aligned) throw new Error("request no longer matches after trigger");
				projected = second.messages;
			}
		}

		const forced = await this.#forceRequest(view, current, config);
		if (forced !== current) { current = forced; projected = this.#projectOnce(current, messages).messages; }
		await this.#makeProjection(current);
		if (startCompression) {
			const trigger = startCompression(config, current);
			if (trigger) void this.startCompression(view, trigger, current);
		}
		return projected;
	}

	/** Generic host-facing intents. Permission/protocol gates remain host-owned. */
	async projection(view: HostView): Promise<ProjectionResult> {
		return this.preflight(view);
	}

	/** Resolve ordinary and Force adoption. Admission needs a separately encoded request. */
	async preflight(view: HostView, options?: { deferForce?: boolean }): Promise<ProjectionResult> {
		const config = this.config(view);
		let snapshot = await this.#snapshot(view, config);
		if (!config.enabled)
			return {
				status: "disabled",
				basis: snapshot.frame.basis,
				artifactVersion: snapshot.frame.artifacts.version,
				entryPatches: [],
				summaryRanges: [],
			};
		const survey = surveyFor(snapshot, committedBlocks(snapshot));
		const decision = this.#plan(snapshot, config, survey);
		if (decision.apply) {
			const committed = await this.#commitTrigger(view, snapshot, decision.cause, survey, decision.reason);
			if (committed.changed)
				snapshot = await this.#afterTrigger(view, config, snapshot, committed.artifactVersion!);
		}
		const ordinary = snapshot;
		if (!options?.deferForce) snapshot = await this.#forceRequest(view, snapshot, config);
		const plan = await this.#makeProjection(snapshot);
		if (snapshot === ordinary) {
			plan.pressure = decision.pressure;
			plan.targetReview = decision.targetReview;
			plan.residentTokens = decision.residentTokens;
		}
		if (config.forceThresholdPercentage !== null && snapshot.frame.usage?.contextWindow) {
			// Reserve one estimated token per added ASCII character; hints never cause a Force trigger.
			const limit = snapshot.frame.usage.contextWindow * config.forceThresholdPercentage / 100;
			plan.maxHintChars = Math.max(0, Math.ceil(limit) - 1 - this.#requestEstimate(snapshot));
		}
		return plan;
	}

	/** Persist only display decisions, never a claim about delivery by the transport. */
	async preparePrefix(
		view: HostView, snapshot: Snapshot, additions: import("./step-feedback.ts").PrefixDecision[], remove: string[],
		addresses?: [string,string][],
	): Promise<unknown> {
		const version = await this.#write(snapshot, [{
			type: "prefix", id: newRecordId(), atHostEntryId: snapshot.leafId,
			timestamp: this.#now(), additions, remove, ...(addresses?.length ? {addresses} : {}),
		}]);
		const current = await this.#afterTrigger(view, this.config(view), snapshot, version);
		this.#stop.signal.throwIfAborted();
		return current.frame.basis;
	}

	#selection(snapshot: Snapshot, survey: ReturnType<typeof surveyFor>, force = false) {
		const { state } = snapshot;
		const blocks = this.#readyCandidates(snapshot, force);
		const targets = selectTriggerTargets(survey.items);
		const pairIds = pairProjection(snapshot).ready;
		const eligible = {blockCount:blocks.length, reduceCount:targets.length, pairCount:pairIds.length};
		if (!blocks.length && !targets.length && !pairIds.length)
			return {blocks, targets, pairIds, eligible, after:snapshot};
		const selected = new Set(targets);
		const preview = {
			...state, applied:[...state.applied,...targets],
			pending:state.pending.filter(t => !selected.has(t)),
			appliedPairIds:new Set([...state.appliedPairIds,...pairIds]),
			committedBlockIds:new Set(state.committedBlockIds), retiredBlockIds:new Set(state.retiredBlockIds),
		};
		commitBlockIds(preview,blocks.map(b=>b.blockId));
		return {blocks,targets,pairIds,eligible,after:{...snapshot,state:preview}};
	}

	#counts(snapshot: Snapshot): Candidates {
		const all = candidateBlocks(snapshot);
		const activeCount = all.filter(b=>b.change).length;
		return { activeCount, backgroundCount:all.length-activeCount,
			pairCount:pairProjection(snapshot).ready.length, reduceCount:snapshot.state.pending.length };
	}

	#preview(snapshot: Snapshot, survey: ReturnType<typeof surveyFor>, first?: ProjectionOutcome, messages?: MessageLike[]) {
		const selected = this.#selection(snapshot,survey);
		const raw = messages ?? snapshot.alignmentEntries.flatMap(e=>e.messages);
		const current = first ?? this.#projectOnce(snapshot,raw);
		const after = selected.after === snapshot ? current : this.#projectOnce(selected.after,raw);
		if (!current.aligned || !after.aligned) throw Error("Planning projection is not aligned");
		return {selected,current,after};
	}

	/** Project the very same selected operations that a normal trigger can commit. */
	#plan(snapshot: Snapshot, config: DynamiteConfig, survey: ReturnType<typeof surveyFor>, first?: ProjectionOutcome, messages?: MessageLike[]) {
		const {frame} = snapshot;
		const {selected:{blocks,targets,pairIds},current,after} = this.#preview(snapshot,survey,first,messages);
		return this.#planner({
			scope:JSON.stringify([snapshot.path,frame.lifecycle,frame.planning?.route,config.applicationMode]),
			entries:snapshot.visible, evidence:requestEvidence(snapshot.visible,frame.planning?.trustUsage),
			current: current.messages, after: after.messages, weight: estimateMessageTokens,
			materialText: weightedText, countText: frame.planning?.countText,
			usage:frame.usage,promptOnly:frame.planning?.promptOnly,
			config,blocks,targets,pairIds,queued:survey.queuedTokens,
		});
	}

	#requestEstimate(snapshot: Snapshot): number {
		const raw = snapshot.visible.flatMap(entry => entry.messages);
		const estimate = estimateTokens(raw);
		const projected = this.#projectOnce(snapshot, snapshot.alignmentEntries.flatMap(entry => entry.messages)).messages;
		const calibration = snapshot.frame.requestTokens === undefined || estimate === 0 ? 1 : snapshot.frame.requestTokens / estimate;
		// Billing includes system/loadout tokens absent from the material projection.
		const billed = snapshot.frame.usage?.tokens ?? 0;
		const overhead = snapshot.frame.requestTokens === undefined ? Math.max(0, billed - estimate) : 0;
		return Math.ceil(estimateTokens(projected) * calibration + overhead);
	}

	/** An estimate can justify adopting ready material, never clipping or blocking a request. */
	shouldForce(snapshot: Snapshot, config: DynamiteConfig, measured?: number): boolean {
		const window = snapshot.frame.usage?.contextWindow, threshold = config.forceThresholdPercentage;
		return threshold !== null && knownWindow(window) &&
			(measured ?? this.#requestEstimate(snapshot)) >= window * threshold / 100;
	}

	async #forceRequest(view: HostView, snapshot: Snapshot, config: DynamiteConfig): Promise<Snapshot> {
		if (!this.shouldForce(snapshot, config)) return snapshot;
		const applied = await this.#commitTrigger(view, snapshot, "force", surveyFor(snapshot, committedBlocks(snapshot)));
		return applied.changed ? this.#afterTrigger(view, config, snapshot, applied.artifactVersion!) : snapshot;
	}

	/** A full encoding can expose pressure invisible to the material estimator. */
	async adoptReady(view: HostView, snapshot: Snapshot, force: boolean, measured?: number): Promise<Snapshot> {
		const config = this.config(view);
		const applied = await this.#commitTrigger(view,snapshot,force ? "force" : "occupancy",
			surveyFor(snapshot,committedBlocks(snapshot)),"pressure",undefined,measured);
		return applied.changed ? this.#afterTrigger(view,config,snapshot,applied.artifactVersion!) : snapshot;
	}

	async previewProjection(snapshot: Snapshot): Promise<ProjectionResult> {
		return this.#makeProjection(snapshot);
	}

	async #makeProjection(snapshot: Snapshot): Promise<ProjectionResult> {
		const rendered = this.#projectOnce(snapshot, snapshot.alignmentEntries.flatMap(e=>e.messages));
		if (!rendered.aligned) throw Error("Projection is not aligned");
		const {entryPatches, spentCalls} = rendered;
		const summaryRanges = await this.#summaryRanges(snapshot, rendered.appliedBlockIds.map(blockId=>({blockId})));
		this.#stop.signal.throwIfAborted();
		return {
			status: "ready",
			basis: snapshot.frame.basis,
			artifactVersion: snapshot.frame.artifacts.version,
			entryPatches,
			...(spentCalls.length ? {spentCalls} : {}),
			...(rendered.omissions.length ? {omissions:rendered.omissions} : {}),
			...(rendered.addressBindings ? {addressBindings:rendered.addressBindings} : {}),
			...(snapshot.history && {historyRanges:snapshot.history.runs}),
			summaryRanges,
		};
	}

	/** Each visible replacement needs a job with exactly the same targets.
	 * Authorization-only subranges never dispatch or replace the evidence job. */
	async #rangeJob(
		snapshot: Snapshot, positions: ReadonlyMap<string, number>, record: BlockRecord,
		segment?: { index: number; ids: string[] },
	) {
		const suffix = segment ? ":segment:" + segment.index : "";
		const key = `${snapshot.path}:${record.blockId}${suffix}`;
		let authority = this.#blockJobs.get(key);
		const ids = segment?.ids ?? record.originalBlockIds;
		if (!authority) {
			const run = segment ? undefined : snapshot.state.runs.find(item => item.id === record.runId);
			const contextIds = segment ? [] : record.contextEntryIds ?? [];
			const entries = ids.map(id => snapshot.visible[positions.get(id)!]);
			const targetMessages = entries.flatMap(entry => entry.messages);
			const scope: CompressionScope = {
				planId: run?.planId ?? record.runId + suffix,
				basis: snapshot.frame.basis,
				sessionId: snapshot.identity.sessionId,
				targetEntryIds: [...ids],
				contextEntryIds: [...contextIds],
				targetFingerprint: segment ? contentFingerprint(targetMessages) : record.sourceFingerprint!,
				contextFingerprint: segment ? undefined : record.contextFingerprint,
				targetContentVersions: segment ? entries.map(e => e.contentVersion!) : [...record.sourceContentVersions!],
				contextContentVersions: segment ? [] : [...(record.contextContentVersions ?? [])],
				targetMessages,
				contextMessages: contextIds.flatMap(id => snapshot.visible[positions.get(id)!].messages),
				stepRange: run?.stepRange ?? {
					from: snapshot.stepByEntry.get(ids[0]) ?? 0,
					to: snapshot.stepByEntry.get(ids.at(-1)!) ?? 0,
				},
				contextStepRange: run?.contextStepRange,
				anchorEntryId: snapshot.visible[positions.get(ids.at(-1)!)! + 1]?.entryId ?? "",
				models: [],
				maxAttempts: 1,
			};
			authority = {
				job: await this.#base.ports.createJob(scope),
				scope,
				lifecycle: { ...snapshot.frame.lifecycle },
			};
			this.#blockJobs.set(key, authority);
		}
		const { lifecycle, scope, job } = authority;
		if (
			lifecycle.generation !== snapshot.frame.lifecycle.generation ||
			lifecycle.navigation !== snapshot.frame.lifecycle.navigation ||
			lifecycle.owner !== snapshot.frame.lifecycle.owner ||
			ids.length !== scope.targetEntryIds.length ||
			ids.some((id, i) => id !== scope.targetEntryIds[i] ||
				snapshot.visible[positions.get(id)!].contentVersion !== scope.targetContentVersions[i])
		) throw Error("completed block lifecycle or targets changed; old authority cannot be refreshed");
		await job.check();
		job.signal.throwIfAborted();
		this.#stop.signal.throwIfAborted();
		return authority;
	}

	async #summaryRanges(
		snapshot: Snapshot,
		blocks: readonly { blockId: number }[],
	): Promise<ProjectionResult["summaryRanges"]> {
		if (!blocks.length) return [];
		const state = projectionState(snapshot);
		const summaryRanges: ProjectionResult["summaryRanges"] = [];
		const positions = new Map(snapshot.visible.map((e, i) => [e.entryId, i]));
		const checked: CompressionJob[] = [];
		for (const block of blocks) {
			const record = snapshot.state.blocks.get(block.blockId)!;
			if (
				!record.sourceFingerprint ||
				record.sourceContentVersions?.length !== record.originalBlockIds.length ||
				((record.contextEntryIds?.length ?? 0) > 0 &&
					(!record.contextFingerprint ||
						record.contextContentVersions?.length !== record.contextEntryIds!.length))
			) {
				const error = "unknown storage: block lacks complete source/previous-context content proof";
				this.#storageFaults.set(snapshot.path, error);
				throw new Error(error);
			}
			const evidence = await this.#rangeJob(snapshot, positions, record);
			checked.push(evidence.job);
			for (const [index, ids] of replacementRuns(record).entries()) {
				const { job, scope } = ids.length === record.originalBlockIds.length
					? evidence
					: await this.#rangeJob(snapshot, positions, record, { index, ids });
				if (job !== evidence.job) checked.push(job);
				summaryRanges.push({
					sourceEntryIds: [...ids],
					text: index > 0 || state.reducedBlocks.has(record.blockId)
						? undefined
						: `[Compaction:${record.blockId}]\n${record.text}`,
					job, scope,
				});
			}
		}
		// Later subrange checks may suspend. Reject cancellation of any job
		// already checked, including the full-span evidence job.
		for (const job of checked) job.signal.throwIfAborted();
		this.#stop.signal.throwIfAborted();
		return summaryRanges.sort((a,b) => positions.get(a.sourceEntryIds[0])! - positions.get(b.sourceEntryIds[0])!);
	}

	#assertManualCompressionAllowed(config: DynamiteConfig): void {
		if (config.applicationMode === "automatic") {
			throw new Error(
				"ctx_compress is disabled when applicationMode is automatic; switch to only-force-push to queue manual compression changes.",
			);
		}
	}

	async prepareCompilation(input: {id:string;tags:string}, view:HostView):Promise<ContextCompilation> {
		const config = this.config(view);
		this.#assertManualCompressionAllowed(config);
		input = structuredClone(input);
		const snapshot=await this.#snapshot(view,config);
		const preview=resolveCompression({...input,replacementText:'prepared source'},snapshot,this.#nextBlockId(snapshot),this.#now());
		const messages=snapshot.visible.filter(e=>preview.originalBlockIds.includes(e.entryId)).flatMap(e=>e.messages);
		return Object.freeze({source:structuredClone({operationId:input.id,sessionId:snapshot.identity.sessionId,entryIds:preview.originalBlockIds,contentVersions:preview.sourceContentVersions!,messages}),submit:async(replacementText:string)=>{
			const activeConfig = this.config(view);
			this.#assertManualCompressionAllowed(activeConfig);
			const current=await this.#snapshot(view,activeConfig);this.#checkLifecycle(snapshot,current);
			const ids=preview.originalBlockIds,versions=new Map(current.visible.map(e=>[e.entryId,e.contentVersion]));
			if(ids.some((id,i)=>versions.get(id)!==preview.sourceContentVersions![i]))throw Error('Compiler source version changed');
			const retry=[...current.state.blocks.values()].find(b=>b.change?.id===input.id);
			const submitted={...input,replacementText};
			if(retry){if(retry.change!.digest!==submissionDigest(submitted))throw Error('Compression identity reused');return changeReceipt(retry,current);}
			const block=resolveCompression(submitted,current,this.#nextBlockId(current),this.#now());
			if(JSON.stringify(block.originalBlockIds)!==JSON.stringify(ids))throw Error('Compiler source range changed');
			await this.#write(current,[block]);await view.readFrame();return changeReceipt(block,current);
		}});
	}

	/** Persist a source-bound Agent replacement; ordinary triggers adopt it later. Disabled in automatic mode. */
	async submitCompression(input: CompressionSubmission, view: HostView): Promise<CompressionReceipt> {
		const config = this.config(view);
		this.#assertManualCompressionAllowed(config);
		const digest = submissionDigest(input);
		const snapshot = await this.#snapshot(view, config);
		const previous = [...snapshot.state.blocks.values()].find(block => block.change?.id === input.id);
		if (previous) {
			if (previous.change!.digest !== digest) throw Error("Compression identity reused for different content");
			return changeReceipt(previous, snapshot);
		}
		const block = resolveCompression(input, snapshot, this.#nextBlockId(snapshot), this.#now());
		await this.#write(snapshot, [block]);
		return changeReceipt(block, snapshot);
	}

	async delegateCompression(input: { id: string; tags: string; instructions: string }, view: HostView, trigger: CompressionTrigger): Promise<CompressionReceipt> {
		const config = this.config(view);
		this.#assertManualCompressionAllowed(config);
		const submitted = { id: input.id, tags: input.tags, replacementText: input.instructions };
		const digest = submissionDigest(submitted);
		const snapshot = await this.#snapshot(view, config);
		const prior = [...snapshot.state.blocks.values()].find(block => block.change?.id === input.id);
		if (prior) {
			if (prior.change!.digest !== digest) throw Error("Compression identity reused for different instructions");
			return changeReceipt(prior, snapshot);
		}
		if (parseTags(input.tags).targets.some(target => target.kind === "block"))
			throw Error("P1 requires Agent replacementText or ctx_reduce; delegate only explicit raw sources");
		if (this.#delegates.has(input.id)) throw Error("Compression operation already running; inspect its receipt");
		if (snapshot.state.runs.some(run => run.planId === input.id)) throw Error("Compression attempt already recorded; recover its original work");
		if (this.#inFlight.has(snapshot.path)) throw Error("Compression batch already active; retry after it settles");
		const pending = (async () => {
			const block = resolveCompression(submitted, snapshot, this.#nextBlockId(snapshot), this.#now());
			const parts = snapshot.visible.filter(entry => block.originalBlockIds.includes(entry.entryId));
			const end = snapshot.visible.indexOf(parts.at(-1)!);
			const models = [trigger.model, ...(trigger.fallbacks ?? []).map(item => item.model)];
			const scope: CompressionScope = {
				planId: input.id, inputBlockId: block.blockId, basis: snapshot.frame.basis, sessionId: snapshot.identity.sessionId,
				change: block.change, instructions: input.instructions, targetEntryIds: block.originalBlockIds, contextEntryIds: [],
				targetFingerprint: block.sourceFingerprint!, targetContentVersions: block.sourceContentVersions!, contextContentVersions: [],
				targetMessages: parts.flatMap(entry => entry.messages), contextMessages: [], anchorEntryId: snapshot.visible[end + 1]?.entryId ?? "",
				stepRange: { from: snapshot.stepByEntry.get(parts[0].entryId)!, to: snapshot.stepByEntry.get(parts.at(-1)!.entryId)! },
				models, maxAttempts: models.length * (trigger.attemptsPerModel ?? this.config().compressionAttemptsPerModel),
			};
			const plan = this.#recoveryPlan(scope, snapshot);
			if (!this.#isCompressionPlanUsable([plan], snapshot)) throw Error("Delegated target is protected or changed");
			const job = await this.#base.ports.createJob(scope);
			await this.startCompression(view, trigger, snapshot, [{ scope, job }]);
			const completed = (await this.changes(view)).find(receipt => receipt.id === input.id);
			if (!completed) throw Error("Compression has no accepted result; inspect or recover the original work");
			return completed;
		})();
		this.#delegates.set(input.id, pending);
		try { return await pending; } finally { this.#delegates.delete(input.id); }
	}

	async changes(view: HostView): Promise<CompressionReceipt[]> {
		const snapshot = await this.#snapshot(view, this.config(view));
		return [...snapshot.state.blocks.values()].filter(block => block.change).map(block => changeReceipt(block, snapshot));
	}

	#readyCandidates(snapshot: Snapshot, force = false): BlockRecord[] {
		const candidates = candidateBlocks(snapshot);
		const active: BlockRecord[] = [];
		const occupied = new Set<string>();
		const consider = (block: BlockRecord) => {
			const ids = coveredEntryIds([block]);
			if ([...ids].some(id => occupied.has(id))) return;
			active.push(block);
			for (const id of ids) occupied.add(id);
		};
		candidates.filter(block => block.change).reverse().forEach(consider);
		if (force || this.config().applicationMode === "automatic")
			candidates.filter(block => !block.change).forEach(consider);
		return active;
	}

	async editPairs(input:PairSubmission,view:HostView):Promise<PairReceipt> {
		const submitted=structuredClone(input);
		const config = this.config(view);
		this.#assertManualCompressionAllowed(config);
		const snapshot=await this.#snapshot(view,config);
		if(this.#delegates.has(submitted.id)||snapshot.state.runs.some(r=>r.planId===submitted.id))throw Error("Compression identity reused");
		const {receipt,record}=pairView(snapshot).submit(submitted,this.#now());
		if(record)await this.#write(snapshot,[record]);
		return receipt;
	}

	async pairReceipt(id:string,view:HostView) {
		return pairView(await this.#snapshot(view,this.config(view))).receipt(id);
	}

	// ------------------------------------------------------------------- reduce

	/** Queues reduce targets coming from `/ctx-reduce` or the model-side tool. */
	async reduce(
		targets: readonly TagTarget[],
		source: "user" | "model",
		view: HostView,
		reason?: string,
	): Promise<QueueResult> {
		const snapshot = await this.#snapshot(view, this.config(view));
		const covered = coveredEntryIds(projectionBlocks(appliedCommittedBlocks(snapshot)));
		const paired = pairProjection(snapshot).occupied;
		const candidates: QueueResult["accepted"] = [];
		const rejected: QueueResult["rejected"] = [];

		for (const target of targets) {
			if (target.kind === "message") {
				const label = `#${target.ordinal}`;
				const entryId = snapshot.entryIdByOrdinal.get(target.ordinal);
				if (!entryId) rejected.push({ label, reason: "unknown ordinal" });
				else if (!snapshot.visibleIds.has(entryId))
					rejected.push({ label, reason: "not in current context" });
				else if (snapshot.boundaryIds.has(entryId))
					rejected.push({
						label,
						reason: "host summary boundary (/tree navigation or a compaction entry) is never reduced",
					});
				else if (paired.has(entryId))
					rejected.push({label,reason:"owned by a Tool Pair edit; use ctx_compress to edit it"});
				else if (covered.has(entryId))
					rejected.push({
						label,
						reason: "already covered by a compaction block",
					});
				// Inside the protected tail the target is accepted but does not count
				// (docs/ctx-runtime-model.md §4): it becomes actionable once it ages out.
				else candidates.push({ label, target: { kind: "message", entryId } });
				continue;
			}
			const label = `Compaction:${target.blockId}`;
			if (snapshot.state.blocks.has(target.blockId))
				candidates.push({
					label,
					target: { kind: "block", blockId: target.blockId },
				});
			else rejected.push({ label, reason: "unknown compaction block" });
		}

		const receipt = planReduction(candidates, rejected, snapshot.state, snapshot.protectedIds, snapshot.alignmentEntries);
		const { accepted } = receipt;
		if (accepted.length > 0) {
			const record: ReduceRecord = {
				type: "reduce",
				id: newRecordId(),
				timestamp: this.#now(),
				atHostEntryId: snapshot.leafId,
				op: "queue",
				targets: accepted.map((entry) => entry.target),
				source,
				...(reason !== undefined ? { reason: reason.slice(0, 2000) } : {}),
			};
			await this.#write(snapshot, [record]);
		}

		return receipt;
	}

	// ------------------------------------------------------------- compression

	/**
	 * Runs an immutable set of async compression windows. Each window is retried
	 * with the configured model chain before moving on; failed windows keep their
	 * original messages and boundaries for a later hook retry.
	 */
	async startCompression(
		view: HostView,
		trigger: CompressionTrigger,
		snapshot?: Snapshot,
		recovery?: readonly {
			scope: CompressionScope;
			job: CompressionJob;
			nextAttemptIndex?: number;
		}[],
	): Promise<void> {
		if (this.#shutDown) return;
		let storePath: string | undefined;
		let ownsSlot = false;
		try {
			const config = this.config(view);
			if (!config.enabled || (!config.autoCompress && !recovery?.some(work => work.scope.change))) return;

			const current = snapshot ?? (await this.#snapshot(view, config));
			storePath = current.path;
			if (this.#inFlight.has(current.path)) return;

			const stepOf = (entryId: string): number => current.stepByEntry.get(entryId) ?? current.currentStep;
			const windowEntries: WindowEntry[] = current.visible.map((entry) => ({
				entryId: entry.entryId,
				ordinal: entry.ordinal,
				messages: entry.messages,
				startsStep: entry.startsStep,
			}));
			let plans = recovery
				? recovery.map(({ scope }) => this.#recoveryPlan(scope, current))
				: this.#pendingCompressionPlans.get(current.path);
			if (recovery && !this.#isCompressionPlanUsable(plans!, current))
				throw new Error("Restored fixed compression sources are no longer usable");
			if (plans && !this.#isCompressionPlanUsable(plans, current)) {
				this.#pendingCompressionPlans.delete(current.path);
				this.#attempts.delete(current.path);
				plans = undefined;
			}
			if (!plans) {
				const restored = this.#restoreCompressionPlans(current, windowEntries, config);
				plans = restored && this.#isCompressionPlanUsable(restored, current) ? restored : undefined;
			}
			if (!plans) {
				const windows = selectCompressionWindows({
					entries: windowEntries,
					coveredIds: coveredEntryIds(projectionBlocks(activeCoverageBlocks(current))),
					protectedIds: current.protectedIds,
					boundaryIds: current.boundaryIds,
					tokensByEntry: current.tokensByEntry,
					minTokens: config.compressionWindowTokens,
					maxTokens: config.compressionMaxWindowTokens,
				});
				plans = windows.map((window) => {
					const steps = window.entryIds.map(stepOf);
					const context = this.#previousContext(windowEntries, window, config, stepOf);
					return {
						window,
						stepRange: { from: steps[0], to: steps[steps.length - 1] },
						context,
						targetContentVersions: this.#contentVersions(current, window.entryIds),
						contextContentVersions: this.#contentVersions(current, context?.entryIds ?? []),
						windowFingerprint: contentFingerprint(windowMessages(window)),
						contextFingerprint: context ? contentFingerprint(context.messages) : undefined,
					};
				});
			}
			if (plans.length === 0) return;

			const signature = plans.map((plan) => plan.window.entryIds.join(",")).join(";");
			const gate = this.#windowGate(current.path, signature);
			if (!gate.run) {
				this.#notifyThrottled(
					view,
					`compression paused for this session: ${gate.count} failed batch attempt(s), next try in ${formatDuration(gate.waitMs)}`,
					"warning",
				);
				return;
			}

			this.#inFlight.add(current.path);
			ownsSlot = true;
			const models = [trigger, ...(trigger.fallbacks ?? [])];
			const attemptsPerModel = Math.max(
				1,
				Math.floor(trigger.attemptsPerModel ?? config.compressionAttemptsPerModel),
			);
			const failedPlans: FixedWindowPlan[] = [];
			const nativeWork: Promise<unknown>[] = [];
			let completionQueue: Promise<unknown> = Promise.resolve();
			const adopt = <T>(operation: () => Promise<T>): Promise<T> => {
				const result = completionQueue.then(operation);
				completionQueue = result.catch(() => {});
				return result;
			};

			try {
				for (const plan of plans) {
					this.#checkBatch(trigger, config);
					const live = await this.#snapshot(view, config);
					this.#checkLifecycle(current, live);
					this.#checkBatch(trigger, config);
					if (!this.#isCompressionPlanUsable([plan], live)) return;
					const { window, stepRange, context } = plan;
					const scope = plan.scope ?? this.#compressionScope(plan, live, models, attemptsPerModel);
					const job =
						recovery?.find((item) => item.scope.planId === scope.planId)?.job ??
						(await this.#base.ports.createJob(scope));
					if (job.handlesCorrections && models.length !== 1)
						throw new Error("A native correction job requires one fixed compression model");
					const runPlan = async () => {
						const outerAttempts = job.handlesCorrections ? 1 : attemptsPerModel;

						this.#checkBatch(trigger, config);
						let accepted = false;
						let finalOutcome: CompressionOutcome | undefined;
						let attemptIndex = 0;

						for (const [modelIndex, candidate] of models.entries()) {
							for (let attempt = 0; attempt < outerAttempts; attempt += 1) {
								const ordinal = modelIndex * outerAttempts + attempt;
								if (
									ordinal <
									(recovery?.find((work) => work.scope.planId === scope.planId)?.nextAttemptIndex ?? 0)
								)
									continue;
								attemptIndex = ordinal + 1;
								await job.check();
								this.#checkBatch(trigger, config);
								const before = await this.#snapshot(view, config);
								this.#checkLifecycle(current, before);
								await job.check();
								this.#checkBatch(trigger, config);
								if (!this.#isCompressionPlanUsable([plan], before)) return false;

								const signal = AbortSignal.any([
									this.#stop.signal,
									job.signal,
									AbortSignal.timeout(COMPRESSION_TIMEOUT_MS),
									...(trigger.signal ? [trigger.signal] : []),
								]);
								signal.throwIfAborted();
								let outcome = await compressWindow({
									format: config.compressionFormat,
									planId: scope.planId,
									attemptIndex,
									targetContentVersions: scope.targetContentVersions,
									contextContentVersions: scope.contextContentVersions,
									window,
									summarizer: makeSummarizer({
										model: candidate.model,
										thinkingLevel: config.compressionThinkingLevel,
										infer: (request) => job.infer(request),
									}),
									instructions: scope.instructions ?? config.compressionInstructions,
									blockId: scope.inputBlockId ?? this.#nextBlockId(before),
									stepRange,
									maxTokens: config.compressionMaxOutputTokens || undefined,
									context,
									atHostEntryId: before.leafId,
									model: candidate.model,
									now: () => this.#now(),
									signal,
								});
								finalOutcome = outcome;
								try {
									// Only a confirmed no-commit may re-enter local adoption. Re-read the window,
									// its authority and coverage each time, retaining the sealed model outcome.
									const persist = async (remaining: number):Promise<boolean> => {
										signal.throwIfAborted();

										await job.check();
										this.#checkBatch(trigger, config);
										const completion = await this.#snapshot(view, config, current.path);
										this.#checkLifecycle(current, completion);
										await job.check();
										this.#checkBatch(trigger, config);
										signal.throwIfAborted();
										// No receipt is not proof of a denied call or a rollback. Keep all
										// host reservations/unknown state; never fabricate adoption authority.
										if (job.requiresAttemptReceipt && !outcome.attemptId)
											throw new Error("Host inference has no attempt receipt; outcome adoption unavailable");
										const blocked = remaining < 2 ? coveredEntryIds(projectionBlocks(activeCoverageBlocks(completion))) : undefined;
										const usable = this.#isCompressionPlanUsable([plan], completion) &&
											(!blocked || !window.entryIds.some(id=>blocked.has(id)));
										const blockId = this.#nextBlockId(completion);
										if (usable && outcome.status === "ok") {
											outcome = {
												...outcome,
												run: { ...outcome.run, blockId },
												block: { ...outcome.block, blockId, ...(scope.change ? { change: scope.change } : {}) },
											};
											finalOutcome = outcome;
										}
										const records: StoreRecord[] = usable
											? outcome.status === "ok"
												? [outcome.run, outcome.block]
												: [outcome.run]
											: [
													{
														...outcome.run,
														atHostEntryId: null,
														outcome: "superseded",
													},
												];
										const checkpoint = {
											stage:
												usable &&
												outcome.status !== "ok" &&
												!job.handlesCorrections &&
												attemptIndex < scope.maxAttempts
													? ("ready" as const)
													: ("finished" as const),
											state: {
												schema: "dynamite.retry-checkpoint.v1" as const,
												nextAttemptIndex: attemptIndex,
											},
										};
										try {
											await this.#write(
												completion,
												records,
												job,
												outcome.attemptId ? [outcome.attemptId] : undefined,
												checkpoint,
												remaining > 0 && !!outcome.attemptId,
											);
										} catch (error) {
											if (remaining > 0 && error instanceof AdoptionConflict) return persist(remaining - 1);
											throw error;
										}
										if (usable && outcome.status === "ok") {
											this.#blockJobs.set(`${completion.path}:${blockId}`, {
												job,
												scope,
												lifecycle: { ...completion.frame.lifecycle },
											});

											accepted = true;
											this.#notifyThrottled(
												view,
												`Compaction:${blockId} ready (${window.entryIds.length} entries, steps ${stepRange.from}-${stepRange.to}); commits at the next trigger`,
												"info",
											);
										}
										return usable;
									};
									const usable = await adopt(() => persist(2));
									if (!usable) return false;
									if (accepted) break;
								} catch (error) {
									await this.#audit(outcome, scope, describeError(error));
									throw error;
								}
							}
							if (accepted) break;
						}

						if (!accepted) {
							failedPlans.push(plan);
							const detail =
								finalOutcome?.status === "rejected"
									? finalOutcome.reason
									: finalOutcome?.status === "failed"
										? finalOutcome.error
										: "no compression model is available";
							this.#notifyThrottled(
								view,
								`compression failed (steps ${stepRange.from}-${stepRange.to}) after retry/fallback chain: ${detail}`,
								"error",
							);
						}
					};
					if (job.handlesCorrections) {
						const work = runPlan();
						// Observe immediately while subsequent source jobs are still being admitted.
						void work.catch(() => {});
						nativeWork.push(work);
					} else if ((await runPlan()) === false) return;
				}
			} finally {
				// Drain every started native job before releasing the batch slot, even if later planning fails.
				const settled = await Promise.allSettled(nativeWork);
				const failed = settled.find((result) => result.status === "rejected");
				if (failed?.status === "rejected") throw failed.reason;
			}

			if (failedPlans.length > 0) {
				this.#pendingCompressionPlans.set(current.path, failedPlans);
			} else {
				this.#pendingCompressionPlans.delete(current.path);
				this.#attempts.delete(current.path);
			}
		} catch (error) {
			this.#notifyThrottled(view, `compression crashed: ${describeError(error)}`, "error");
		} finally {
			if (ownsSlot && storePath) this.#inFlight.delete(storePath);
		}
	}

	#recoveryPlan(scope: CompressionScope, snapshot: Snapshot): FixedWindowPlan {
		const locate = (ids: readonly string[]) =>
			ids.map((id) => {
				const entry = snapshot.visible.find((entry) => entry.entryId === id);
				if (!entry) throw new Error("Persisted source entry unavailable");
				return entry;
			});
		const entries = locate(scope.targetEntryIds),
			contexts = locate(scope.contextEntryIds);
		const index = snapshot.visible.findIndex((entry) => entry.entryId === scope.targetEntryIds.at(-1));
		if (snapshot.visible[index + 1]?.entryId !== scope.anchorEntryId)
			throw new Error("Persisted compression anchor changed");
		const tokens = entries.reduce((sum, entry) => sum + (snapshot.tokensByEntry.get(entry.entryId) ?? 0), 0);
		const window: CompressionWindow = {
			entries,
			entryIds: [...scope.targetEntryIds],
			anchorEntryId: scope.anchorEntryId,
			tokens,
			fromOrdinal: entries[0].ordinal ?? scope.stepRange.from,
			toOrdinal: entries.at(-1)!.ordinal ?? scope.stepRange.to,
			oversized: tokens > this.config().compressionMaxWindowTokens,
		};
		const context: SummaryContext | undefined = contexts.length
			? {
					entryIds: [...scope.contextEntryIds],
					messages: contexts.flatMap((entry) => entry.messages),
					stepRange: scope.contextStepRange ?? {
						from: contexts[0].ordinal ?? 0,
						to: contexts.at(-1)!.ordinal ?? 0,
					},
					sourceEntries: contexts.map((entry) => ({
						entryId: entry.entryId,
						messages: entry.messages,
					})),
				}
			: undefined;
		return {
			scope,
			window,
			context,
			stepRange: scope.stepRange,
			targetContentVersions: [...scope.targetContentVersions],
			contextContentVersions: [...scope.contextContentVersions],
			windowFingerprint: scope.targetFingerprint,
			contextFingerprint: scope.contextFingerprint,
		};
	}

	#contentVersions(snapshot: Snapshot, ids: readonly string[]): string[] {
		return ids.map((id) => {
			const version = snapshot.visible.find((entry) => entry.entryId === id)?.contentVersion;
			if (!version) throw new Error("host frame lacks content version for " + id);
			return version;
		});
	}

	#checkLifecycle(initial: Snapshot, current: Snapshot): void {
		const left = initial.frame.lifecycle,
			right = current.frame.lifecycle;
		if (
			initial.path !== current.path ||
			initial.identity.sessionId !== current.identity.sessionId ||
			left.generation !== right.generation ||
			left.navigation !== right.navigation ||
			left.owner !== right.owner
		)
			throw new Error("compression lifecycle changed");
	}

	#checkBatch(trigger: CompressionTrigger, config: DynamiteConfig): void {
		this.#stop.signal.throwIfAborted();
		trigger.signal?.throwIfAborted();
		if (JSON.stringify(this.config()) !== JSON.stringify(config))
			throw new Error("compression configuration changed");
	}

	#compressionScope(
		plan: FixedWindowPlan,
		snapshot: Snapshot,
		models: readonly CompressionModelAttempt[],
		attemptsPerModel: number,
	): CompressionScope {
		return {
			planId: newRecordId(),
			inputBlockId: this.#nextBlockId(snapshot),
			basis: snapshot.frame.basis,
			sessionId: snapshot.identity.sessionId,
			targetEntryIds: [...plan.window.entryIds],
			contextEntryIds: [...(plan.context?.entryIds ?? [])],
			targetFingerprint: contentFingerprint(windowMessages(plan.window)),
			targetContentVersions: [
				...(plan.targetContentVersions ?? this.#contentVersions(snapshot, plan.window.entryIds)),
			],
			contextContentVersions: [
				...(plan.contextContentVersions ?? this.#contentVersions(snapshot, plan.context?.entryIds ?? [])),
			],
			contextFingerprint: plan.context ? contentFingerprint(plan.context.messages) : undefined,
			anchorEntryId: plan.window.anchorEntryId,
			stepRange: { ...plan.stepRange },
			contextStepRange: plan.context?.stepRange,
			targetMessages: structuredClone(windowMessages(plan.window)),
			contextMessages: structuredClone(plan.context?.messages ?? []),
			models: models.map(({ model }) => ({ ...model })),
			maxAttempts: models.length * attemptsPerModel,
		};
	}

	async #audit(outcome: CompressionOutcome, scope: CompressionScope, reason: string): Promise<void> {
		try {
			await this.#base.ports.audit?.(outcome, scope, reason);
		} catch {
			/* Host audit failure never grants active authority. */
		}
	}

	/** Whether a cached plan still describes the current canonical projection. */
	#isCompressionPlanUsable(plans: readonly FixedWindowPlan[], snapshot: Snapshot): boolean {
		const visibleById = new Map(snapshot.visible.map((entry, index) => [entry.entryId, { entry, index }]));
		return plans.every(
			({
				window,
				context,
				windowFingerprint,
				contextFingerprint,
				targetContentVersions,
				contextContentVersions,
			}) => {
				if (
					!blockReadiness(
						{
							blockId: 0,
							originalBlockIds: window.entryIds,
							text: "",
							verified: true,
							sourceContentVersions: targetContentVersions,
							contextContentVersions,
							contextEntryIds: context?.entryIds,
						},
						snapshot.visibleIds,
						snapshot.protectedIds,
						snapshot.boundaryIds,
						snapshot.visible,
					).ready
				)
					return false;
				const resolved = window.entries.map((entry) => visibleById.get(entry.entryId));
				if (resolved.some((item) => item === undefined)) return false;
				const located = resolved as {
					entry: (typeof window.entries)[number];
					index: number;
				}[];
				if (located.some((item, index) => index > 0 && item.index !== located[index - 1].index + 1))
					return false;
				const currentWindowMessages = located.flatMap(({ entry }) => entry.messages);
				if (windowFingerprint && contentFingerprint(currentWindowMessages) !== windowFingerprint)
					return false;
				const windowMatches = located.every(({ entry: current }, index) => {
					const expected = window.entries[index];
					return (
						current.messages.length === expected.messages.length &&
						current.messages.every((message, messageIndex) =>
							sameMessage(message, expected.messages[messageIndex]),
						)
					);
				});
				if (!windowMatches) return false;
				if (!context?.entryIds) return true;
				const contextResolved = context.entryIds.map((entryId) => visibleById.get(entryId));
				if (contextResolved.some((item) => item === undefined)) return false;
				const contextLocated = contextResolved as {
					entry: (typeof window.entries)[number];
					index: number;
				}[];
				if (
					contextLocated.some(
						(item, index) => index > 0 && item.index !== contextLocated[index - 1].index + 1,
					)
				)
					return false;
				const currentContextMessages = contextLocated.flatMap(({ entry }) => entry.messages);
				if (contextFingerprint && contentFingerprint(currentContextMessages) !== contextFingerprint)
					return false;
				return (
					currentContextMessages.length === context.messages.length &&
					currentContextMessages.every((message, index) => sameMessage(message, context.messages[index]))
				);
			},
		);
	}

	/**
	 * Read-only context for one window: the last `compressionContextSteps` steps
	 * before it, which stored blocks already cover. Sending them lets a summary
	 * keep continuity without the compressor re-summarizing material it already
	 * replaced (docs/ctx-runtime-model.md §4).
	 */
	#previousContext(
		entries: readonly WindowEntry[],
		window: CompressionWindow,
		config: DynamiteConfig,
		stepOf: (entryId: string) => number,
	): SummaryContext | undefined {
		if (config.compressionContextSteps <= 0) return undefined;
		const index = entries.findIndex((entry) => entry.entryId === window.entryIds[0]);
		if (index <= 0) return undefined;
		const selection = contextStepsBefore(entries, index, config.compressionContextSteps);
		if (!selection) return undefined;
		const messages = selection.entries.flatMap((entry) => entry.messages);
		if (messages.length === 0) return undefined;
		const first = selection.entries[0].entryId;
		const last = selection.entries[selection.entries.length - 1].entryId;
		return {
			messages,
			stepRange: { from: stepOf(first), to: stepOf(last) },
			entryIds: selection.entries.map((entry) => entry.entryId),
			sourceEntries: selection.entries.map((entry) => ({
				entryId: entry.entryId,
				messages: entry.messages,
			})),
		};
	}

	/**
	 * Retry gate for one session (store path), not for one window shape: a growing
	 * prefix would otherwise buy a fresh budget on every turn. Three attempts, then
	 * one retry per cooldown until a run succeeds (success clears the gate). Growth
	 * of the free region is not recovery — only a landed block is, and that cannot
	 * happen while the runs keep failing, so recovery has to be time-based.
	 */
	#windowGate(storePath: string, signature: string): { run: boolean; count: number; waitMs: number } {
		const now = this.#nowMs();
		const gate = this.#attempts.get(storePath);
		if (gate && now < gate.retryAfterMs) {
			return { run: false, count: gate.count, waitMs: gate.retryAfterMs - now };
		}
		const count = gate ? gate.count + 1 : 1;
		this.#attempts.set(storePath, {
			signature,
			count,
			retryAfterMs: count >= MAX_WINDOW_ATTEMPTS ? now + WINDOW_RETRY_COOLDOWN_MS : 0,
		});
		return { run: true, count, waitMs: 0 };
	}

	/** Wall clock; the host clock is used when it parses, so tests can move it. */
	#nowMs(): number {
		const parsed = Date.parse(this.#now());
		return Number.isFinite(parsed) ? parsed : Date.now();
	}

	/**
	 * Next free block id, taken from every record in the store file (not only the
	 * ones on the current leaf): a rewind must never let a new block reuse an id
	 * that an off-path record already used.
	 */
	#nextBlockId(snapshot: Snapshot): number {
		return (
			1 +
			snapshot.records.reduce((n, record) => (record.type === "block" ? Math.max(n, record.blockId) : n), 0)
		);
	}

	// -------------------------------------------------------------------- flush

	/**
	 * `/ctx-flush`: one standard trigger, applied immediately instead of waiting for
	 * a pressure trigger or compatible rewrite. It also applies a queued reduce on its
	 * own; it only refuses when there is nothing at all to apply.
	 */
	async flush(view: HostView): Promise<FlushResult> {
		const config = this.config(view);
		const snapshot = await this.#snapshot(view, config);
		const survey = surveyFor(snapshot, committedBlocks(snapshot));
		const selection = this.#selection(snapshot, survey);
		const {blocks:ready, eligible:{pairCount}} = selection;
		// The post-commit queue follows from exactly these records. No extra
		// read may convert a confirmed commit into a failed refresh.
		const remaining = this.#counts(selection.after);
		const committed = await this.#commitTrigger(view, snapshot, "flush", survey, undefined, selection);
		const details = {
			artifactVersion:committed.artifactVersion ?? snapshot.frame.artifacts.version,
			applied:{...selection.eligible,blockIds:committed.blockIds},
			remaining,
		};
		if (!committed.changed) return {
			ok:false, message:"nothing to flush: no applicable candidate or countable reduce item (queue and store unchanged)", ...details,
		};
		const parts: string[] = [];
		if (pairCount) parts.push(`applied ${pairCount} Tool Pair edit(s)`);
		if (ready.length > 0)
			parts.push(`committed ${ready.map((block) => `Compaction:${block.blockId}`).join(", ")}`);
		if (committed.reducedTargets.length > 0)
			parts.push(`applied ${committed.reducedTargets.length} reduce item(s)`);
		return { ok: true, message: parts.join("; "), ...details };
	}

	// ------------------------------------------------------------------- status

	/** `/ctx-info` body. */
	async info(view: HostView): Promise<string> {
		const config = this.config(view);
		const snapshot = await this.#snapshot(view, config);
		const committed = appliedCommittedBlocks(snapshot);
		const ready = candidateBlocks(snapshot);
		const survey = surveyFor(snapshot, committed);
		const usage = totalUsage(snapshot.state.runs);
		const lines: string[] = [];

		lines.push(`session ${snapshot.identity.sessionId}`);
		lines.push(`store ${snapshot.path}`);
		lines.push(
			`turns: current ${snapshot.currentTurn} · steps: current ${snapshot.currentStep} · compressed through step ${this.#candidateThroughStep(snapshot, committed)} · candidates cover through step ${this.#candidateThroughStep(snapshot, ready)} · compression ${this.#inFlight.has(snapshot.path) ? "in flight" : "idle"}`,
		);
		const committedLabel =
			committed.length > 0 ? ` (${committed.map((block) => block.blockId).join(",")})` : "";
		lines.push(
			`blocks: committed ${committed.length}${committedLabel} · candidates ${ready.length} · queue ${snapshot.state.pending.length} item(s) ≈${survey.queuedTokens}/${config.queueThresholdTokens} tok`,
		);
		lines.push(
			`protected tail: last ${config.protectedTail.steps} steps || ${config.protectedTail.tokens} tokens · ${snapshot.protectedIds.size} entr(ies)`,
		);
		lines.push(
			`accounting: prompt ${snapshot.accounting.lastPromptTokens ?? 0} tok · new work ${snapshot.accounting.newWorkTokens} tok · phase resets ${snapshot.accounting.phaseResets} · measured ${snapshot.accounting.measuredEntries}/estimated ${snapshot.accounting.estimatedEntries} entr(ies)`,
		);
		const lastTrigger = snapshot.state.cursor?.lastTrigger;
		if (lastTrigger) {
			lines.push(
				`last trigger: ${lastTrigger.policyReason ?? lastTrigger.cause} · blocks ${lastTrigger.appliedBlockIds.length} · tokensBefore ${lastTrigger.tokensBefore}`,
			);
		}
		lines.push(`models: ${formatTimeline(snapshot.state.runs)}`);
		const failure = lastFailure(snapshot.state.runs);
		if (failure) lines.push(`last failure: ${failure}`);
		lines.push(
			`ledger: ${snapshot.state.runs.length} run(s) · input ${usage.input} · output ${usage.output} · cacheRead ${usage.cacheRead} · cacheWrite ${usage.cacheWrite}`,
		);
		const unknownRuns = snapshot.state.runs.filter((run) => run.usageStatus !== "reported").length;
		if (unknownRuns)
			lines.push(`usage: ${unknownRuns} run(s) with unknown usage; ledger totals are reported lower bounds`);
		return lines.join("\n");
	}

	/**
	 * Structured counterpart of `info()` for the `/dynamite` Status category.
	 * Both read the same snapshot; this one returns values, not prose.
	 */
	async status(view: HostView, options?: { application?: boolean }): Promise<DynamiteStatus> {
		const config = this.config(view);
		const snapshot = await this.#snapshot(view, config);
		const committed = appliedCommittedBlocks(snapshot);
		const survey = surveyFor(snapshot, committed);
		const usage = snapshot.frame.usage;
		const runs = snapshot.state.runs;
		const last = runs.at(-1);
		const status: DynamiteStatus = {
			blocks: {
				count: committed.length,
				throughStep: this.#candidateThroughStep(snapshot, committed),
			},
			queue: {
				count: snapshot.state.pending.length,
				tokens: survey.queuedTokens,
			},
			compression: this.#inFlight.has(snapshot.path) ? "in flight" : "idle",
		};
		if (options?.application) {
			const {selected,current,after} = this.#preview(snapshot,survey);
			// Never advance the application planner's trend or waiting counters for a read.
			const countText = snapshot.frame.planning?.countText;
			const meter = countText && materialMeter({weight:estimateMessageTokens, materialText:weightedText, countText});
			const total = (messages: MessageLike[]) => meter ? meter.material(messages).total : estimateTokens(messages);
			status.application = {
				artifactVersion: snapshot.frame.artifacts.version,
				candidates: this.#counts(snapshot),
				eligible: selected.eligible,
				estimatedNetTokens: current === after ? 0 : total(current.messages) - total(after.messages),
			};
		}
		// Occupancy is only meaningful once the host has reported a real window.
		if (usage && tokenCount(usage.tokens) && knownWindow(usage.contextWindow) &&
			usage.percent !== undefined && Number.isFinite(usage.percent) && usage.percent >= 0)
			status.occupancy = {
				tokens: usage.tokens,
				percent: usage.percent,
				contextWindow: usage.contextWindow,
			};
		if (last)
			status.lastRun = {
				outcome: last.outcome,
				stepRange: `${last.stepRange.from}-${last.stepRange.to}`,
				input: last.usage.input,
				output: last.usage.output,
				usageStatus: last.usageStatus ?? "unknown",
			};
		const failure = lastFailure(runs);
		if (failure) status.lastFailure = failure;
		return status;
	}

	/** Read existing sidecars only; no job is minted and no provider is called. */
	async artifacts(view: HostView): Promise<readonly ArtifactView[]> {
		const snapshot = await this.#snapshot(view, this.config(view));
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
					(!!fingerprint && contentFingerprint(entries.flatMap((entry) => entry!.messages)) === fingerprint))
			);
		};
		const result: ArtifactView[] = [...snapshot.state.blocks.values()]
			.filter((block) => block.artifacts)
			.map((block) => ({
				blockId: block.blockId,
				runId: block.runId,
				sourceEntryIds: [...block.originalBlockIds],
				contextEntryIds: [...(block.contextEntryIds ?? [])],
				sourceContentVersions: [...(block.sourceContentVersions ?? [])],
				contextContentVersions: [...(block.contextContentVersions ?? [])],
				sourceFingerprint: block.sourceFingerprint,
				contextFingerprint: block.contextFingerprint,
				sourceStatus:
					matches(block.originalBlockIds, block.sourceContentVersions, block.sourceFingerprint) &&
					matches(block.contextEntryIds ?? [], block.contextContentVersions, block.contextFingerprint)
						? "current"
						: "stale",
				artifacts: structuredClone(block.artifacts!),
			}));
		const freeze = (value: unknown): void => {
			if (!value || typeof value !== "object") return;
			for (const child of Object.values(value)) freeze(child);
			Object.freeze(value);
		};
		freeze(result);
		return result;
	}

	/** Read-only residency and occupancy projection inspection; performs zero model calls or mutations. */
	async inspectProjection(
		view: HostView,
		options?: { offset?: number; limit?: number },
	): Promise<ProjectionInspection> {
		const config = this.config(view);
		const snapshot = await this.#snapshot(view, config);
		const committed = appliedCommittedBlocks(snapshot);
		return buildProjectionInspection({
			snapshot,
			config,
			requestEstimate: this.#requestEstimate(snapshot),
			inFlight: this.#inFlight.has(snapshot.path),
			throughStep: this.#candidateThroughStep(snapshot, committed),
			...options,
		});
	}

	/** Read-only pending/applied changes, reduce queue and background candidates; performs zero model calls. */
	async inspectChanges(view: HostView): Promise<ChangesInspection> {
		const config = this.config(view);
		const snapshot = await this.#snapshot(view, config);
		return buildChangesInspection(snapshot, config);
	}

	/** Read-only paginated P1–P4 block inspection; performs zero model calls. */
	async inspectArtifacts(
		view: HostView,
		options?: { offset?: number; limit?: number },
	): Promise<ArtifactsInspection> {
		const snapshot = await this.#snapshot(view, this.config(view));
		return buildArtifactsInspection(snapshot, options);
	}

	/** Highest step a ready candidate would cover (0 when none). */
	#candidateThroughStep(snapshot: Snapshot, blocks: readonly BlockRecord[]): number {
		let through = 0;
		for (const block of blocks) {
			for (const entryId of block.originalBlockIds) {
				const step = snapshot.stepByEntry.get(entryId);
				if (step !== undefined && step > through) through = step;
			}
		}
		return through;
	}

	// ---------------------------------------------------------------- internals

	config(view?: HostView): DynamiteConfig {
		const { config, warnings } = normalizeConfig(
			typeof this.#base.config === "function" ? this.#base.config() : this.#base.config,
		);
		for (const warning of warnings) if (view) this.#notifyThrottled(view, `config: ${warning}`, "warning");
		return config;
	}

	#now(): string {
		return this.#base.now ? this.#base.now() : new Date().toISOString();
	}

	#notifyThrottled(view: HostView, message: string, level: NotifyLevel): void {
		const last = this.#notifications.get(message);
		const current = Date.now();
		if (last !== undefined && current - last < NOTIFY_THROTTLE_MS) return;
		this.#notifications.set(message, current);
		if (this.#shutDown) return;
		// Never let a notification escape into the caller: this runs on async
		// completion paths whose rejections are unhandled and end the process.
		try {
			view.notify?.(message, level);
		} catch {
			// host context already gone; the store keeps the durable record
		}
	}

	async #snapshot(view: HostView, config: DynamiteConfig, completionKey?: string): Promise<Snapshot> {
		if (this.#shutDown) throw new Error("Dynamite shutdown");
		let received: RuntimeFrame;
		try {
			received = await view.readFrame();
		} catch (error) {
			if (completionKey)
				this.#storageFaults.set(
					completionKey,
					"unknown storage: unreadable completion frame: " + describeError(error),
				);
			throw error;
		}
		if (this.#shutDown) throw new Error("Dynamite shutdown");
		if (this.#storageFaults.has(received.artifacts.key))
			throw new Error(this.#storageFaults.get(received.artifacts.key));
		// Never clone the opaque basis. Only copy untrusted DTO data.
		const frame = {
			...received,
			lifecycle: structuredClone(received.lifecycle),
			session: structuredClone(received.session),
			fileEntries: structuredClone(received.fileEntries),
			rawMessages: structuredClone(received.rawMessages),
			contextEntries: structuredClone(received.contextEntries),
			artifacts: {
				...received.artifacts,
				records: structuredClone(received.artifacts.records),
			},
		};
		try {
			return buildSnapshot({ frame, protectedTail: config.protectedTail });
		} catch (error) {
			this.#storageFaults.set(frame.artifacts.key, describeError(error));
			throw error;
		}
	}

	#restoreCompressionPlans(
		snapshot: Snapshot,
		entries: readonly WindowEntry[],
		config: DynamiteConfig,
	): FixedWindowPlan[] | undefined {
		const byId = new Map(entries.map((entry, index) => [entry.entryId, { entry, index }]));
		const blockKeys = new Set(
			[...snapshot.state.blocks.values()].map((block) => block.originalBlockIds.join("\u0000")),
		);
		const latest = new Map<string, RunRecord>();
		for (const run of snapshot.state.runs) {
			if (run.windowEntryIds && run.windowEntryIds.length > 0)
				latest.set(run.windowEntryIds.join("\u0000"), run);
		}
		const candidates = [...latest.entries()]
			.filter(
				([key, run]) =>
					!blockKeys.has(key) &&
					(run.outcome === "failed" || run.outcome === "rejected") &&
					!!run.windowEntryIds,
			)
			.map(([, run]) => run)
			.sort((left, right) => {
				const leftIndex = byId.get(left.windowEntryIds?.[0] ?? "")?.index ?? Infinity;
				const rightIndex = byId.get(right.windowEntryIds?.[0] ?? "")?.index ?? Infinity;
				return leftIndex - rightIndex;
			});
		if (candidates.length === 0) return undefined;

		const plans: FixedWindowPlan[] = [];
		for (const run of candidates) {
			const ids = run.windowEntryIds;
			if (!ids || ids.length === 0) continue;
			const located = ids.map((id) => byId.get(id));
			if (located.some((item) => item === undefined)) continue;
			const resolved = located as { entry: WindowEntry; index: number }[];
			if (resolved.some((item, index) => index > 0 && item.index !== resolved[index - 1].index + 1)) continue;
			const first = resolved[0];
			const last = resolved[resolved.length - 1];
			const anchor = entries[last.index + 1];
			if (!anchor) continue;
			const fromOrdinal = first.entry.ordinal;
			const toOrdinal = last.entry.ordinal;
			if (fromOrdinal === undefined || toOrdinal === undefined) continue;

			let context: SummaryContext | undefined;
			if (run.contextEntryIds && run.contextEntryIds.length > 0) {
				const contextLocated = run.contextEntryIds.map((id) => byId.get(id));
				if (contextLocated.some((item) => item === undefined)) continue;
				const contextEntries = contextLocated.map((item) => (item as { entry: WindowEntry }).entry);
				context = {
					messages: contextEntries.flatMap((entry) => entry.messages),
					stepRange: run.contextStepRange ?? {
						from: contextEntries[0].ordinal ?? 0,
						to: contextEntries[contextEntries.length - 1].ordinal ?? 0,
					},
					entryIds: [...run.contextEntryIds],
					sourceEntries: contextEntries.map((entry) => ({
						entryId: entry.entryId,
						messages: entry.messages,
					})),
				};
			}

			const windowEntries = resolved.map((item) => item.entry);
			const tokens = windowEntries.reduce(
				(total, entry) => total + (snapshot.tokensByEntry.get(entry.entryId) ?? 0),
				0,
			);
			const restoredWindow: CompressionWindow = {
				entries: windowEntries,
				entryIds: [...ids],
				anchorEntryId: anchor.entryId,
				tokens,
				fromOrdinal,
				toOrdinal,
				oversized: tokens > config.compressionMaxWindowTokens,
			};
			plans.push({
				window: restoredWindow,
				stepRange: run.stepRange,
				context,
				targetContentVersions: run.windowContentVersions,
				contextContentVersions: run.contextContentVersions,
				windowFingerprint: run.windowFingerprint ?? contentFingerprint(windowMessages(restoredWindow)),
				contextFingerprint:
					run.contextFingerprint ?? (context ? contentFingerprint(context.messages) : undefined),
			});
		}
		return plans.length > 0 ? plans : undefined;
	}

	#projectOnce(snapshot: Snapshot, messages: MessageLike[]): ProjectionOutcome {
		const pairs = pairProjection(snapshot).ranges;
		const blocks = snapshot.state.blocks.size && [...snapshot.state.committedBlockIds].some(id => snapshot.state.blocks.get(id)?.change)
			? appliedCommittedBlocks(snapshot) : [];
		const completed = blocks.length ? completedCompressionCalls(snapshot, [
			...pairs, ...blocks.map(block => ({sourceEntryIds: block.originalBlockIds})),
		], blocks) : [];
		return project({
			messages,
			visible: snapshot.visible,
			alignmentEntries: snapshot.alignmentEntries,
			state: projectionState(snapshot),
			edited: [...pairs,...completed],
			protectedIds: snapshot.protectedIds,
			boundaryIds: snapshot.boundaryIds,
		});
	}

	async #write(
		snapshot: Snapshot,
		records: StoreRecord[],
		job?: CompressionJob,
		attemptIds?: readonly string[],
		checkpoint?: import("./ports.ts").WorkCheckpoint,
		retryConflict = false,
	): Promise<string> {
		if (this.#shutDown) throw new Error("Dynamite shutdown");
		if (this.#storageFaults.has(snapshot.path)) throw new Error(this.#storageFaults.get(snapshot.path));
		try {
			const receipt = await this.#base.ports.append({
				basis: snapshot.frame.basis,
				artifactKey: snapshot.path,
				expectedVersion: snapshot.frame.artifacts.version,
				records: records.map(encodeRecord),
				job,
				attemptIds,
				checkpoint,
				...(retryConflict && { retryConflict }),
			});
			if (receipt.status === "conflict" && retryConflict) throw new AdoptionConflict(receipt.error);
			if (
				receipt.status !== "committed" ||
				!receipt.version ||
				receipt.version === snapshot.frame.artifacts.version
			)
				throw new Error(receipt.status === "committed" ? "invalid persistence receipt" : receipt.error);
			return receipt.version;
		} catch (error) {
			if (error instanceof AdoptionConflict) throw error;
			const detail = "storage persistence failed or unknown: " + describeError(error);
			this.#storageFaults.set(snapshot.path, detail);
			throw new Error(detail);
		}
	}

	async #afterTrigger(
		view: HostView,
		config: DynamiteConfig,
		before: Snapshot,
		expectedVersion: string,
	): Promise<Snapshot> {
		const current = await this.#snapshot(view, config);
		this.#checkLifecycle(before, current);
		if (current.path !== before.path || current.frame.artifacts.version !== expectedVersion) {
			const error = "unknown storage: post-trigger artifact version mismatch";
			this.#storageFaults.set(before.path, error);
			throw new Error(error);
		}
		return current;
	}

	/** Commits a trigger: candidate blocks plus the reduce items it may apply. */
	async #commitTrigger(
		view: HostView,
		snapshot: Snapshot,
		cause: TriggerCause,
		survey: ReturnType<typeof surveyFor>,
		policyReason?: NonNullable<CursorRecord["lastTrigger"]>["policyReason"],
		selection = this.#selection(snapshot, survey, cause === "force"),
		measured?: number,
	): Promise<{
		changed: boolean;
		reducedTargets: QueueTarget[];
		blockIds: number[];
		artifactVersion?: string;
	}> {
		const {blocks:ready, targets:reduceTargets, pairIds:appliedPairIds} = selection;
		if (ready.length === 0 && reduceTargets.length === 0 && !appliedPairIds.length) {
			return { changed: false, reducedTargets: [], blockIds: [] };
		}

		const rendered = this.#projectOnce(selection.after, snapshot.alignmentEntries.flatMap(e=>e.messages));
		if (!rendered.aligned || ready.some(b=>!rendered.appliedBlockIds.includes(b.blockId)))
			throw Error("Selected replacement cannot be projected");
		await this.#summaryRanges(snapshot, ready);
		const records: StoreRecord[] = [];
		if (reduceTargets.length > 0) {
			const releasedTokens = survey.items.reduce(
				(sum, item) => (item.countable ? sum + item.tokens : sum),
				0,
			);
			records.push({
				type: "reduce",
				id: newRecordId(),
				timestamp: this.#now(),
				atHostEntryId: snapshot.leafId,
				op: "apply",
				targets: reduceTargets,
				trigger: cause,
				releasedTokens,
			} satisfies ReduceRecord);
		}

		records.push({
			type: "cursor",
			id: newRecordId(),
			timestamp: this.#now(),
			atHostEntryId: snapshot.leafId,
			compressedThroughStep: this.#compressedThroughStep(snapshot, ready),
			protectedTail: { ...this.config(view).protectedTail },
			lastTrigger: {
				cause,
				...(policyReason ? {policyReason} : {}),
				tokensBefore: measured ?? snapshot.frame.usage?.tokens ?? 0,
				appliedBlockIds: ready.map((block) => block.blockId),
				...(appliedPairIds.length ? {appliedPairIds} : {}),
			},
		});

		const artifactVersion = await this.#write(snapshot, records);
		return {
			changed: true,
			artifactVersion,
			reducedTargets: reduceTargets,
			blockIds: ready.map((block) => block.blockId),
		};
	}

	/** Highest step index covered by the blocks this trigger commits. */
	#compressedThroughStep(snapshot: Snapshot, blocks: readonly BlockRecord[]): number {
		let through = 0;
		for (const block of [...appliedCommittedBlocks(snapshot), ...blocks]) {
			for (const entryId of block.originalBlockIds) {
				const step = snapshot.stepByEntry.get(entryId);
				if (step !== undefined && step > through) through = step;
			}
		}
		return through;
	}
}

/** Coarse duration for operator-facing notices ("next attempt in 10m"). */
function formatDuration(ms: number): string {
	const seconds = Math.max(1, Math.round(ms / 1000));
	if (seconds < 90) return `${seconds}s`;
	return `${Math.round(seconds / 60)}m`;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Reason recorded by one run that did not produce a block. */
function runFailureDetail(run: RunRecord): string | undefined {
	if (run.outcome === "failed") return run.error;
	if (run.outcome === "rejected") return run.reason;
	return undefined;
}

/** Reason recorded by the newest run that did not produce a block. */
function lastFailure(runs: readonly RunRecord[]): string | undefined {
	for (let index = runs.length - 1; index >= 0; index--) {
		const run = runs[index];
		const detail = runFailureDetail(run);
		if (detail) return `${detail} (steps ${run.stepRange.from}-${run.stepRange.to})`;
	}
	return undefined;
}

/** "t1-2 model · t3-3 other (1 not accepted)" — empty when nothing ran yet. */
function formatTimeline(runs: readonly RunRecord[]): string {
	const stretches = modelTimeline(runs).map(
		(stretch) =>
			`t${stretch.from}-${stretch.to} ${stretch.model}${stretch.failures > 0 ? ` (${stretch.failures} not accepted)` : ""}`,
	);
	return stretches.length > 0 ? stretches.join(" · ") : "none yet";
}
