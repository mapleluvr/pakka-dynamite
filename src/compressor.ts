/**
 * Compressor: turns one window of raw text into a finished compaction block.
 *
 * "Async" means the model call happens outside the request path: the runtime
 * starts a run, the hook returns, and the finished block is stored so a later
 * trigger can commit it (docs/ctx-runtime-model.md §2/§3).
 *
 * The model call is injected (`Summarizer`) so this module stays host-free: the
 * extension entry builds the real one on the host's summarization pipeline.
 *
 * Verification here is deliberately **structural** (non-empty, plausible size).
 * The independent P1 check from the tradeoff doc — old-summary bias, B* loss
 * weighted by G, E support — is a later slice; `verifySummary` is the seam it
 * will replace.
 */

import { createHash } from "node:crypto";
import { COMPACTION_TOOL_NAME, decodeArtifacts, parseCompactionSubmission, type CompactionArtifacts, type OutputToolCall } from "./artifacts.ts";
import type { MessageLike } from "./entries.ts";
import {
	type BlockRecord,
	newRecordId,
	type RunRecord,
	type UsageRecord,
} from "./store.ts";
import { type CompressionWindow, windowMessages } from "./window.ts";

export type SummaryRequest = {
	format?: "text" | "tool";
	sourceEntries?: { entryId: string; messages: MessageLike[] }[];
	planId?: string;
	attemptIndex?: number;
	/** Raw text to compress. */
	messages: MessageLike[];
	/** Assistant steps the window covers; marks the section to checkpoint. */
	stepRange?: { from: number; to: number };
	/**
	 * Earlier steps sent read-only for continuity. They are already covered by a
	 * stored block, so the summarizer must not fold them into the new checkpoint.
	 */
	context?: SummaryContext;
	/** Entry right after the window; the host summarizer needs it as a keep-anchor. */
	anchorEntryId: string;
	/** Extra guidance; the host pipeline appends it as "Additional focus". */
	instructions: string;
	/**
	 * Previous summary of the same region, when there is one. Unused today
	 * (B_previous_recent is a later slice) but part of the adapter contract so the
	 * summarizer does not have to change when that lands.
	 */
	previousSummary?: string;
	/** File operations observed in the window, appended by the host pipeline. */
	fileOps?: unknown;
	/**
	 * Provider output cap for this call, when the user configured one. Absent means
	 * the host model's own `maxTokens` applies.
	 */
	maxTokens?: number;
	signal?: AbortSignal;
};

/** Earlier steps handed to the summarizer as context, not as subject matter. */
export type SummaryContext = {
	messages: MessageLike[];
	/** Assistant step numbers those messages belong to. */
	stepRange: { from: number; to: number };
	/** Entry ids make a pending context plan restorable after a runtime restart. */
	entryIds?: string[];
	sourceEntries?: { entryId: string; messages: MessageLike[] }[];
};

export type SummaryResult = {
	text?: string;
	toolCall?: OutputToolCall;
	usage?: UsageRecord;
	attemptId?: string;
	model: { provider: string; id: string };
};

export function contentFingerprint(messages: readonly MessageLike[]): string {
	return createHash("sha256").update(JSON.stringify(messages)).digest("hex");
}

export type Summarizer = (request: SummaryRequest) => Promise<SummaryResult>;

export type CompressionOutcome =
	| { status: "ok"; run: RunRecord; block: BlockRecord; attemptId?: string }
	| { status: "rejected"; run: RunRecord; reason: string; attemptId?: string }
	| { status: "failed"; run: RunRecord; error: string; attemptId?: string };

/** Shortest summary we accept; below this the model clearly refused or stalled. */
export const MIN_SUMMARY_CHARS = 80;

export type VerificationResult = { ok: true } | { ok: false; reason: string };

/**
 * Structural check only: is there a usable body of text? Replace with the
 * independent P1 check when that slice lands.
 */
export function verifySummary(text: string): VerificationResult {
	const trimmed = text.trim();
	if (trimmed.length === 0) return { ok: false, reason: "empty summary" };
	if (trimmed.length < MIN_SUMMARY_CHARS) {
		return {
			ok: false,
			reason: `summary shorter than ${MIN_SUMMARY_CHARS} characters`,
		};
	}
	return { ok: true };
}

export type CompressInput = {
	format?: "text" | "tool";
	targetContentVersions?: readonly string[];
	contextContentVersions?: readonly string[];
	planId?: string;
	attemptIndex?: number;
	window: CompressionWindow;
	summarizer: Summarizer;
	instructions: string;
	/** Next free block id (the runtime owns the counter). */
	blockId: number;
	/** Turns the window covers, for the ledger. */
	stepRange: { from: number; to: number };
	/** Host leaf the run belongs to; the block is anchored here. */
	atHostEntryId: string | null;
	/** Configured compression model, recorded on failures too. */
	model: { provider: string; id: string };
	/** Earlier steps sent read-only before the target, when there are any. */
	context?: SummaryContext;
	/** Optional context handed to the summarizer (previous summary, file ops). */
	previousSummary?: string;
	fileOps?: unknown;
	/**
	 * Provider output cap for this call. 0 or undefined leaves it to the host
	 * model / provider, which is the default because a wrong local cap truncates
	 * summaries instead of failing them.
	 */
	maxTokens?: number;
	now: () => string;
	signal?: AbortSignal;
};

