import assert from "node:assert/strict";
import { test } from "node:test";
import { DynamiteRuntime } from "../src/runtime.ts";
import * as records from "../src/store.ts";
import { compressWindow } from "../src/compressor.ts";
import { makeSummarizer } from "../src/summarizer.ts";

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

for (const stage of ["before-dispatch", "completion", "next-window"]) test(`lifecycle drift at ${stage} stops this batch without acquiring fresh authority`, async () => {
	const s = setup();
	const append = s.ports.append;
	if (stage === "next-window") s.ports.append = async (input) => { const receipt = await append(input); s.state.navigation = "n3-after-ABA"; return receipt; };
	else s.ports.createJob = (scope) => {
		s.scopes.push(scope);
		if (stage === "before-dispatch") s.state.generation = "g2";
		return { signal: new AbortController().signal, check() {}, infer: async (request) => { s.calls.push(request); s.state.owner = "lease2"; return summary; } };
	};
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 3 });
	assert.equal(s.calls.length, stage === "before-dispatch" ? 0 : 1);
	assert.equal(s.scopes.length, 1);
	assert.equal(s.data.records.filter((record) => record.type === "block").length, stage === "next-window" ? 1 : 0);
	if (stage === "completion") assert.equal(s.audit[0].run.usage.output, 4);
});

for (const part of ["target", "context"]) test(`same rendered text with a new ${part} content version invalidates live and recovered blocks`, async () => {
	const s = setup();
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	s.entries[part === "target" ? 2 : 0].contentVersion = "v2-restored-text";
	for (const runtime of [s.runtime, new DynamiteRuntime({ config: s.config, ports: s.ports })]) {
		const result = await runtime.projection(s.view);
		assert.deepEqual(result.summaryRanges.map((range) => range.sourceEntryIds), part === "target" ? [["e1", "e2"]] : []);
	}
});

test("persisted content versions are forwarded unchanged under fresh recovery job authority", async () => {
	const s = setup();
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	const live = await s.runtime.projection(s.view);
	const restarted = new DynamiteRuntime({ config: s.config, ports: s.ports });
	const recovered = await restarted.projection(s.view);
	assert.notEqual(recovered.summaryRanges[0].job, live.summaryRanges[0].job);
	assert.deepEqual(recovered.summaryRanges[1].scope.targetContentVersions, ["v1", "v1"]);
	assert.deepEqual(recovered.summaryRanges[1].scope.contextContentVersions, ["v1", "v1"]);
	assert.equal(recovered.summaryRanges[1].scope.targetFingerprint, s.data.records.filter((r) => r.type === "block")[1].sourceFingerprint);
});

test("a refused concurrent starter cannot release another batch's in-flight slot", async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 }), entered = deferred(), release = deferred();
	s.ports.createJob = (scope) => ({ signal: new AbortController().signal, check() {}, infer: async (request) => { s.calls.push(request); entered.resolve(); await release.promise; return summary; } });
	const first = s.runtime.startCompression(s.view, { model: summary.model });
	await entered.promise;
	await s.runtime.startCompression(s.view, { model: summary.model });
	const third = s.runtime.startCompression(s.view, { model: summary.model });
	release.resolve();
	await Promise.all([first, third]);
	assert.equal(s.calls.length, 1);
});

for (const mutate of [
	(block) => { block.contextEntryIds = ["e1", 2]; },
	(block) => { block.sourceFingerprint = 17; },
	(block) => { block.sourceContentVersions = ["v1", 3]; },
]) test("strict block codec rejects damaged provenance rather than dropping the bad fields", () => {
	const block = { type: "block", id: "b", timestamp: "t", atHostEntryId: null, blockId: 1, originalBlockIds: ["e1", "e2"], text: "summary", runId: "r", verified: true };
	mutate(block);
	assert.throws(() => records.decodeRecords([block]), /invalid|storage/);
});

