import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { SessionManager, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import { DynamiteRuntime } from "./helpers/runtime.mjs";
import { createPiHostView } from "./helpers/pi-view.ts";
import { writeConfig } from "./helpers/fs-config.ts";
import { readRecords, storePathFor } from "./helpers/fs-store.ts";

const summary = { text: "Original-source checkpoint preserving the task, precise identifiers, decisions, outstanding work and next actions for this deterministic window.", usage: { input: 20, output: 30, cacheRead: 0, cacheWrite: 0 }, model: { provider: "fixture", id: "primary" } };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
function setup(config = {}) {
	const agentDir = mkdtempSync(join(tmpdir(), "dynamite-safety-"));
	const session = SessionManager.inMemory(agentDir), ids = [];
	for (let i = 1; i <= 8; i++) ids.push(session.appendMessage({ role: "assistant", content: [{ type: "text", text: `step-${i}` }], timestamp: i }));
	writeConfig(agentDir, { enabled: true, applicationMode: "automatic", forceThresholdPercentage: null, autoCompress: true, protectedTail: { steps: 2, tokens: 1 }, compressionWindowTokens: 1, compressionMaxWindowTokens: 5, compressionAttemptsPerModel: 2, ...config });
	const view = createPiHostView({ cwd: agentDir, sessionManager: session, getContextUsage: () => undefined, ui: { notify() {} } }, sessionEntryToContextMessages);
	const runtime = new DynamiteRuntime({ agentDir, version: "0.1.0" });
	const path = storePathFor({ agentDir, ...view.session() });
	return { runtime, view, session, ids, path, agentDir };
}
const edit = (s, id) => s.session.appendContextEdit(id, { content: [{ type: "text", text: "EDITED-CONTENT" }] });
const blocks = (s) => readRecords(s.path).filter((r) => r.type === "block");

for (const part of ["target", "context"]) test(`real Pi ${part} edit in flight cannot publish a stale candidate`, async () => {
	const s = setup(); let calls = 0;
	await s.runtime.startCompression(s.view, { model: summary.model, summarize: async (request) => {
		calls++;
		if (part === "target" || request.context) edit(s, part === "target" ? s.ids[0] : request.context.entryIds[0]);
		return summary;
	} });
	assert.equal(blocks(s).length, part === "target" ? 0 : 1);
	assert.equal(readRecords(s.path).find((r) => r.outcome === "superseded").usage.output, 30);
	assert.equal(calls, part === "target" ? 1 : 2);
});
for (const commitFirst of [false, true]) test(`real Pi source edit ${commitFirst ? "after commit" : "before flush"} prevents block application`, async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 });
	await s.runtime.startCompression(s.view, { model: summary.model, summarize: async () => summary });
	if (commitFirst) await s.runtime.flush(s.view);
	edit(s, s.ids[0]);
	if (!commitFirst) assert.equal((await s.runtime.flush(s.view)).ok, false);
	const projected = await s.runtime.onContext(s.session.buildSessionProjection().entries.flatMap(({ messages }) => messages), s.view);
	assert.doesNotMatch(JSON.stringify(projected), /Compaction:1/);
	assert.match(JSON.stringify(projected), /EDITED-CONTENT/);
});
test("ordinary Pi tail growth preserves a valid in-flight fixed window", async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 });
	await s.runtime.startCompression(s.view, { model: summary.model, summarize: async () => {
		s.session.appendMessage({ role: "user", content: "new tail", timestamp: 20 }); return summary;
	} });
	assert.equal(blocks(s).length, 1); assert.equal((await s.runtime.flush(s.view)).ok, true);
});
for (const cancel of ["shutdown", "external"]) test(`${cancel} aborts the sent signal and stops subsequent attempts/windows`, async () => {
	const s = setup(), entered = deferred(), release = deferred(), controller = new AbortController(); let calls = 0, signal;
	const running = s.runtime.startCompression(s.view, { model: summary.model, signal: controller.signal, attemptsPerModel: 3, summarize: async (request) => {
		calls++; signal = request.signal; entered.resolve(); await release.promise; return summary;
	} });
	await entered.promise;
	if (cancel === "shutdown") s.runtime.shutdown(); else controller.abort();
	release.resolve(); await running;
	assert.equal(calls, 1); assert.equal(signal.aborted, true); assert.equal(blocks(s).length, 0);
});
test("unreadable current host never falls back to accepting a completed block", async () => {
	const s = setup();
	await s.runtime.startCompression(s.view, { model: summary.model, summarize: async () => {
		s.view.contextEntries = () => { throw new Error("stale host"); }; return summary;
	} });
	assert.equal(blocks(s).length, 0);
});
test("physical persistence failure halts the chain and latches future replay", async () => {
	const s = setup(); let calls = 0;
	const trigger = { model: summary.model, summarize: async () => {
		calls++;
		mkdirSync(dirname(dirname(s.path)), { recursive: true });
		writeFileSync(dirname(s.path), "not a directory"); // Acquisition succeeded; fail mkdir at write.
		return summary;
	} };
	await s.runtime.startCompression(s.view, trigger); await s.runtime.startCompression(s.view, trigger);
	assert.equal(calls, 1);
});