const emptyUsage = (): UsageRecord => ({
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
});

export async function compressWindow(
	input: CompressInput,
): Promise<CompressionOutcome> {
	const runId = newRecordId();
	const timestamp = input.now();
	const messages = windowMessages(input.window);
	const contextMessages = input.context?.messages ?? [];
	const base = {
		type: "run" as const,
		id: runId,
		timestamp,
		atHostEntryId: input.atHostEntryId,
		planId: input.planId,
		attemptIndex: input.attemptIndex,
		stepRange: input.stepRange,
		windowEntryIds: input.window.entryIds,
		windowFingerprint: contentFingerprint(messages),
		windowContentVersions: input.targetContentVersions ? [...input.targetContentVersions] : undefined,
		contextContentVersions: input.contextContentVersions ? [...input.contextContentVersions] : undefined,
		contextStepRange: input.context?.stepRange,
		contextEntryIds: input.context?.entryIds,
		contextFingerprint:
			contextMessages.length > 0 ? contentFingerprint(contextMessages) : undefined,
		model: input.model,
	};

	let result: SummaryResult;
	try {
		result = await input.summarizer({
			format: input.format,
			sourceEntries: input.window.entries.map(entry => ({ entryId: entry.entryId, messages: entry.messages })),
			planId: input.planId,
			attemptIndex: input.attemptIndex,
			messages,
			stepRange: input.stepRange,
			context: input.context,
			maxTokens: input.maxTokens,
			anchorEntryId: input.window.anchorEntryId,
			instructions: input.instructions,
			previousSummary: input.previousSummary,
			fileOps: input.fileOps,
			signal: input.signal,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// The failure text is stored on the run: the notification is transient, and a
		// summary that fails every window is otherwise undiagnosable after the fact.
		const usage = reportedUsage(error);
		const attemptId = error && typeof error === "object" && "attemptId" in error && typeof error.attemptId === "string" ? error.attemptId : undefined;
		return {
			status: "failed",
			attemptId,
			error: message,
			run: { ...base, usage: usage ?? emptyUsage(), usageStatus: usage ? "reported" : "unknown", outcome: "failed", error: message },
		};
	}

	const usage = result.usage ?? emptyUsage();
	const usageStatus = result.usage ? "reported" as const : "unknown" as const;
	const model =
		result.model?.provider && result.model?.id ? result.model : input.model;

	let body = result.text ?? "", artifacts: CompactionArtifacts | undefined;
	let submissionError: string | undefined;
	if (input.format === "tool") {
		try {
			const call = result.toolCall;
			if (!call || call.name !== COMPACTION_TOOL_NAME || typeof call.id !== "string" || !call.id.trim() || call.id.length > 256)
				throw new Error("Expected submit_compaction output tool call");
			const { summary, ...sidecars } = parseCompactionSubmission(call.arguments, [...input.window.entryIds, ...(input.context?.entryIds ?? [])]);
			body = summary;
			artifacts = decodeArtifacts({ schemaVersion: 1, toolCallId: call.id, ...sidecars }, [...input.window.entryIds, ...(input.context?.entryIds ?? [])]);
		} catch (error) { submissionError = error instanceof Error ? error.message : String(error); }
	}
	const verification: VerificationResult = submissionError ? { ok: false, reason: submissionError } : verifySummary(body);
	if (!verification.ok) {
		return {
			status: "rejected",
			attemptId: result.attemptId,
			reason: verification.reason,
			run: {
				...base,
				model,
				usage,
				usageStatus,
				outcome: "rejected",
				reason: verification.reason,
			},
		};
	}

	return {
		status: "ok",
		attemptId: result.attemptId,
		run: { ...base, model, usage, usageStatus, outcome: "accepted", blockId: input.blockId },
		block: {
			type: "block",
			id: newRecordId(),
			timestamp,
			atHostEntryId: input.atHostEntryId,
			blockId: input.blockId,
			originalBlockIds: input.window.entryIds,
			text: body,
			...(artifacts ? { artifacts } : {}),
			runId,
			verified: true,
			sourceFingerprint: contentFingerprint(messages),
			sourceContentVersions: input.targetContentVersions ? [...input.targetContentVersions] : undefined,
			contextContentVersions: input.contextContentVersions ? [...input.contextContentVersions] : undefined,
			contextEntryIds: input.context?.entryIds,
			contextFingerprint: contextMessages.length ? contentFingerprint(contextMessages) : undefined,
		},
	};
}

function reportedUsage(error: unknown): UsageRecord | undefined {
	if (!error || typeof error !== "object" || !("usage" in error)) return undefined;
	const value = error.usage;
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	if (![raw.input, raw.output, raw.cacheRead, raw.cacheWrite].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return undefined;
	return { input: raw.input as number, output: raw.output as number, cacheRead: raw.cacheRead as number, cacheWrite: raw.cacheWrite as number };
}