test("strict codec does not silently repair damaged known record fields", () => {
	const reduce = { type: "reduce", id: "r", timestamp: "t", atHostEntryId: "e1", op: "queue", targets: [{ kind: "message", entryId: "e1" }] };
	const cursor = { type: "cursor", id: "c", timestamp: "t", atHostEntryId: "e1", compressedThroughStep: 0, protectedTail: { steps: 2, tokens: 1 }, lastTrigger: { cause: "flush", tokensBefore: 5, appliedBlockIds: [1] } };
	const run = { type: "run", id: "r", timestamp: "t", atHostEntryId: "e1", stepRange: { from: 1, to: 2 }, model: { provider: "p", id: "m" }, usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, outcome: "failed" };
	for (const value of [
		{ ...reduce, targets: [{ kind: "block", blockId: -1 }] },
		{ ...reduce, targets: [{ kind: "message", entryId: "" }] },
		{ ...reduce, source: "bad" },
		{ ...cursor, protectedTail: { steps: "bad", tokens: 1 } },
		{ ...cursor, lastTrigger: { ...cursor.lastTrigger, appliedBlockIds: [1, "bad"] } },
		{ ...cursor, lastTrigger: { ...cursor.lastTrigger, cause: "bad" } },
		{ ...run, usage: { ...run.usage, cacheRead: "bad" } },
		{ ...run, contextStepRange: { from: 3, to: "bad" } },
	]) assert.throws(() => records.decodeRecords([value]), /invalid|storage/, JSON.stringify(value));
});

for (const version of ["stale", "unrelated-newer"]) test(`post-trigger ${version} artifact frame cannot claim the trigger was applied`, async () => {
	const s = setup({ queueThresholdTokens: 1 });
	await s.runtime.reduce([{ kind: "message", ordinal: 1 }], "user", s.view);
	const readFrame = s.view.readFrame;
	s.view.readFrame = () => { const frame = readFrame(); if (s.data.version === "2") frame.artifacts.version = version === "stale" ? "1" : "3"; return frame; };
	await assert.rejects(() => s.runtime.projection(s.view), /version|storage/);
	await assert.rejects(() => s.runtime.projection(s.view), /version|storage/);
});

test("failed plans restore the same SHA-256 target and previous-context evidence", async () => {
	const s = setup();
	s.ports.createJob = async (scope) => { s.scopes.push(scope); return { signal: new AbortController().signal, check() {}, infer: async (request) => { s.calls.push(request); throw new Error("provider down"); } }; };
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 1 });
	const first = s.scopes.slice();
	const restarted = new DynamiteRuntime({ config: { ...s.config, compressionMaxWindowTokens: 60000 }, ports: s.ports });
	await restarted.startCompression(s.view, { model: summary.model, attemptsPerModel: 1 });
	assert.deepEqual(s.scopes.slice(3).map(({ targetFingerprint, contextFingerprint, targetContentVersions, contextContentVersions }) => ({ targetFingerprint, contextFingerprint, targetContentVersions, contextContentVersions })), first.map(({ targetFingerprint, contextFingerprint, targetContentVersions, contextContentVersions }) => ({ targetFingerprint, contextFingerprint, targetContentVersions, contextContentVersions })));
	assert.match(s.data.records[0].windowFingerprint, /^[0-9a-f]{64}$/);
});

test("a reduced committed summary emits an explicit range omission on flush", async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 });
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	await s.runtime.reduce([{ kind: "block", blockId: 1 }], "user", s.view);
	assert.equal((await s.runtime.flush(s.view)).ok, true);
	const plan = await s.runtime.projection(s.view);
	assert.equal(plan.summaryRanges.length, 1);
	assert.deepEqual(plan.summaryRanges[0].sourceEntryIds, ["e1", "e2", "e3", "e4", "e5", "e6"]);
	assert.equal(plan.summaryRanges[0].text, undefined);
	assert.equal(plan.entryPatches.some((patch) => patch.entryId === "e1"), false);
	assert.equal(s.entries[0].message.content[0].text, "step-1");
});

