import { createDynamite, createDynamiteTool, DynamiteRuntime, type DynamiteOptions, type DynamiteService, type HostBase, type HostView, type RuntimeFrame, type RuntimeLifecycle, type RuntimePorts, type CompressionScope, type CompressionJob, type ProjectionResult, type SummaryRange, type InferenceRequest, type AppendReceipt, type MessageLike, type RunRecord } from "@pakka/dynamite";
import type { BashExecutionRenderPatch, HostOptions, StrategyBinding } from "@pakka/agent";

export function install(binding: StrategyBinding, options: DynamiteOptions): DynamiteService {
	const service = createDynamite(binding, options);
	const tool: NonNullable<HostOptions["tools"]>[number] = createDynamiteTool(() => service);
	void tool;
	service.configure({ compressionModel: "summary", compressionMaxOutputTokens: 64, compressionFormat: "tool" });
	void service.artifacts();
	void service.reduce("#1");
	void service.flush();
	void service.status();
	void service.waitForCompression();
	return service;
}
export function construct(base: HostBase): DynamiteRuntime { return new DynamiteRuntime(base); }
export type PortSurface = [HostView, RuntimeFrame, RuntimeLifecycle, RuntimePorts, CompressionScope, CompressionJob, ProjectionResult, SummaryRange, InferenceRequest, AppendReceipt, MessageLike, RunRecord];
export const renderPatch: BashExecutionRenderPatch = {
	kind: "bashExecution", sourceEntryId: "source", messageIndex: 0,
	command: "DISPLAY", output: "", cancelled: false, truncated: false, fullOutputPath: null, exitCode: 0,
};
