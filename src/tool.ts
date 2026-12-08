/**
 * Model-side reduce tool. Pi registers it with a TypeBox schema; its execution
 * logic remains host-independent so it can be tested under plain Node.
 */

import type { HostView, DynamiteRuntime } from "./runtime.ts";
import { parseTags } from "./tags.ts";

export const CTX_REDUCE_TOOL_NAME = "ctx_reduce";

export type ReduceToolParams = { tags: string; reason?: string };

export type ToolTextResult = {
	content: { type: "text"; text: string }[];
	details: undefined;
};

export const CTX_REDUCE_PARAMETERS = {
	type: "object",
	properties: {
		tags: {
			type: "string",
			description:
				'Targets to queue for removal, e.g. "#12,15-17" for raw message blocks or "Compaction:2" for a finished compaction block. Ranges and multiple values separated by commas are allowed.',
		},
		reason: {
			type: "string",
			description: "Optional short reason recorded with the queued reduction.",
		},
	},
	required: ["tags"],
	additionalProperties: false,
} as const;

export const CTX_REDUCE_DESCRIPTION =
	"Queue numbered messages or Compaction:N blocks to leave future model requests. At a threshold or operator flush, eligible items leave the projection; protected items wait. Original entries remain available through ctx_search and ctx_expand when installed. Keep current instructions and still-needed evidence.";

export type ReduceToolDeps = {
	runtime: DynamiteRuntime;
	/** Resolves the host view for the running tool call. */
	view: (ctx: unknown) => HostView;
};

export function createReduceTool(deps: ReduceToolDeps) {
	return {
		name: CTX_REDUCE_TOOL_NAME,
		label: "Context reduce",
		description: CTX_REDUCE_DESCRIPTION,
		promptSnippet:
			"ctx_reduce — queue messages or compaction blocks for removal from the next request",
		parameters: CTX_REDUCE_PARAMETERS,
		execute: async (
			_toolCallId: string,
			params: ReduceToolParams,
			_signal?: unknown,
			_onUpdate?: unknown,
			ctx?: unknown,
		): Promise<ToolTextResult> => {
			const parsed = parseTags(params?.tags ?? "");
			if (parsed.targets.length === 0) {
				throw new Error(
					`No usable tags in "${params?.tags ?? ""}". Use #N for raw messages (ranges like 3-5) or Compaction:N for a compaction block.`,
				);
			}

			const result = await deps.runtime.reduce(parsed.targets, "model", deps.view(ctx), params.reason);
			const lines: string[] = [];
			if (result.accepted.length > 0) {
				lines.push(
					`queued ${result.accepted.length} item(s): ${result.accepted.map((entry) => entry.label).join(", ")}`,
				);
			} else {
				lines.push("nothing queued");
			}
			if (parsed.invalid.length > 0)
				lines.push(`unparsed: ${parsed.invalid.join(", ")}`);
			if (result.rejected.length > 0) {
				lines.push(
					`rejected: ${result.rejected.map((entry) => `${entry.label} (${entry.reason})`).join(", ")}`,
				);
			}
			lines.push(
				"Eligible items leave the request at an occupancy or queue trigger, or an operator flush. Protected items wait; original history is retained.",
			);
			return { content: [{ type: "text", text: lines.join("\n") }], details: undefined };
		},
	};
}
