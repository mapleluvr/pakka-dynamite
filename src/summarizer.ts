/**
 * Pi summarizer adapter (P1 = compressed text).
 *
 * Pi-specific imports stay in the extension entry. This module keeps the
 * request shaping, accounting, and result normalization independently testable.
 */

import type { MessageLike } from "./entries.ts";
import { estimateMessageTokens } from "./tokenizer.ts";
import type {
	SummaryRequest,
	SummaryResult,
	Summarizer,
} from "./compressor.ts";

/** Pi compaction file-operation shape, kept structural for lightweight tests. */
export type FileOperationsLike = {
	read: Set<string>;
	written: Set<string>;
	edited: Set<string>;
};

export type CompactResultLike = {
	summary: string;
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
	};
};

/**
 * Pi's `compact(preparation, model, apiKey, headers, instructions, signal,
 * thinkingLevel, streamFn, env)`. The request preparation remains structural
 * here so the core adapter tests do not load Pi runtime modules.
 */
export type CompactFn = (
	preparation: unknown,
	model: unknown,
	apiKey: string | undefined,
	headers: unknown,
	instructions: string,
	signal: AbortSignal | undefined,
	thinkingLevel: unknown,
	streamFn: unknown,
	env: unknown,
) => Promise<CompactResultLike>;

/**
 * Pi's resolved request auth. Preserve optional fields as returned: some
 * providers use an API key, some use headers, and local providers need neither.
 */
export type AuthLike =
	| {
			ok: true;
			apiKey?: string;
			headers?: unknown;
			baseUrl?: string;
			env?: unknown;
	  }
	| { ok: false; error: string };

export type SummarizerDeps = {
	/** Compression model; recorded in the run ledger. */
	model: CompressionModelLike;
	/** Thinking level passed to Pi compact(). */
	thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
	/** Live Pi session id, used for the provider's session routing headers. */
	sessionId?: string;
	compact: CompactFn;
	getAuth: () => Promise<AuthLike>;
	/** Pi DEFAULT_COMPACTION_SETTINGS (the adapter reads reserveTokens). */
	compactionSettings: unknown;
};

/** The compat flags this adapter reads, when the host model carries them. */
type AffinityCompat = {
	sendSessionAffinityHeaders?: boolean;
	sessionAffinityFormat?: "openai" | "openai-nosession" | "openrouter";
};

/** The parts of a Pi model this adapter reads. */
export type CompressionModelLike = {
	provider: string;
	id: string;
	/**
	 * Pi types `compat` as a per-API union in which only some members declare the
	 * affinity flags, so the adapter validates them at runtime instead of
	 * narrowing the host's model type.
	 */
	compat?: unknown;
};

function affinityCompat(value: unknown): AffinityCompat | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	const compat: AffinityCompat = {};
	if (typeof raw.sendSessionAffinityHeaders === "boolean") {
		compat.sendSessionAffinityHeaders = raw.sendSessionAffinityHeaders;
	}
	const format = raw.sessionAffinityFormat;
	if (
		format === "openai" ||
		format === "openai-nosession" ||
		format === "openrouter"
	) {
		compat.sessionAffinityFormat = format;
	}
	return compat;
}

/**
 * Provider routing headers for one summary call, mirroring Pi's own request
 * path (`createClient` in pi-ai's openai-completions API).
 *
 * Pi can derive these from the session itself, but `compact()` forces
 * `cacheRetention: "none"`, which drops the session id before the headers are
 * built — so a session-routing provider (OpenCode-style gateways) answers the
 * summary with 400 MissingSessionID. Carrying the same headers on the call is
 * the only way to route a one-off summary without re-enabling prompt cache.
 */
function sessionAffinityHeaders(
	model: CompressionModelLike,
	sessionId: string | undefined,
): Record<string, string> | undefined {
	const compat = affinityCompat(model.compat);
	if (!sessionId || !compat?.sendSessionAffinityHeaders) return undefined;
	if (compat.sessionAffinityFormat === "openrouter") {
		return { "x-session-id": sessionId };
	}
	const headers: Record<string, string> = {
		"x-client-request-id": sessionId,
		"x-session-affinity": sessionId,
	};
	// "openai-nosession" deliberately leaves session_id out.
	if (compat.sessionAffinityFormat !== "openai-nosession") {
		headers.session_id = sessionId;
	}
	return headers;
}

function asHeaderRecord(value: unknown): Record<string, string> | undefined {
	if (!value || typeof value !== "object") return undefined;
	return value as Record<string, string>;
}