test("an inference adapter cannot mutate the fixed target or previous context for the next attempt", async () => {
	const s = setup();
	s.ports.createJob = (scope) => ({ signal: new AbortController().signal, check() {}, infer: async (request) => {
		s.calls.push(structuredClone({ ...request, options: {} }));
		const text = request.messages.find((message) => message.content?.[0]?.text === "step-1");
		if (text) text.content[0].text = "adapter mutation";
		throw new Error("retry me");
	} });
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 2 });
	assert.equal(s.calls.length, 6);
	assert.deepEqual(s.calls[0].messages, s.calls[1].messages);
	assert.deepEqual(s.calls[2].messages, s.calls[3].messages);
	assert.equal(s.calls[2].messages[1].content[0].text, "step-1");
});

test("an unreadable completion frame quarantines the call and latches replay even if reads recover", async () => {
	const s = setup();
	s.ports.createJob = (scope) => ({ signal: new AbortController().signal, check() {}, infer: async (request) => { s.calls.push(request); s.state.unavailable = true; return summary; } });
	await s.runtime.startCompression(s.view, { model: summary.model });
	s.state.unavailable = false;
	await s.runtime.startCompression(s.view, { model: summary.model });
	assert.equal(s.calls.length, 1);
	assert.equal(s.audit[0].run.usage.output, 4);
	await assert.rejects(() => s.runtime.projection(s.view), /unknown|unreadable|storage/);
});

for (const method of ["projection", "onContext"]) test(`${method} rechecks the original job after a block is committed`, async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 }); let revoked = false;
	s.ports.createJob = (scope) => ({ signal: new AbortController().signal, check() { if (revoked) throw new Error("revoked committed scope"); }, infer: async () => summary });
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	revoked = true;
	await assert.rejects(() => method === "projection" ? s.runtime.projection(s.view) : s.runtime.onContext(s.entries.map((entry) => entry.message), s.view), /revoked/);
});

test("projection never re-adopts a completed block after its live lifecycle identity changed", async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 });
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	s.state.navigation = "n3-after-ABA";
	await assert.rejects(() => s.runtime.projection(s.view), /lifecycle|revoked/);
});

for (const field of ["sourceContentVersions", "contextContentVersions"]) test(`recovered blocks missing ${field} are not adopted under fresh authority`, async () => {
	const s = setup();
	await s.runtime.startCompression(s.view, { model: summary.model });
	await s.runtime.flush(s.view);
	const block = s.data.records.filter((record) => record.type === "block")[1];
	delete block[field];
	const recovered = new DynamiteRuntime({ config: s.config, ports: s.ports });
	await assert.rejects(() => recovered.projection(s.view), /proof|storage|version/);
});

for (const invalid of ["revoked", "missing-proof"]) test(`flush rejects a ${invalid} candidate before writing a cursor`, async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 }); let revoked = false;
	s.ports.createJob = () => ({ signal: new AbortController().signal, check() { if (revoked) throw new Error("revoked candidate"); }, infer: async () => summary });
	await s.runtime.startCompression(s.view, { model: summary.model });
	if (invalid === "revoked") revoked = true;
	else delete s.data.records.find((record) => record.type === "block").sourceContentVersions;
	await assert.rejects(() => s.runtime.flush(s.view), /revoked|proof|storage/);
	assert.equal(s.data.records.filter((record) => record.type === "cursor").length, 0);
});

test("status and info keep missing provider usage visibly unknown", async () => {
	const s = setup({ compressionMaxWindowTokens: 60000 });
	s.ports.createJob = () => ({ signal: new AbortController().signal, check() {}, infer: async () => { throw new Error("disconnected without report"); } });
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 1 });
	assert.equal((await s.runtime.status(s.view)).lastRun.usageStatus, "unknown");
	assert.match(await s.runtime.info(s.view), /1 run\(s\) with unknown usage/);
});

