import { createServer } from "node:http";
import { listenHttp } from "./listen-http.mjs";
import { mkdtemp, mkdir, writeFile, cp, appendFile } from "node:fs/promises";
import { readConversationText } from "./native-storage.mjs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { createHost } from "@pakka/agent";

export const SUMMARY =
	"## Goal\nPreserve source decisions, exact identifiers, completed work and pending next actions.\n\n## Progress\nThe fixed local source was checked without changing the original history.";
export function deferred() {
	let resolve;
	const promise = new Promise((r) => {
		resolve = r;
	});
	return { promise, resolve };
}
export const wireText = (payload) =>
	payload.messages
		.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
		.join("\n");
export async function fixture(name, reply = () => ({ text: "MAIN-ANSWER" })) {
	const root = await mkdtemp(join(tmpdir(), "dynamite-pakka-"));
	const cwd = join(root, "workspace"),
		dataDir = join(root, "profile"),
		requests = [],
		errors = [];
	await mkdir(cwd);
	await mkdir(dataDir);
	const server = createServer((request, response) => {
		void (async () => {
			let body = "";
			for await (const chunk of request.setEncoding("utf8")) body += chunk;
			const payload = JSON.parse(body);
			requests.push(payload);
			const answer = await reply(payload, requests.length);
			if (answer.error) {
				response.writeHead(answer.error, {
					"content-type": "application/json",
				});
				response.end(JSON.stringify({ error: { message: "LOCAL-FAILURE" } }));
				return;
			}
			const base = {
				id: "local-" + requests.length,
				object: "chat.completion.chunk",
				created: 1,
				model: payload.model,
			};
			const calls = answer.tools ?? (answer.tool ? [answer] : []);
			const delta = calls.length
				? {
						tool_calls: calls.map((call, index) => ({
							index,
							id: "call-" + requests.length + (index ? "-" + index : ""),
							type: "function",
							function: {
								name: call.tool,
								arguments: JSON.stringify(call.args ?? {}),
							},
						})),
					}
				: { content: answer.text };
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const chunk of [
				{
					...base,
					choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
				},
				{ ...base, choices: [{ index: 0, delta, finish_reason: null }] },
				{
					...base,
					choices: [
						{
							index: 0,
							delta: {},
							finish_reason: answer.finishReason ?? (calls.length ? "tool_calls" : "stop"),
						},
					],
					...(answer.usage === null
						? {}
						: {
								usage: answer.usage ?? {
									prompt_tokens: 100 + requests.length * 10,
									completion_tokens: 12,
									total_tokens: 112 + requests.length * 10,
								},
							}),
				},
			])
				response.write("data: " + JSON.stringify(chunk) + "\n\n");
			response.end("data: [DONE]\n\n");
		})().catch((e) => {
			errors.push(String(e));
			response.destroy(e);
		});
	});
	await listenHttp(server);
	const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
	let host;
	return {
		name,
		root,
		cwd,
		dataDir,
		endpoint,
		requests,
		errors,
		async start(extra = {}) {
			host = await createHost({
				cwd,
				dataDir,
				endpoint,
				model: "main-local",
				apiKey: "local-only",
				systemPrompt: "LEADING-SYSTEM",
				inference: {
					models: ["primary", "fallback", "session"].map((key) => ({
						key,
						model: key === "session" ? "main-local" : `${key}-summary`,
						endpoint,
						apiKey: "local-only",
						contextWindow: 16000,
						maxTokens: 512,
					})),
					policies: [
						{
							strategyId: "default-context-strategy",
							modelKeys: ["primary", "fallback", "session"],
							maxCalls: 48,
							maxJobCalls: 8,
							maxOutputTokens: 256,
							timeoutMs: 10000,
						},
					],
				},
				...extra,
			});
			return host;
		},
		async close() {
			try {
				if (process.env.DYNAMITE_TEST_ARTIFACTS) {
					const directory = join(process.env.DYNAMITE_TEST_ARTIFACTS, name + "-" + basename(root));
					await mkdir(directory, { recursive: true });
					await writeFile(join(directory, "requests.json"), JSON.stringify(requests, null, 2));
					await writeFile(join(directory, "view.json"), JSON.stringify(host?.view() ?? null, null, 2));
					await writeFile(join(directory, "server-errors.json"), JSON.stringify(errors));
					for (const path of ["sessions", "artifacts", "journal-ownership"]) {
						try {
							await cp(join(dataDir, path), join(directory, path), {
								recursive: true,
							});
						} catch (e) {
							if (e.code !== "ENOENT") throw e;
						}
					}
					await appendFile(
						join(process.env.DYNAMITE_TEST_ARTIFACTS, "manifest.jsonl"),
						JSON.stringify({
							name,
							root,
							directory,
							requests: requests.length,
						}) + "\n",
					);
				}
			} finally {
				await host?.dispose();
				server.closeAllConnections();
				await new Promise((r) => server.close(r));
			}
		},
	};
}
export function activate(
	host,
	grants = ["real_context.write", "context_artifacts.write", "model.infer", "branch.control"],
) {
	const owner = host.connect("dynamite-owner", grants);
	owner.activateStrategy({
		id: "default-context-strategy",
		hooks: grants.filter((g) => g.endsWith(".write")),
	});
	return { owner, binding: owner.bindStrategy("default-context-strategy") };
}
export async function turns(host, count = 4) {
	const user = host.connect("ui", ["input.submit"]);
	for (let i = 1; i <= count; i++) {
		await user.submit({ key: "seed-" + i, text: "SOURCE-" + i });
		await host.waitForIdle();
		if (host.view().phase !== "ready") throw new Error(host.view().lastError);
	}
	return user;
}
export const raw = (host) => readConversationText(host.view().sessionFile, host.view().conversationId);
export const smallConfig = {
	protectedTail: { steps: 2, tokens: 1 },
	compressionWindowTokens: 1,
	compressionMaxWindowTokens: 60000,
	compressionAttemptsPerModel: 1,
	compressionModel: "primary",
};
