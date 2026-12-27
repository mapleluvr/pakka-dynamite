/**
 * Pure record codec and fold for Dynamite's per-session artifact log.
 *
 * Acquisition and physical persistence are provided by the host ports. The
 * historical Pi JSONL layout is retained only in test helpers and git history.
 * Records are anchored through atHostEntryId and fold only along the current
 * ancestor path, preserving branch semantics without a second session tree.
 */

import { createHash } from "node:crypto";
import { decodePairRecord, type PairRecord } from "./tool-pairs.ts";
import { decodeArtifacts, type CompactionArtifacts } from "./artifacts.ts";

export const DYNAMITE_DIR_NAME = "dynamite";
export const DYNAMITE_SESSIONS_DIR_NAME = "sessions";
export const STORE_SCHEMA_VERSION = 1;
export const PLUGIN_NAME = "pi-dynamite";

export type UsageRecord = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
};

export type RunOutcome = "accepted" | "rejected" | "failed" | "superseded";

export type HeaderRecord = {
	type: "dynamite-header";
	schemaVersion: number;
	id: string;
	timestamp: string;
	cwd: string;
	sessionFile: string;
	parentSession?: string;
	plugin: { name: string; version: string };
};

export type RunRecord = {
	type: "run";
	id: string;
	timestamp: string;
	atHostEntryId: string | null;
	stepRange: { from: number; to: number };
	model: { provider: string; id: string };
	usage: UsageRecord;
	/** Missing provider reports are unknown spend, not confirmed zero. */
	usageStatus?: "reported" | "unknown";
	planId?: string;
	attemptIndex?: number;
	outcome: RunOutcome;
	blockId?: number;
	/** Assistant steps of the read-only previous context sent with the window. */
	contextStepRange?: { from: number; to: number };
	/** Exact source entries of the fixed compression window. */
	windowEntryIds?: string[];
	/** Fingerprint of the exact target messages sent to the compressor. */
	windowFingerprint?: string;
	windowContentVersions?: string[];
	contextContentVersions?: string[];
	/** Exact source entries of the read-only previous context, when present. */
	contextEntryIds?: string[];
	/** Fingerprint of the exact previous-context messages sent to the compressor. */
	contextFingerprint?: string;
	/** Provider/host error for `failed` runs, kept so a failure stays diagnosable. */
	error?: string;
	/** Verification reason for `rejected` runs. */
	reason?: string;
};

export type BlockRecord = {
	type: "block";
	id: string;
	timestamp: string;
	atHostEntryId: string | null;
	blockId: number;
	originalBlockIds: string[];
	text: string;
	runId: string;
	verified: boolean;
	/** Agent replacement identity; runId names the operation when no inference was made. */
	change?: { id: string; digest: string; replaces?: number[]; residualEntryIds: string[]; preservedUserIds?: string[]; preservedCustomIds?: string[]; reason?: string };
	/** Source-linked P2/P3/P4; persisted atomically with P1 and its run. */
	artifacts?: CompactionArtifacts;
	/** SHA-256 of effective target/context messages for later application. */
	sourceFingerprint?: string;
	sourceContentVersions?: string[];
	contextContentVersions?: string[];
	contextEntryIds?: string[];
	contextFingerprint?: string;
};

export type ReduceOperation = "queue" | "unqueue" | "apply";

export type ReduceTargetRecord =
	| { kind: "message"; entryId: string; callGroup?: string }
	| { kind: "block"; blockId: number };

export type ReduceRecord = {
	type: "reduce";
	id: string;
	timestamp: string;
	atHostEntryId: string | null;
	op: ReduceOperation;
	targets: ReduceTargetRecord[];
	/** Who queued it; `apply` records are written by the engine itself. */
	source?: "user" | "model";
	reason?: string;
	trigger?: string;
	releasedTokens?: number;
};

export type TriggerCause = "occupancy" | "reduce-threshold" | "flush" | "force";

function isPolicyReason(value: unknown): value is NonNullable<NonNullable<CursorRecord["lastTrigger"]>["policyReason"]> {
	return value === "volume" || value === "wait" || value === "ride" || value === "pressure" || value === "urgent";
}