const summary = { text: "A deterministic checkpoint preserves goals, decisions, exact identifiers, completed work and next actions for the fixed target.", usage: { input: 8, output: 4, cacheRead: 0, cacheWrite: 0 }, model: { provider: "fixture", id: "primary" } };
function setup(extra = {}) {
	const entries = Array.from({ length: 8 }, (_, i) => ({ type: "message", id: `e${i + 1}`, parentId: i ? `e${i}` : null, message: { role: "assistant", content: [{ type: "text", text: `step-${i + 1}` }], timestamp: i + 1 } }));
	const data = { records: [], version: "0" }, calls = [], scopes = [], audit = [];
	const state = { generation: "g1", navigation: "n1", owner: "lease1", unavailable: false };
	const view = { readFrame: () => { if (state.unavailable) throw new Error("host unavailable"); return { basis: Object.freeze({ version: data.version }), lifecycle: { ...state }, session: { sessionId: "s1", cwd: "fixture" }, leafId: entries.at(-1).id, fileEntries: entries,
		rawMessages: entries.map((entry) => ({ entryId: entry.id, messages: [entry.message] })), contextEntries: entries.map((entry) => ({ entry, messages: [entry.message], contentVersion: entry.contentVersion ?? "v1" })), artifacts: { key: "s1", ...data } }; } };
	const ports = { append: async ({ expectedVersion, records: incoming }) => { assert.equal(expectedVersion, data.version); data.records.push(...structuredClone(incoming)); data.version = String(Number(data.version) + 1); return { status: "committed", version: data.version }; },
		createJob: async (scope) => { scopes.push(scope); return { signal: new AbortController().signal, check: async () => {}, infer: async (request) => { calls.push(request); return summary; } }; },
		audit: async (outcome) => { audit.push(outcome); } };
	const config = { enabled: true, applicationMode: "automatic", forceThresholdPercentage: null, autoCompress: true, protectedTail: { steps: 2, tokens: 1 }, compressionWindowTokens: 1, compressionMaxWindowTokens: 5, compressionAttemptsPerModel: 2, ...extra };
	const runtime = new DynamiteRuntime({ config, ports, version: "0.1.0" });
	return { runtime, view, ports, config, entries, data, calls, scopes, audit, state };
}

