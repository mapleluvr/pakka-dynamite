/** Host-free section framing and inference-option plumbing. */
import { COMPACTION_INSTRUCTIONS, compactionOutputTool } from "./artifacts.ts";
import type { MessageLike } from "./entries.ts";
import type { SummaryRequest, Summarizer } from "./compressor.ts";
import type { CompressionThinkingLevel } from "./config.ts";
import type { CompressionJob, ModelIdentity } from "./ports.ts";

export const COMPRESSION_TARGET_TAG = "compression-target";
export const PREVIOUS_CONTEXT_TAG = "previous-context";
export const PROMPT_LAYOUT_NOTE = [
	`Summarize only the messages between <${COMPRESSION_TARGET_TAG}> and </${COMPRESSION_TARGET_TAG}>: those are the steps this checkpoint must cover.`,
	`The <${PREVIOUS_CONTEXT_TAG}> section holds earlier steps that already have their own checkpoint. Read it for continuity, but do not summarize it, restate it, or merge it into the new checkpoint.`,
].join("\n");

function sectionTag(text: string): MessageLike {
	return { role: "user", content: [{ type: "text", text }] };
}
function stepAttribute(range: { from: number; to: number } | undefined): string {
	return range ? ` steps="${range.from}-${range.to}"` : "";
}
export function summarizationMessages(request: SummaryRequest): MessageLike[] {
	const messages: MessageLike[] = [];
	if (request.context && request.context.messages.length > 0) {
		messages.push(sectionTag(`<${PREVIOUS_CONTEXT_TAG}${stepAttribute(request.context.stepRange)} role="context-only">`));
		messages.push(...sourceMessages(request.context.messages, request.context.sourceEntries, request.format));
		messages.push(sectionTag(`</${PREVIOUS_CONTEXT_TAG}>`));
	}
	messages.push(sectionTag(`<${COMPRESSION_TARGET_TAG}${stepAttribute(request.stepRange)}>`));
	messages.push(...sourceMessages(request.messages, request.sourceEntries, request.format));
	messages.push(sectionTag(`</${COMPRESSION_TARGET_TAG}>`));
	return messages;
}
function sourceMessages(messages: MessageLike[], entries: SummaryRequest["sourceEntries"], format: SummaryRequest["format"]): MessageLike[] {
	if (format !== "tool") return messages;
	if (!entries) throw new Error("Tool compression requires source entry framing");
	// JSON envelopes keep embedded source text from changing the framing.
	return entries.map(entry => sectionTag(JSON.stringify({ sourceEntryId: entry.entryId, messages: entry.messages })));
}
export type SummarizerDeps = {
	model: ModelIdentity;
	thinkingLevel?: CompressionThinkingLevel;
	infer: CompressionJob["infer"];
};
export function makeSummarizer(deps: SummarizerDeps): Summarizer {
	return async (request) => deps.infer({
		model: { ...deps.model },
		messages: structuredClone(summarizationMessages(request)),
		instructions: [request.instructions, PROMPT_LAYOUT_NOTE, ...(request.format === "tool" ? [COMPACTION_INSTRUCTIONS] : [])].filter(Boolean).join("\n\n"),
		...(request.format === "tool" ? { outputTool: compactionOutputTool() } : {}),
		planId: request.planId,
		attemptIndex: request.attemptIndex,
		options: { maxTokens: request.maxTokens || undefined, thinkingLevel: deps.thinkingLevel, signal: request.signal },
	});
}
