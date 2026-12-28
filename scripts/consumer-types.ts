import {
	createDynamiteSettings,
	type DynamiteSettingsRequest,
	createDynamite,
	createDynamiteTool,
	createDynamiteTools,
	createContextIndex,
	compileContext,
	type ContextCompiler,
	DynamiteRuntime,
	type DynamiteOptions,
	type DynamiteService,
	type HostBase,
	type HostView,
	type RuntimeFrame,
	type RuntimeLifecycle,
	type RuntimePorts,
	type CompressionScope,
	type CompressionJob,
	type ProjectionResult,
	type SummaryRange,
	type InferenceRequest,
	type AppendReceipt,
	type MessageLike,
	type RunRecord,
} from "@pakka/dynamite";
import { planCapacity, historyRows, projectToolHistory, planPhase, projectionPrefix, selectCompressionWindows, snapshotMembership } from "@pakka/dynamite/core";
import { planReduction } from "@pakka/dynamite/step-feedback";
import { materialMeter } from "@pakka/dynamite/application-policy";
import { createContextReader } from "@pakka/dynamite/context-retrieval";
import { pairProjection } from "@pakka/dynamite/tool-pairs";
void [planCapacity, historyRows, projectToolHistory, planPhase, projectionPrefix, selectCompressionWindows, snapshotMembership, planReduction, materialMeter, createContextReader, pairProjection];
import {
	createCompresserSession,
	type CompresserSession,
	type CompresserSessionOptions,
	type CompresserSnapshot,
	type SourceJob,
	type BashExecutionRenderPatch,
	type HostOptions,
	type StrategyBinding,
} from "@pakka/agent";

export async function saveSettings(
  store: ReturnType<typeof createDynamiteSettings>,
  target: {sessionId: string; conversationId: string},
  input: DynamiteSettingsRequest,
  check: () => void,
) {
  const client = store.bind(target, "owner", check);
  const saved = await client.save(input);
  return {saved, original: await client.receipt(input.requestId), current: await client.read()};
}

export function install(binding: StrategyBinding, options: DynamiteOptions): DynamiteService {
	const service = createDynamite(binding, options);
	const tool: NonNullable<HostOptions["tools"]>[number] = createDynamiteTool(() => service);
	void tool;
	service.configure({
		compressionModel: "summary",
		compressionMaxOutputTokens: 64,
		compressionFormat: "tool",
	});
	void service.artifacts();
	void service.reduce("#1");
	void service.flush();
	void service.status();
	void service.waitForCompression();
	void service.recover();
	return service;
}
export async function contextWorkbench(service: DynamiteService, compiler: ContextCompiler) {
  const tools = createDynamiteTools(() => service);
  const page = service.search({ query: "identifier", mode: "exact" });
  if (page.hits[0]) service.expand({ id:page.hits[0].id,version:page.hits[0].version });
  const target = await service.prepareCompilation({ id: "external", tags: "#1-2" });
  await compileContext(target, compiler, "Preserve exact identifiers");
  return { tools, receipt: await service.changes(), factory: createContextIndex };
}
export function construct(base: HostBase): DynamiteRuntime {
	return new DynamiteRuntime(base);
}
export async function nativeBootstrap(options: CompresserSessionOptions): Promise<CompresserSession> {
	return createCompresserSession(options);
}
export async function nativeSnapshot(session: CompresserSession): Promise<CompresserSnapshot> {
	return session.snapshot();
}
export function nativeConversationPolicy(
	row: CompresserSnapshot["conversations"][number],
): [number, number, boolean, CompresserSnapshot["lastError"]] {
	return [row.toolErrors, row.unresolvedErrors, row.sealed, row.lastError];
}
export function nativeInstall(binding: StrategyBinding): DynamiteService {
	return createDynamite(binding, {
		compressionSession: { maxCalls: 8 },
		config: {
			compressionFormat: "tool",
			compressionFallbackModels: [],
			compressionFallbackToSessionModel: false,
		},
	});
}
export type NativePort = [
	Parameters<SourceJob["converse"]>,
	ReturnType<SourceJob["converse"]>,
	NonNullable<HostOptions["inference"]>["compresserSession"],
];
export type DurableWorkPort = [
	SourceJob["prepare"],
	StrategyBinding["pendingWork"],
	StrategyBinding["restoreJob"],
	StrategyBinding["readWorkFrame"],
	ReturnType<StrategyBinding["artifacts"]["append"]>,
	ReturnType<StrategyBinding["artifacts"]["receipt"]>,
];
export type PortSurface = [
	HostView,
	RuntimeFrame,
	RuntimeLifecycle,
	RuntimePorts,
	CompressionScope,
	CompressionJob,
	ProjectionResult,
	SummaryRange,
	InferenceRequest,
	AppendReceipt,
	MessageLike,
	RunRecord,
];
export const renderPatch: BashExecutionRenderPatch = {
	kind: "bashExecution",
	sourceEntryId: "source",
	messageIndex: 0,
	command: "DISPLAY",
	output: "",
	cancelled: false,
	truncated: false,
	fullOutputPath: null,
	exitCode: 0,
};