export type CursorRecord = {
	type: "cursor";
	id: string;
	timestamp: string;
	atHostEntryId: string | null;
	compressedThroughStep: number;
	/** The tail in force when the trigger ran (unit: agentic step). */
	protectedTail: { steps: number; tokens: number };
	lastTrigger?: {
		cause: TriggerCause;
		/** Optional refinement; keep the legacy trigger class readable by older stores. */
		policyReason?: import("./application-policy.ts").ApplicationDecision["reason"];
		tokensBefore: number;
		appliedBlockIds: number[];
		appliedPairIds?: string[];
	};
};

/** A versioned display decision. The transport can still reject the plan. */
export type PrefixRecord = {
	type: "prefix";
	id: string;
	timestamp: string;
	atHostEntryId: string | null;
	additions: import("./step-feedback.ts").PrefixDecision[];
	remove: string[];
	/** Planned prose bindings only; no transport acknowledgement. */
	addresses?: [string, string][];
};

export type StoreRecord =
	| import("./history-cut.ts").CutRecord
	| PrefixRecord
	| PairRecord
	| HeaderRecord
	| RunRecord
	| BlockRecord
	| ReduceRecord
	| CursorRecord;

export type StoreState = {
	cuts?: import("./history-cut.ts").CutRecord[];
	prefix: Map<string, import("./step-feedback.ts").PrefixDecision>;
	addresses: Map<string, string>;
	pairRecords: PairRecord[];
	appliedPairIds: Set<string>;
	header?: HeaderRecord;
	blocks: Map<number, BlockRecord>;
	runs: RunRecord[];
	/** Queued but not yet applied. */
	pending: ReduceTargetRecord[];
	/** Applied by a trigger; the projection omits these. */
	applied: ReduceTargetRecord[];
	/** Blocks a trigger has committed; the projection substitutes these. */
	committedBlockIds: Set<number>;
	/** Retired request representations remain available as artifacts. */
	retiredBlockIds: Set<number>;
	cursor?: CursorRecord;
	/** Records skipped because their anchor is not on the current path. */
	offPath: number;
};

export type SessionIdentity = {
	/** Pi agent dir returned by `getAgentDir()`. */
	agentDir: string;
	/** Pi session id (also part of the Pi file name). */
	sessionId: string;
	/** Absolute path of the Pi session file, when known. */
	sessionFile?: string;
	cwd: string;
	parentSession?: string;
};

/** Session identity without the agent dir (which the engine holds separately). */
export type SessionIdentityInput = Omit<SessionIdentity, "agentDir">;

export function makeHeader(
	identity: SessionIdentity,
	version: string,
	now: string,
): HeaderRecord {
	const header: HeaderRecord = {
		type: "dynamite-header",
		schemaVersion: STORE_SCHEMA_VERSION,
		id: identity.sessionId,
		timestamp: now,
		cwd: identity.cwd,
		sessionFile: identity.sessionFile
			? identity.sessionFile.split(/[/\\]/).at(-1) || ""
			: `${identity.sessionId}.jsonl`,
		plugin: { name: PLUGIN_NAME, version },
	};
	if (identity.parentSession) header.parentSession = identity.parentSession;
	return header;
}

export function newRecordId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Own enumerable fields of a value, when it is a plain object. */
function fields(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value))
		return undefined;
	return Object.fromEntries(Object.entries(value));
}

function asStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const values = value.filter((item): item is string => typeof item === "string");
	return values.length === value.length ? values : undefined;
}

function parseTarget(value: unknown): ReduceTargetRecord | undefined {
	const raw = fields(value);
	if (!raw) return undefined;
	if (raw.kind === "message") {
		const entryId = asString(raw.entryId);
		if (entryId === undefined) return;
		const proof = raw.callGroup;
		if (proof === undefined) return {kind:"message", entryId};
		if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return;
		return {kind:"message", entryId, callGroup:proof};
	}
	if (raw.kind === "block") {
		const blockId = asNumber(raw.blockId);
		return blockId === undefined ? undefined : { kind: "block", blockId };
	}
	return undefined;
}

function parseHeader(raw: Record<string, unknown>): HeaderRecord | undefined {
	const schemaVersion = asNumber(raw.schemaVersion);
	const id = asString(raw.id);
	const timestamp = asString(raw.timestamp);
	const cwd = asString(raw.cwd);
	const sessionFile = asString(raw.sessionFile);
	const plugin = fields(raw.plugin);
	if (schemaVersion === undefined || id === undefined || timestamp === undefined)
		return undefined;
	if (cwd === undefined || sessionFile === undefined || !plugin)
		return undefined;

	const header: HeaderRecord = {
		type: "dynamite-header",
		schemaVersion,
		id,
		timestamp,
		cwd,
		sessionFile,
		plugin: {
			name: asString(plugin.name) ?? PLUGIN_NAME,
			version: asString(plugin.version) ?? "0",
		},
	};
	const parentSession = asString(raw.parentSession);
	if (parentSession) header.parentSession = parentSession;
	return header;
}

