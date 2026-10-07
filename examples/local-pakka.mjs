import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHost } from "@pakka/agent";
import { createDynamite, createDynamiteTool, DEFAULT_STRATEGY_ID } from "@pakka/dynamite";

const root = await mkdtemp(join(tmpdir(), "pakka-dynamite-example-"));
const server = createServer((request, response) => {
	void (async () => {
		let body = ""; for await (const chunk of request) body += chunk;
		const payload = JSON.parse(body);
		console.log("local HTTP", payload.model, payload.max_tokens ?? "default");
		response.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = { id: "local", object: "chat.completion.chunk", created: 1, model: payload.model, choices: [{ index: 0, delta: { role: "assistant", content: "LOCAL-CHECKPOINT" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } };
		response.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
	})().catch(error => response.destroy(error));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
let service;
let host;
try {
	host = await createHost({ cwd: root, dataDir: join(root, "profile"), endpoint, model: "main-local", apiKey: "local-only", systemPrompt: "LOCAL-SYSTEM", tools: [createDynamiteTool(() => service)], inference: { models: [{ key: "summary", model: "summary-local", endpoint, apiKey: "local-summary-only", contextWindow: 8192, maxTokens: 128 }], policies: [{ strategyId: DEFAULT_STRATEGY_ID, modelKeys: ["summary"], maxCalls: 4, maxJobCalls: 2, maxOutputTokens: 64, timeoutMs: 5000 }] } });
	const owner = host.connect("dynamite", ["real_context.write", "context_artifacts.write", "model.infer"]);
	owner.activateStrategy({ id: DEFAULT_STRATEGY_ID, hooks: ["real_context.write", "context_artifacts.write"] });
	service = createDynamite(owner.bindStrategy(DEFAULT_STRATEGY_ID), { config: { compressionModel: "summary", compressionMaxOutputTokens: 64 } });
	const user = host.connect("example-user", ["input.submit"]);
	await user.submit({ key: "source", text: "A local source with exact identifiers." }); await host.waitForIdle();
	await service.reduce("#1"); await service.flush();
	await user.submit({ key: "next", text: "Continue from the request-local reduction." }); await host.waitForIdle();
	console.log(await service.info());
} finally {
	service?.dispose(); await host?.dispose(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
}