test("injected runtime returns entry/range intents against its post-trigger artifact version", async () => {
	const s = setup({ queueThresholdTokens: 1 });
	await s.runtime.reduce([{ kind: "message", ordinal: 1 }], "user", s.view);
	const before = s.view.readFrame();
	const plan = await s.runtime.projection(s.view);
	assert.equal(plan.basis.version, "2");
	assert.notEqual(plan.basis, before.basis);
	assert.equal(plan.artifactVersion, "2");
	assert.deepEqual(plan.omissions, [{ sourceEntryIds:["e1"], summary:"[#1 omitted]" }]);
	assert(!plan.entryPatches.some(p => p.entryId === "e1"));
	assert.deepEqual(plan.entryPatches[0].messages, [s.entries[1].message]);
	assert.equal(s.entries[0].message.content[0].text, "step-1");
});
test("each complete fixed retry chain has one host job and exact source metadata", async () => {
	const s = setup({ compressionMaxOutputTokens: 64 });
	s.ports.createJob = async (scope) => { s.scopes.push(scope); return { signal: new AbortController().signal, check: async () => {}, infer: async (request) => {
		s.calls.push(request); if (request.model.id === "primary") throw new Error("provider unavailable"); return { ...summary, model: request.model };
	} }; };
	await s.runtime.startCompression(s.view, { model: summary.model, fallbacks: [{ model: { provider: "fixture", id: "fallback" } }], attemptsPerModel: 2 });
	assert.equal(s.scopes.length, 3); assert.equal(s.calls.length, 9);
	assert.deepEqual(s.calls.slice(0, 3).map((call) => call.model.id), ["primary", "primary", "fallback"]);
	assert.deepEqual(s.scopes[0].targetEntryIds, ["e1", "e2"]); assert.deepEqual(s.scopes[1].contextEntryIds, ["e1", "e2"]);
	assert.match(s.scopes[0].targetFingerprint, /^[0-9a-f]{64}$/); assert.equal(s.scopes[0].maxAttempts, 4);
	assert.equal(s.calls[0].planId, s.calls[2].planId); assert.deepEqual(s.calls[0].messages, s.calls[2].messages);
	assert.equal(s.calls[2].options.maxTokens, 64);
	await s.runtime.flush(s.view);
	assert.deepEqual((await s.runtime.projection(s.view)).summaryRanges.map((range) => range.sourceEntryIds), [["e1", "e2"], ["e3", "e4"], ["e5", "e6"]]);
});
for (const status of ["failed", "unknown"]) test(`${status} storage receipt stops inference and latches projection`, async () => {
	const s = setup(); s.ports.append = async () => ({ status, error: "disk fault" });
	await s.runtime.startCompression(s.view, { model: summary.model }); await s.runtime.startCompression(s.view, { model: summary.model });
	assert.equal(s.calls.length, 1); await assert.rejects(() => s.runtime.projection(s.view), /storage|persist|disk/i);
});
test("revocation after inference quarantines usage and does not start fallback", async () => {
	const s = setup();
	s.ports.createJob = async () => ({ signal: new AbortController().signal, check: async () => { if (s.calls.length) throw new Error("revoked"); }, infer: async (request) => { s.calls.push(request); return summary; } });
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 3 });
	assert.equal(s.calls.length, 1); assert.equal(s.data.records.filter((r) => r.type === "block").length, 0); assert.equal(s.audit[0].run.usage.output, 4);
});
test("strict record decoding rejects partial target arrays instead of silently losing records", () => {
	assert.equal(typeof records.decodeRecords, "function");
	assert.throws(() => records.decodeRecords([{ type: "reduce", id: "r1", timestamp: "t", atHostEntryId: null, op: "queue", targets: [{ kind: "message", entryId: "e1" }, { kind: "block", blockId: "bad" }] }]), /invalid|storage/i);
});
test("failure usage remains unknown unless a provider report exists", async () => {
	const base = { window: { entries: [], entryIds: [], anchorEntryId: "e1" }, instructions: "", blockId: 1, stepRange: { from: 1, to: 1 }, atHostEntryId: null, model: summary.model, now: () => "t" };
	for (const fixture of [
		{ error: new Error("disconnect"), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, status: "unknown" },
		{ error: Object.assign(new Error("cap"), { usage: { input: 17, output: 9, cacheRead: 2, cacheWrite: 3 } }), usage: { input: 17, output: 9, cacheRead: 2, cacheWrite: 3 }, status: "reported" },
	]) {
		const result = await compressWindow({ ...base, summarizer: async () => { throw fixture.error; } });
		assert.equal(result.run.usageStatus, fixture.status); assert.deepEqual(result.run.usage, fixture.usage);
	}
});
test("tool-mode failed plans restore source-labelled recent context under a new runtime", async () => {
	const s = setup({ compressionFormat: "tool" });
	s.ports.createJob = async scope => ({ signal: new AbortController().signal, check() {}, infer: async request => { s.calls.push(request); throw new Error("local provider failure"); } });
	await s.runtime.startCompression(s.view, { model: summary.model, attemptsPerModel: 1 });
	const first = s.calls.map(request => request.messages);
	assert.equal(first.length, 3);
	s.calls.length = 0;
	const fresh = new DynamiteRuntime({ config: s.config, ports: s.ports });
	await fresh.startCompression(s.view, { model: summary.model, attemptsPerModel: 1 });
	assert.equal(s.calls.length, 3);
	assert.deepEqual(s.calls.map(request => request.messages), first);
});

 test("summary output caps reach the supported inference options alongside section framing", async () => {
	const calls = []; const summarize = makeSummarizer({ model: summary.model, infer: async (request) => { calls.push(request); return summary; } });
	for (const maxTokens of [64, 128, undefined]) await summarize({ messages: [{ role: "user", content: "target" }], context: { messages: [{ role: "user", content: "previous" }], stepRange: { from: 1, to: 1 } }, stepRange: { from: 2, to: 2 }, instructions: "be dense", anchorEntryId: "e3", maxTokens });
	assert.deepEqual(calls.map((r) => r.options.maxTokens), [64, 128, undefined]);
	assert.deepEqual(calls[0].messages.map((m) => typeof m.content === "string" ? m.content : m.content[0].text), ['<previous-context steps="1-1" role="context-only">', "previous", "</previous-context>", '<compression-target steps="2-2">', "target", "</compression-target>"]);
});