function parseRun(raw: Record<string, unknown>): RunRecord | undefined {
	const id = asString(raw.id);
	const timestamp = asString(raw.timestamp);
	const model = fields(raw.model);
	const usage = fields(raw.usage);
	const stepRange = fields(raw.stepRange) ?? fields(raw.turnRange);
	const outcome = raw.outcome;
	if (
		id === undefined ||
		timestamp === undefined ||
		!model ||
		!usage ||
		!stepRange
	)
		return undefined;
	if (
		outcome !== "accepted" &&
		outcome !== "rejected" &&
		outcome !== "failed" &&
		outcome !== "superseded"
	)
		return undefined;

	const provider = asString(model.provider);
	const modelId = asString(model.id);
	const from = asNumber(stepRange.from);
	const to = asNumber(stepRange.to);
	const input = asNumber(usage.input);
	const output = asNumber(usage.output);
	const cacheRead = asNumber(usage.cacheRead) ?? 0;
	const cacheWrite = asNumber(usage.cacheWrite) ?? 0;
	if (
		provider === undefined ||
		modelId === undefined ||
		from === undefined ||
		to === undefined
	)
		return undefined;
	if (input === undefined || output === undefined) return undefined;

	const run: RunRecord = {
		type: "run",
		id,
		timestamp,
		atHostEntryId: asString(raw.atHostEntryId) ?? null,
		stepRange: { from, to },
		model: { provider, id: modelId },
		usage: { input, output, cacheRead, cacheWrite },
		outcome,
	};
	if (raw.usageStatus === "reported" || raw.usageStatus === "unknown") run.usageStatus = raw.usageStatus;
	const planId = asString(raw.planId);
	if (planId !== undefined) run.planId = planId;
	const attemptIndex = asNumber(raw.attemptIndex);
	if (attemptIndex !== undefined) run.attemptIndex = attemptIndex;
	const blockId = asNumber(raw.blockId);
	if (blockId !== undefined) run.blockId = blockId;
	const windowEntryIds = asStringArray(raw.windowEntryIds);
	if (windowEntryIds !== undefined) run.windowEntryIds = windowEntryIds;
	const windowContentVersions = asStringArray(raw.windowContentVersions);
	if (windowContentVersions) run.windowContentVersions = windowContentVersions;
	const contextContentVersions = asStringArray(raw.contextContentVersions);
	if (contextContentVersions) run.contextContentVersions = contextContentVersions;
	const windowFingerprint = asString(raw.windowFingerprint);
	if (windowFingerprint !== undefined) run.windowFingerprint = windowFingerprint;
	const contextEntryIds = asStringArray(raw.contextEntryIds);
	if (contextEntryIds !== undefined) run.contextEntryIds = contextEntryIds;
	const contextFingerprint = asString(raw.contextFingerprint);
	if (contextFingerprint !== undefined) run.contextFingerprint = contextFingerprint;
	// What the compressor was given is part of the record, not just of the call:
	// the prompt text is not stored, so this is how a stored run shows its context.
	const contextSteps = fields(raw.contextStepRange);
	if (contextSteps) {
		const from = asNumber(contextSteps.from);
		const to = asNumber(contextSteps.to);
		if (from !== undefined && to !== undefined)
			run.contextStepRange = { from, to };
	}
	// Failure detail is part of the record: without it a failed run is only a
	// number in the ledger, and the reason never survives the notification.
	const error = asString(raw.error);
	if (error !== undefined) run.error = error;
	const reason = asString(raw.reason);
	if (reason !== undefined) run.reason = reason;
	return run;
}

// An earlier reader compares sourceFingerprint with the hash of the whole
// span. A split stage must never satisfy that comparison. Keep the exact
// content hash available to the engine and host after checking the layout.
export function stageProof(content: string, ids: readonly string[], retained: readonly string[]): string {
	const layout = createHash("sha256").update(JSON.stringify([content, ids, retained])).digest("hex");
	return `stage-v1:${content}:${layout}`;
}

