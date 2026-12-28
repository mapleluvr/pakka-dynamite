import type { DynamiteConfig, CompressionThinkingLevel } from "./config.ts";
import type { CompressionOutcome, SummaryResult } from "./compressor.ts";
import type { EntryLike, MessageLike } from "./entries.ts";
import type { ContextUsageLike } from "./queue.ts";
import type { SessionIdentityInput, StoreRecord } from "./store.ts";

/** Data identity, not authority; host jobs still enforce lifecycle and grants. */
export type RuntimeLifecycle = {
	generation: string | number;
	navigation: string;
	owner: string;
};

/** Sanitized atomic data. basis is opaque, issued and revalidated by the host. */
export type RuntimeFrame = {
	basis: unknown;
	lifecycle: RuntimeLifecycle;
	session: SessionIdentityInput;
	leafId: string | null;
	/** Durable Session + Conversation, independent of the current strategy lease. */
	sourceScope?: string;
	fileEntries: readonly EntryLike[];
	/** Raw content only establishes numbering; effective content drives compression. */
	rawMessages: readonly { entryId: string; messages: readonly MessageLike[] }[];
	contextEntries: readonly {
		entry: EntryLike;
		messages: readonly MessageLike[];
		contentVersion: string;
	}[];
	protectedBoundaryIds?: readonly string[];
	usage?: ContextUsageLike;
	/** Bound to this route and lifecycle. Usage can describe just the preceding prompt. */
	planning?: {
		route: string;
		promptOnly: boolean;
		trustUsage?: import("./step-feedback.ts").FeedbackOptions["trustUsage"];
		countText?: import("./step-feedback.ts").FeedbackOptions["countText"];
	};
	/** Host estimate of the prepared source request, including its unbilled tail. */
	requestTokens?: number;
	artifacts: { key: string; version: string; records: readonly unknown[] };
};
export type HostView = {
	readFrame: () => RuntimeFrame | Promise<RuntimeFrame>;
	notify?: (message: string, level?: "info" | "warning" | "error") => void;
};
export type ModelIdentity = { provider: string; id: string };
/** One exact window and previous context for an entire retry/fallback chain. */
export type CompressionScope = {
	planId: string;
	/** Fixed Agent-requested operation, carried through native work recovery. */
	change?: import("./store.ts").BlockRecord["change"];
	instructions?: string;
	/** Stable request construction input; adoption allocates the actual free block id. */
	inputBlockId?: number;
	basis: unknown;
	sessionId: string;
	targetEntryIds: readonly string[];
	contextEntryIds: readonly string[];
	targetFingerprint: string;
	targetContentVersions: readonly string[];
	contextContentVersions: readonly string[];
	contextFingerprint?: string;
	anchorEntryId: string;
	stepRange: { from: number; to: number };
	contextStepRange?: { from: number; to: number };
	targetMessages: readonly MessageLike[];
	contextMessages: readonly MessageLike[];
	models: readonly ModelIdentity[];
	maxAttempts: number;
};
/** maxTokens belongs to supported inference options, NOT Pi compact preparation. */
export type InferenceRequest = {
	model: ModelIdentity;
	messages: MessageLike[];
	instructions: string;
	planId?: string;
	attemptIndex?: number;
	outputTool?: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
	};
	options: {
		maxTokens?: number;
		thinkingLevel?: CompressionThinkingLevel;
		signal?: AbortSignal;
	};
};
/** All authorization/budgets/auth/provider routing stay in this host-owned job. */
export type CompressionJob = {
	/** A native conversational port owns repairs; the engine must not recreate primitive retries/fallbacks. */
	handlesCorrections?: boolean;
	/** Governed hosts require an exact returned attempt before any outcome adoption. */
	requiresAttemptReceipt?: boolean;
	signal: AbortSignal;
	check: () => void | Promise<void>;
	infer: (request: InferenceRequest) => Promise<SummaryResult>;
};
export type WorkCheckpoint = {
	stage: "ready" | "finished";
	state: { schema: "dynamite.retry-checkpoint.v1"; nextAttemptIndex: number };
};
export type AppendReceipt =
	| { status: "committed"; version: string }
	| { status: "failed" | "unknown" | "conflict"; error: string };
export type RuntimePorts = {
	/** Atomically revalidate basis/job, check version, physically persist records. */
	append: (input: {
		basis: unknown;
		expectedVersion: string;
		artifactKey: string;
		records: readonly StoreRecord[];
		job?: CompressionJob;
		attemptIds?: readonly string[];
		checkpoint?: WorkCheckpoint;
		/** Only a known non-commit can be rebased against a newly validated snapshot. */
		retryConflict?: boolean;
	}) => AppendReceipt | Promise<AppendReceipt>;
	createJob: (scope: CompressionScope) => CompressionJob | Promise<CompressionJob>;
	/** Optional non-active audit/quarantine. Cannot activate returned data. */
	audit?: (outcome: CompressionOutcome, scope: CompressionScope, reason: string) => void | Promise<void>;
};
export type HostBase = {
	config: Partial<DynamiteConfig> | (() => Partial<DynamiteConfig>);
	ports: RuntimePorts;
	now?: () => string;
};
export type EntryPatch = { entryId: string; messages: MessageLike[]; receipt?: import("./projection.ts").ReceiptSlot };
export type SummaryRange = {
	sourceEntryIds: string[];
	text?: string;
	/** Exact persisted content evidence plus live host authority for application. */
	scope: CompressionScope;
	job: CompressionJob;
};
export type ProjectionResult = {
	status: "ready" | "disabled";
	basis: unknown;
	artifactVersion: string;
	entryPatches: EntryPatch[];
	/** Standalone spent replies require a host range, not a role-changing content patch. */
	omissions?: import("./step-feedback.ts").SpentCallRange[];
	/** New source/carrier associations in this display plan. */
	addressBindings?: [string,string][];
	/** Optional annotation allowance below the configured Force line. */
	maxHintChars?: number;
	pressure?: import("./application-policy.ts").PressureReview;
	targetReview?: import("./application-policy.ts").TargetReview;
	residentTokens?: number;
	/** A missing text deletes a reduced range without resurrecting its sources. */
	summaryRanges: SummaryRange[];
	historyRanges?: import("./history-cut.ts").CutProjection["runs"];
	/** Atomic spent interactions override their ordinary native fallback patches. */
	spentCalls?: import("./step-feedback.ts").SpentCallRange[];
};