function emptyFileOps(): FileOperationsLike {
	return {
		read: new Set<string>(),
		written: new Set<string>(),
		edited: new Set<string>(),
	};
}

/** Marks the section the summarizer is asked to checkpoint. */
export const COMPRESSION_TARGET_TAG = "compression-target";
/** Marks earlier steps handed over read-only for continuity. */
export const PREVIOUS_CONTEXT_TAG = "previous-context";

/**
 * Pi frames summarization with its own template, so the boundaries between the
 * read-only previous context and the target window have to be stated too: the
 * tags delimit the sections and this note says which one is the subject.
 */
export const PROMPT_LAYOUT_NOTE = [
	`The conversation above is split by tags. Summarize only the messages between <${COMPRESSION_TARGET_TAG}> and </${COMPRESSION_TARGET_TAG}>: those are the steps this checkpoint must cover.`,
	`The <${PREVIOUS_CONTEXT_TAG}> section holds earlier steps that already have their own checkpoint — read it for continuity, but do not summarize it, restate it, or merge it into the new checkpoint.`,
].join("\n");

function sectionTag(text: string): MessageLike {
	return { role: "user", content: [{ type: "text", text }] };
}

function stepAttribute(range: { from: number; to: number } | undefined): string {
	return range ? ` steps="${range.from}-${range.to}"` : "";
}

/**
 * Splits one summarization prompt into its two sections: the previous context
 * (when there is any) and the compression target. The window's own messages are
 * forwarded verbatim so roles and protocol fields reach the provider unchanged.
 *
 * `request.messages` is the fixed target selected by the runtime. Retries must
 * never reshape it; only the runtime can decide window boundaries.
 */
export function summarizationMessages(request: SummaryRequest): MessageLike[] {
	const messages: MessageLike[] = [];
	if (request.context && request.context.messages.length > 0) {
		const steps = stepAttribute(request.context.stepRange);
		messages.push(
			sectionTag(`<${PREVIOUS_CONTEXT_TAG}${steps} role="context-only">`),
		);
		messages.push(...request.context.messages);
		messages.push(sectionTag(`</${PREVIOUS_CONTEXT_TAG}>`));
	}
	messages.push(
		sectionTag(`<${COMPRESSION_TARGET_TAG}${stepAttribute(request.stepRange)}>`),
	);
	messages.push(...request.messages);
	messages.push(sectionTag(`</${COMPRESSION_TARGET_TAG}>`));
	return messages;
}

export function makeSummarizer(deps: SummarizerDeps): Summarizer {
	return async (request: SummaryRequest): Promise<SummaryResult> => {
		const auth = await deps.getAuth();
		if (!auth.ok) throw new Error(auth.error);

		const fileOps = (request.fileOps ?? emptyFileOps()) as FileOperationsLike;
		const model = auth.baseUrl
			? { ...deps.model, baseUrl: auth.baseUrl }
			: deps.model;
		const affinity = sessionAffinityHeaders(deps.model, deps.sessionId);
		const headers = affinity
			? { ...affinity, ...(asHeaderRecord(auth.headers) ?? {}) }
			: auth.headers;
		const instructions = request.instructions
			? `${request.instructions}\n\n${PROMPT_LAYOUT_NOTE}`
			: PROMPT_LAYOUT_NOTE;
		const messages = summarizationMessages(request);
		let tokensBefore = 0;
		for (const message of messages)
			tokensBefore += estimateMessageTokens(message);

		const result = await deps.compact(
			{
				firstKeptEntryId: request.anchorEntryId,
				messagesToSummarize: messages,
				turnPrefixMessages: [],
				isSplitTurn: false,
				tokensBefore,
				previousSummary: request.previousSummary,
				fileOps,
				settings: deps.compactionSettings,
				...maxTokensSetting(request.maxTokens),
			},
			model,
			auth.apiKey,
			headers,
			instructions,
			request.signal,
			deps.thinkingLevel,
			undefined,
			auth.env,
		);

		return {
			text: result.summary,
			usage: {
				input: result.usage?.input ?? 0,
				output: result.usage?.output ?? 0,
				cacheRead: result.usage?.cacheRead ?? 0,
				cacheWrite: result.usage?.cacheWrite ?? 0,
			},
			model: { provider: deps.model.provider, id: deps.model.id },
		};
	};
}

function maxTokensSetting(
	maxTokens: number | undefined,
): { maxTokens: number } | undefined {
	return maxTokens ? { maxTokens } : undefined;
}