// A prior reader must not apply a collaboration-aware stage as a user-only stage.
function collaborationProof(content: string, ids: readonly string[], users: readonly string[], custom: readonly string[]) {
	const layout = createHash("sha256").update(JSON.stringify([content, ids, users, custom])).digest("hex");
	return `stage-v2:${content}:${layout}`;
}

function lineageProof(content:string, ids:readonly string[], change:NonNullable<BlockRecord["change"]>) {
	const hash = createHash("sha256").update(JSON.stringify([content,ids,change.id,change.digest,
		change.replaces, change.preservedUserIds ?? [], change.preservedCustomIds ?? [], change.residualEntryIds])).digest("hex");
	return `stage-v3:${content}:${hash}`;
}

export function encodeRecord(record: StoreRecord): StoreRecord {
	if (record.type !== "block" || !record.change) return record;
	const {preservedUserIds: users, preservedCustomIds: custom} = record.change;
	if (record.change.replaces && record.sourceFingerprint)
		return {...record, sourceFingerprint:lineageProof(record.sourceFingerprint,record.originalBlockIds,record.change)};
	if (!users?.length && !custom?.length) return record;
	if (!record.sourceFingerprint) throw Error("Missing stage source fingerprint");
	return {
		...record,
		sourceFingerprint: custom?.length
			? collaborationProof(record.sourceFingerprint, record.originalBlockIds, users ?? [], custom)
			: stageProof(record.sourceFingerprint, record.originalBlockIds, users!),
	};
}

function parseBlock(raw: Record<string, unknown>): BlockRecord | undefined {
	const id = asString(raw.id);
	const timestamp = asString(raw.timestamp);
	const blockId = asNumber(raw.blockId);
	const text = asString(raw.text);
	const runId = asString(raw.runId);
	if (id === undefined || timestamp === undefined || blockId === undefined)
		return undefined;
	if (text === undefined || runId === undefined) return undefined;

	const originals = asStringArray(raw.originalBlockIds);
	if (!originals || originals.length === 0) return undefined;
	let fingerprint = asString(raw.sourceFingerprint);
	const custom = asStringArray(fields(raw.change)?.preservedCustomIds);
	const change = raw.change as BlockRecord["change"];
	if (change?.replaces || fingerprint?.startsWith("stage-v3:")) {
		const content = fingerprint?.split(":")[1];
		if (!content || !change?.replaces || !/^[a-f0-9]{64}$/.test(content) ||
			lineageProof(content,originals,change)!==fingerprint) return undefined;
		fingerprint = content;
	} else if (custom?.length || fingerprint?.startsWith("stage-v2:")) {
		const content = fingerprint?.split(":")[1];
		const users = asStringArray(fields(raw.change)?.preservedUserIds) ?? [];
		if (!content || !custom?.length || !/^[a-f0-9]{64}$/.test(content) ||
			collaborationProof(content, originals, users, custom) !== fingerprint) return undefined;
		fingerprint = content;
	} else if (fingerprint?.startsWith("stage-v1:")) {
		const content = fingerprint.split(":")[1];
		const retained = asStringArray(fields(raw.change)?.preservedUserIds);
		if (!retained?.length || !/^[a-f0-9]{64}$/.test(content) ||
			stageProof(content, originals, retained) !== fingerprint) return undefined;
		fingerprint = content;
	}

	return {
		type: "block",
		id,
		timestamp,
		atHostEntryId: asString(raw.atHostEntryId) ?? null,
		blockId,
		originalBlockIds: originals,
		text,
		runId,
		verified: raw.verified === true,
		...(raw.change !== undefined ? { change: structuredClone(raw.change) as BlockRecord["change"] } : {}),
		...(raw.artifacts !== undefined ? { artifacts: decodeArtifacts(raw.artifacts, [...originals, ...(asStringArray(raw.contextEntryIds) ?? [])]) } : {}),
		...(fingerprint !== undefined ? { sourceFingerprint: fingerprint } : {}),
		...(raw.sourceContentVersions !== undefined ? { sourceContentVersions: asStringArray(raw.sourceContentVersions) } : {}),
		...(raw.contextContentVersions !== undefined ? { contextContentVersions: asStringArray(raw.contextContentVersions) } : {}),
		...(raw.contextEntryIds !== undefined ? { contextEntryIds: asStringArray(raw.contextEntryIds) } : {}),
		...(raw.contextFingerprint !== undefined ? { contextFingerprint: asString(raw.contextFingerprint) } : {}),
	};
}

