// Deterministic port harness only. It does not implement host authorization or I/O.
import assert from "node:assert/strict";
import { DynamiteRuntime } from "@pakka/dynamite";

const entries = Array.from({ length: 8 }, (_, index) => ({
	type: "message",
	id: `e${index + 1}`,
	parentId: index ? `e${index}` : null,
	message: {
		role: "assistant",
		content: [{ type: "text", text: `step-${index + 1}` }],
		timestamp: index + 1,
	},
}));
const artifacts = { key: "demo-session", version: "0", records: [] };
const config = {
	autoCompress: true,
	// Let the ordinary flush adopt the background summary in this example.
	applicationMode: "automatic",
	protectedTail: { steps: 2, tokens: 1 },
	compressionWindowTokens: 1,
	compressionMaxWindowTokens: 60000,
};
const model = { provider: "deterministic", id: "summary" };
const view = {
	readFrame: () => ({
		basis: Object.freeze({ version: artifacts.version }),
		lifecycle: { generation: 1, navigation: "demo-path", owner: "demo-lease" },
		session: { sessionId: "demo-session", cwd: "demo" },
		leafId: "e8",
		fileEntries: entries,
		rawMessages: entries.map((entry) => ({ entryId: entry.id, messages: [entry.message] })),
		contextEntries: entries.map((entry) => ({ entry, messages: [entry.message], contentVersion: "v1" })),
		artifacts,
	}),
};
const ports = {
	append: ({ expectedVersion, records }) => {
		assert.equal(expectedVersion, artifacts.version);
		artifacts.records.push(...structuredClone(records));
		artifacts.version = String(Number(artifacts.version) + 1);
		return { status: "committed", version: artifacts.version };
	},
	createJob: () => ({
		signal: new AbortController().signal,
		check() {},
		infer: async () => ({
			text: "A deterministic checkpoint preserves the exact source, decisions, identifiers, completed work and pending next actions.",
			model,
			usage: { input: 12, output: 6, cacheRead: 0, cacheWrite: 0 },
		}),
	}),
};
const runtime = new DynamiteRuntime({ config, ports });
await runtime.startCompression(view, { model });
assert.equal((await runtime.flush(view)).ok, true);
const original = await runtime.projection(view);
assert.deepEqual(original.summaryRanges[0].sourceEntryIds, ["e1", "e2", "e3", "e4", "e5", "e6"]);
assert.match(original.summaryRanges[0].text, /^\[Compaction:1\]/);

// Recovery preserves evidence, but acquires a new job instead of persisting authority.
const recoveredRuntime = new DynamiteRuntime({ config, ports });
const recovered = await recoveredRuntime.projection(view);
assert.notEqual(recovered.summaryRanges[0].job, original.summaryRanges[0].job);
assert.deepEqual(recovered.summaryRanges[0].scope.targetContentVersions, ["v1", "v1", "v1", "v1", "v1", "v1"]);
await recoveredRuntime.reduce([{ kind: "block", blockId: 1 }], "user", view);
assert.equal((await recoveredRuntime.flush(view)).ok, true);
const omitted = await recoveredRuntime.projection(view);
assert.equal(omitted.summaryRanges[0].text, undefined);
assert.equal(omitted.entryPatches.some((patch) => patch.entryId === "e1"), false);
assert.equal(entries[0].message.content[0].text, "step-1");
console.log("Headless engine: source-bound summary, fresh recovery job and explicit range omission verified.");
runtime.shutdown();
recoveredRuntime.shutdown();
