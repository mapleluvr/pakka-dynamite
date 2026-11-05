import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { createCompresserSession } from "@pakka/agent";
import { createDynamite, DEFAULT_STRATEGY_ID } from "../index.ts";
import { fixture, install, seed, SUMMARY } from "./helpers/durable-fixture.mjs";

function candidate(payload) {
	const ids = payload.messages.flatMap((message) =>
		[...String(message.content).matchAll(/\\"sourceEntryId\\":\\"([^"\\]+)\\"/g)].map((match) => match[1]),
	);
	assert.ok(ids.length, "candidate must cite the host's actual fixed source IDs");
	const sourceEntryIds = [ids.at(-1)];
	return {
		summary: SUMMARY,
		graphs: [
			{
				id: "g",
				title: "RECOVERED-GRAPH",
				nodes: [{ id: "n", label: "FIXED-NODE", sourceEntryIds }],
				edges: [],
				annotations: [{ nodeIds: ["n"], text: "RECOVERED-ANNOTATION", sourceEntryIds }],
			},
		],
		clues: [{ text: "RECOVERED-CLUE", sourceEntryIds }],
		unresolved: [],
	};
}
function setup(f) {
	return install(
		f,
		{ autoCompress: true, compressionFormat: "tool" },
		{ compressionSession: { maxCalls: 10 } },
	);
}
function open(f) {
	return createCompresserSession({
		storageDir: join(f.root, "compresser"),
		toolCallingTolerance: 3,
		unresolvedErrorTolerance: 4,
	});
}
function start(f, compresserSession, reopenSessionFile) {
	return f.start({
		...(reopenSessionFile ? { reopenSessionFile } : {}),
		inference: {
			compresserSession,
			models: [
				{
					key: "summary",
					model: "summary-local",
					endpoint: f.endpoint,
					apiKey: "local-only",
					contextWindow: 16000,
					maxTokens: 1024,
				},
			],
			policies: [
				{
					strategyId: DEFAULT_STRATEGY_ID,
					modelKeys: ["summary"],
					maxCalls: 40,
					maxJobCalls: 10,
					maxOutputTokens: 1024,
					timeoutMs: 5000,
				},
			],
		},
	});
}

test("native sealed P1/P2/P3/P4 resumes one local adoption with the same Compresser envelope", async () => {
	const f = await fixture("native-local-adoption", (payload) =>
		payload.model === "summary-local"
			? {
					tools: [
						{
							id: "complete-candidate",
							name: "submit_compaction",
							arguments: candidate(payload),
						},
					],
				}
			: { text: "MAIN" },
	);
	let c;
	try {
		c = await open(f);
		let host = await start(f, c);
		await seed(host);
		let installed = setup(f),
			binding = installed.binding;
		const config = installed.service.config();
		installed.service.dispose();
		const dropped = Object.freeze({
			...binding,
			artifacts: Object.freeze({
				...binding.artifacts,
				async append() {
					throw new Error("controlled stop before local adoption");
				},
			}),
		});
		f.service = createDynamite(dropped, {
			config,
			compressionSession: { maxCalls: 10 },
		});
		await f.service.compress();
		const saved = binding.pendingWork(),
			compresserBefore = await c.snapshot();
		assert.equal(saved.length, 1);
		assert.equal(saved[0].stage, "resultStored");
		assert.equal(saved[0].hasSealedResult, true);
		assert.equal(saved[0].budget.reserved, 1);
		assert.equal(compresserBefore.conversations[0].status, "completed");
		const file = host.view().sessionFile,
			requests = f.requests.length;
		f.service.dispose();
		await host.dispose();
		await c.close();
		c = await open(f);
		host = await start(f, c, file);
		installed = setup(f);
		binding = installed.binding;
		await installed.service.recover();
		assert.equal(f.requests.length, requests, "recovery must not call a model");
		assert.equal(binding.pendingWork().length, 0);
		const artifacts = await installed.service.artifacts(),
			records = binding.readFrame().artifacts.records;
		assert.equal(artifacts.length, 1);
		assert.equal(records.find((row) => row.type === "block").text, SUMMARY);
		assert.equal(artifacts[0].artifacts.graphs[0].title, "RECOVERED-GRAPH");
		assert.equal(artifacts[0].artifacts.graphs[0].annotations[0].text, "RECOVERED-ANNOTATION");
		assert.equal(artifacts[0].artifacts.clues[0].text, "RECOVERED-CLUE");
		assert.equal(records.filter((row) => row.type === "block").length, 1);
		assert.equal(records.filter((row) => row.type === "run").length, 1);
		assert.equal(binding.audit().length, 1);
		assert.deepEqual(
			await c.snapshot(),
			compresserBefore,
			"original Compresser result, counters and identity remain unchanged",
		);
		await installed.service.recover();
		assert.equal(f.requests.length, requests);
		assert.equal((await installed.service.artifacts()).length, 1);
	} finally {
		await f.close();
		await c?.close();
	}
});