function parseReduce(raw: Record<string, unknown>): ReduceRecord | undefined {
	const op = raw.op;
	if (op !== "queue" && op !== "unqueue" && op !== "apply") return undefined;
	const id = asString(raw.id);
	const timestamp = asString(raw.timestamp);
	if (id === undefined || timestamp === undefined) return undefined;

	const parsed = Array.isArray(raw.targets) ? raw.targets.map(parseTarget) : [];
	const targets = parsed.filter(
		(target): target is ReduceTargetRecord => target !== undefined,
	);
	if (targets.length === 0 || targets.length !== parsed.length) return undefined;

	const record: ReduceRecord = {
		type: "reduce",
		id,
		timestamp,
		atHostEntryId: asString(raw.atHostEntryId) ?? null,
		op,
		targets,
	};
	if (raw.source === "user" || raw.source === "model")
		record.source = raw.source;
	if (typeof raw.reason === "string") record.reason = raw.reason;
	const trigger = asString(raw.trigger);
	if (trigger) record.trigger = trigger;
	const releasedTokens = asNumber(raw.releasedTokens);
	if (releasedTokens !== undefined) record.releasedTokens = releasedTokens;
	return record;
}

function parseCursor(raw: Record<string, unknown>): CursorRecord | undefined {
	const id = asString(raw.id);
	const timestamp = asString(raw.timestamp);
	const compressedThroughStep =
		asNumber(raw.compressedThroughStep) ?? asNumber(raw.compressedThroughTurn);
	if (
		id === undefined ||
		timestamp === undefined ||
		compressedThroughStep === undefined
	)
		return undefined;

	const tail = fields(raw.protectedTail);
	const cursor: CursorRecord = {
		type: "cursor",
		id,
		timestamp,
		atHostEntryId: asString(raw.atHostEntryId) ?? null,
		compressedThroughStep,
		protectedTail: {
			steps: asNumber(tail?.steps) ?? asNumber(tail?.turns) ?? 0,
			tokens: asNumber(tail?.tokens) ?? 0,
		},
	};
	const trigger = fields(raw.lastTrigger);
	if (trigger) {
		const cause = trigger.cause;
		if (
			cause === "occupancy" ||
			cause === "reduce-threshold" ||
			cause === "flush" || cause === "force"
		) {
			const applied = Array.isArray(trigger.appliedBlockIds)
				? trigger.appliedBlockIds.filter(
						(entry): entry is number => typeof entry === "number",
					)
				: [];
			cursor.lastTrigger = {
				cause,
				...(isPolicyReason(trigger.policyReason) ? {policyReason:trigger.policyReason} : {}),
				tokensBefore: asNumber(trigger.tokensBefore) ?? 0,
				appliedBlockIds: applied,
				...(Array.isArray(trigger.appliedPairIds) && trigger.appliedPairIds.every(id=>typeof id==="string"&&/^[a-f0-9]{64}$/.test(id)) ? {appliedPairIds:trigger.appliedPairIds} : {}),
			};
		}
	}
	return cursor;
}

/**
 * Narrow type guard for a parsed line: a syntactically valid but structurally
 * broken record must not reach the fold — a `{type:"reduce"}` line without
 * targets would otherwise throw on every request that reads the store.
 */
