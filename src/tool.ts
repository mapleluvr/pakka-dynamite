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
			description: "Short reason, shown in the session info.",
		},
	},
	required: ["tags"],
	additionalProperties: false,
} as const;

export const CTX_REDUCE_DESCRIPTION =
	"Queue context messages or finished compaction blocks for removal. Queued items are removed from the next request at the next trigger (a /ctx-flush or the threshold trigger), not immediately. Use it for material you no longer need: finished tool output, superseded plans, or a stale compaction block.";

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
				"Removal happens at the next trigger (occupancy, queue threshold, or /ctx-flush), not in this turn.",
			);
			return { content: [{ type: "text", text: lines.join("\n") }], details: undefined };
		},
	};
}