export function decodeRecord(value: unknown): StoreRecord | undefined {
	const raw = fields(value);
	if (!raw) return undefined;
	if (raw.type === "pair-edit") return decodePairRecord(raw);
	if (raw.type === "history-cut") {
		const str = (x: unknown): x is string => typeof x === "string" && !!x;
		const positive = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x)>0;
		if (!str(raw.id) || !str(raw.timestamp) || !str(raw.atHostEntryId) || !str(raw.requestId) ||
			!str(raw.workId) || !str(raw.proof) || !/^[a-f0-9]{64}$/.test(raw.proof) ||
			!Array.isArray(raw.sourceEntryIds) || !raw.sourceEntryIds.length || !raw.sourceEntryIds.every(str) ||
			typeof raw.authorized!=="boolean" || !positive(raw.inputBefore) || !positive(raw.limit) ||
			!positive(raw.inputAfter) || raw.inputBefore<=raw.limit || raw.inputAfter>raw.limit) return;
		return {type:"history-cut",id:raw.id,timestamp:raw.timestamp,atHostEntryId:raw.atHostEntryId,
			requestId:raw.requestId,workId:raw.workId,sourceEntryIds:raw.sourceEntryIds.slice(),proof:raw.proof,
			inputBefore:raw.inputBefore,inputAfter:raw.inputAfter,limit:raw.limit,authorized:raw.authorized};
	}
	if (raw.type === "prefix") {
		if (!validRecordFields(raw) || !Array.isArray(raw.additions) || !Array.isArray(raw.remove)) return;
		const additions: PrefixRecord["additions"] = [];
		for (const value of raw.additions) {
			const item = fields(value);
			if (!item || typeof item.entryId !== "string" || !item.entryId ||
				typeof item.version !== "string" || !/^[a-f0-9]{64}$/.test(item.version) ||
				typeof item.hint !== "string" || /[\r\n]/.test(item.hint)) return;
			additions.push({ entryId: item.entryId, version: item.version, hint: item.hint });
		}
		const addresses: [string,string][] = [];
		if (raw.addresses !== undefined) {
			if (!Array.isArray(raw.addresses)) return;
			const seen = new Set<string>();
			for (const pair of raw.addresses) {
				if (!Array.isArray(pair) || pair.length !== 2 ||
					!pair.every(value => typeof value === "string" && value.length > 0) ||
					pair[0] === pair[1] || seen.has(pair[0])) return;
				seen.add(pair[0]);
				addresses.push([pair[0],pair[1]]);
			}
		}
		return { type: "prefix", id: raw.id as string, timestamp: raw.timestamp as string,
			atHostEntryId: raw.atHostEntryId as string | null, additions, remove: [...raw.remove],
			...(addresses.length ? {addresses} : {}) };
	}
	if (!validRecordFields(raw)) return undefined;
	if (raw.type === "block" && raw.artifacts !== undefined) {
		try { decodeArtifacts(raw.artifacts, [...raw.originalBlockIds as string[], ...(raw.contextEntryIds as string[] | undefined ?? [])]); }
		catch { return undefined; }
	}
	switch (raw.type) {
		case "dynamite-header":
			return parseHeader(raw);
		case "run":
			return parseRun(raw);
		case "block":
			return parseBlock(raw);
		case "reduce":
			return parseReduce(raw);
		case "cursor":
			return parseCursor(raw);
		default:
			return undefined;
	}
}

function validRecordFields(raw: Record<string, unknown>): boolean {
	const string = (value: unknown) => typeof value === "string" && value.length > 0;
	const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
	const integer = (value: unknown) => number(value) && Number.isSafeInteger(value);
	const blockId = (value: unknown) => integer(value) && (value as number) > 0;
	const strings = (value: unknown) => Array.isArray(value) && value.every(string);
	const range = (value: unknown) => { const r = fields(value); return !!r && integer(r.from) && integer(r.to) && (r.to as number) >= (r.from as number); };
	const optional = (key: string, valid: (value: unknown) => boolean) => raw[key] === undefined || valid(raw[key]);
	if (!string(raw.id) || !string(raw.timestamp)) return false;
	if (raw.type === "dynamite-header") {
		const plugin = fields(raw.plugin);
		return raw.schemaVersion === STORE_SCHEMA_VERSION && typeof raw.cwd === "string" && string(raw.sessionFile) && !!plugin && string(plugin.name) && string(plugin.version) && optional("parentSession", string);
	}
	if (raw.atHostEntryId !== null && !string(raw.atHostEntryId)) return false;
	if (raw.type === "prefix") return strings(raw.remove) && Array.isArray(raw.additions);
	if (raw.type === "block" && raw.change !== undefined) {
		const change = fields(raw.change);
		if (!change || !string(change.id) || !string(change.digest) || !strings(change.residualEntryIds) || (change.replaces !== undefined && (!Array.isArray(change.replaces) || !change.replaces.every(id => Number.isSafeInteger(id) && id > 0 && id < Number(raw.blockId)))) || (change.preservedUserIds !== undefined && !strings(change.preservedUserIds)) || (change.preservedCustomIds !== undefined && !strings(change.preservedCustomIds)) || (change.reason !== undefined && typeof change.reason !== "string")) return false;
	}
	if (raw.type === "block") return blockId(raw.blockId) && strings(raw.originalBlockIds) && (raw.originalBlockIds as string[]).length > 0 && string(raw.runId) && typeof raw.text === "string" && typeof raw.verified === "boolean" &&
		["sourceFingerprint", "contextFingerprint"].every((key) => optional(key, string)) &&
		["contextEntryIds", "sourceContentVersions", "contextContentVersions"].every((key) => optional(key, strings)) &&
		(raw.sourceContentVersions === undefined || (raw.sourceContentVersions as string[]).length === (raw.originalBlockIds as string[]).length) &&
		(raw.contextContentVersions === undefined || (raw.contextContentVersions as string[]).length === ((raw.contextEntryIds as string[] | undefined)?.length ?? 0));
	if (raw.type === "run") {
		const usage = fields(raw.usage);
		return !!usage && number(usage.input) && number(usage.output) &&
			(usage.cacheRead === undefined || number(usage.cacheRead)) && (usage.cacheWrite === undefined || number(usage.cacheWrite)) &&
			range(raw.stepRange ?? raw.turnRange) && optional("contextStepRange", range) &&
			["planId", "error", "reason", "windowFingerprint", "contextFingerprint"].every((key) => optional(key, (value) => typeof value === "string")) &&
			["windowEntryIds", "contextEntryIds", "windowContentVersions", "contextContentVersions"].every((key) => optional(key, strings)) &&
			["attemptIndex", "blockId"].every((key) => optional(key, blockId)) &&
			(raw.usageStatus === undefined || raw.usageStatus === "reported" || raw.usageStatus === "unknown");
	}
	if (raw.type === "reduce") return Array.isArray(raw.targets) && raw.targets.length > 0 && raw.targets.every((value) => {
		const target = fields(value);
		return !!target && (target.kind === "message" ? string(target.entryId) : target.kind === "block" && blockId(target.blockId));
	}) && (raw.source === undefined || raw.source === "user" || raw.source === "model") && optional("reason", (value) => typeof value === "string") && optional("trigger", string) && optional("releasedTokens", number);
	if (raw.type === "cursor") {
		const tail = fields(raw.protectedTail), trigger = fields(raw.lastTrigger);
		return integer(raw.compressedThroughStep ?? raw.compressedThroughTurn) && !!tail && integer(tail.steps ?? tail.turns) && number(tail.tokens) &&
			(raw.lastTrigger === undefined || (!!trigger && (trigger.policyReason === undefined || isPolicyReason(trigger.policyReason)) && ["flush", "occupancy", "reduce-threshold", "force"].includes(trigger.cause as string) && number(trigger.tokensBefore) && Array.isArray(trigger.appliedBlockIds) && trigger.appliedBlockIds.every(blockId) && (trigger.appliedPairIds === undefined || (strings(trigger.appliedPairIds) && (trigger.appliedPairIds as string[]).every(id=>/^[a-f0-9]{64}$/.test(id))))));
	}
	return false;
}

export function decodeRecords(values: readonly unknown[]): StoreRecord[] {
	return values.map((value, index) => {
		const record = decodeRecord(value);
		if (!record) throw new Error(`unknown storage: invalid record at index ${index}`);
		return record;
	});
}

function isOnPath(
	record: StoreRecord,
	ancestors: ReadonlySet<string> | null,
): boolean {
	if (record.type === "dynamite-header") return false;
	// `null` means "no tree context" (reporting another session's store):
	// every record applies.
	if (ancestors === null) return true;
	const anchor = record.atHostEntryId;
	if (anchor === null || anchor === undefined) return true;
	return ancestors.has(anchor);
}

/** Two reduce targets are the same item (used while folding queue/unqueue). */
function sameTarget(a: ReduceTargetRecord, b: ReduceTargetRecord): boolean {
	if (a.kind === "message" && b.kind === "message")
		return a.entryId === b.entryId;
	if (a.kind === "block" && b.kind === "block") return a.blockId === b.blockId;
	return false;
}

/**
 * Folds the record log into the state that applies to the current leaf.
 *
 * `ancestors` is the ancestor-or-self set of the current host leaf; records
 * anchored off-path belong to an abandoned branch and are ignored. Pass `null`
 * when there is no tree context (another session's store) to accept every
 * record.
 */
export function foldRecords(
	records: StoreRecord[],
	ancestors: ReadonlySet<string> | null,
): StoreState {
	const state: StoreState = {
		prefix: new Map(),
		addresses: new Map(),
		pairRecords: [], appliedPairIds: new Set(),
		blocks: new Map(),
		runs: [],
		pending: [],
		applied: [],
		committedBlockIds: new Set(),
		retiredBlockIds: new Set(),
		offPath: 0,
	};

	for (const record of records) {
		if (record.type === "dynamite-header") {
			state.header = record;
			continue;
		}
		if (!isOnPath(record, ancestors)) {
			state.offPath += 1;
			continue;
		}
		if (record.type === "history-cut") {
			(state.cuts ??= []).push(record);
			continue;
		}
		if (record.type === "prefix") {
			for (const id of record.remove) state.prefix.delete(id);
			for (const row of record.additions) state.prefix.set(row.entryId, row);
			// Rewriting a feedback suffix does not move a prior reply onto another input.
			for (const [source, carrier] of record.addresses ?? [])
				if (!state.addresses.has(source)) state.addresses.set(source,carrier);
			continue;
		}
		if (record.type === "pair-edit") {
			state.pairRecords.push(record);
			continue;
		}
		if (record.type === "block") {
			state.blocks.set(record.blockId, record);
			continue;
		}
		if (record.type === "run") {
			state.runs.push(record);
			continue;
		}
		if (record.type === "reduce") {
			for (const target of record.targets) {
				if (record.op === "queue") {
					if (!state.pending.some((candidate) => sameTarget(candidate, target)))
						state.pending.push(target);
					continue;
				}
				state.pending = state.pending.filter(
					(candidate) => !sameTarget(candidate, target),
				);
				if (record.op === "apply") {
					if (!state.applied.some((candidate) => sameTarget(candidate, target)))
						state.applied.push(target);
				}
			}
			continue;
		}
		if (record.type === "cursor") {
			state.cursor = record;
			for (const key of record.lastTrigger?.appliedPairIds ?? []) state.appliedPairIds.add(key);
			commitBlockIds(state, record.lastTrigger?.appliedBlockIds ?? []);
		}
	}

	return state;
}

/** Same retirement rules for folding durable cursors and previewing a candidate. */
export function commitBlockIds(state: StoreState, blockIds: readonly number[]): void {
	for (const blockId of blockIds) {
		const block = state.blocks.get(blockId);
		if (block?.change) {
			// Older records lack the decision list. Reconstruct it only from
			// actual coverage, never from retained inputs in the evidence span.
			const coverage = (b: BlockRecord) => {
				const keep = new Set([...(b.change?.preservedUserIds ?? []), ...(b.change?.preservedCustomIds ?? [])]);
				return b.originalBlockIds.filter(id => !keep.has(id));
			};
			const ids = new Set(coverage(block));
			for (const priorId of block.change.replaces ?? [...state.committedBlockIds]) {
				const prior = state.blocks.get(priorId);
				if (!prior || priorId === blockId || !coverage(prior).some(id => ids.has(id))) continue;
				state.retiredBlockIds.add(priorId);
				state.committedBlockIds.delete(priorId);
			}
		}
		if (!state.retiredBlockIds.has(blockId)) state.committedBlockIds.add(blockId);
	}
}

/** Sum of usage over every run, including rejected/failed/superseded ones. */
export function totalUsage(runs: readonly RunRecord[]): UsageRecord {
	const total: UsageRecord = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
	for (const run of runs) {
		total.input += run.usage.input;
		total.output += run.usage.output;
		total.cacheRead += run.usage.cacheRead;
		total.cacheWrite += run.usage.cacheWrite;
	}
	return total;
}

export type ModelStretch = {
	from: number;
	to: number;
	model: string;
	runs: number;
	failures: number;
};

/**
 * Groups the compression runs into stretches of one model, in run order, so the
 * status view can show which model worked on which turns (including mid-session
 * model changes).
 *
 * Only an accepted run extends a stretch: a failed/rejected/superseded run may
 * carry a turn range that is not on the current leaf (a superseded run is
 * anchored globally), and stretching `to` over it would attribute turns to a
 * model that never touched them there. The run is still counted in `failures`.
 */
export function modelTimeline(runs: readonly RunRecord[]): ModelStretch[] {
	const stretches: ModelStretch[] = [];
	for (const run of runs) {
		const model = `${run.model.provider}/${run.model.id}`;
		const last = stretches.at(-1);
		if (last && last.model === model) {
			if (run.outcome === "accepted")
				last.to = Math.max(last.to, run.stepRange.to);
			last.runs += 1;
			if (run.outcome !== "accepted") last.failures += 1;
			continue;
		}
		stretches.push({
			from: run.stepRange.from,
			to: run.stepRange.to,
			model,
			runs: 1,
			failures: run.outcome === "accepted" ? 0 : 1,
		});
	}
	return stretches;
}
