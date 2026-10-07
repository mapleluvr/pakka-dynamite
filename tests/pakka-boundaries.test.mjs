import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { createDynamite } from "../index.ts";
import { activate, fixture, turns, raw, SUMMARY, smallConfig, wireText } from "./helpers/pakka-fixture.mjs";
const install = (binding, config = {}, extra = {}) => createDynamite(binding, { config: { ...smallConfig, ...config }, ...extra });
const summaryRequests = f => f.requests.filter(p => p.model.endsWith("-summary"));
async function next(host, user, key) { await user.submit({ key, text: key }); await host.waitForIdle(); assert.equal(host.view().phase, "ready", host.view().lastError); }

test("system and context edits align included/excluded bash without raw renumbering or execution", async () => {
	const f = await fixture("mixed-history"); let service;
	try {
		const initial = await f.start(); await turns(initial, 1); const file = initial.view().sessionFile; await initial.dispose();
		const manager = SessionManager.open(file), sentinel = join(f.cwd, "executed.txt");
		const included = manager.appendMessage({ role: "bashExecution", command: `echo DANGEROUS > "${sentinel}"`, output: "INCLUDED-OUTPUT", cancelled: true, truncated: true, fullOutputPath: "OUTPUT-PATH", exitCode: 7, timestamp: 3 });
		const excluded = manager.appendMessage({ role: "bashExecution", command: "EXCLUDED-COMMAND", output: "EXCLUDED-OUTPUT", cancelled: false, truncated: false, excludeFromContext: true, exitCode: 0, timestamp: 4 });
		manager.appendMessage({ role: "system", content: "MID-SYSTEM", timestamp: 5 });
		const edited = manager.appendMessage({ role: "user", content: "RAW-EDITED", timestamp: 6 }); manager.appendContextEdit(edited, { content: "EFFECTIVE-EDITED" });
		manager.appendMessage({ role: "user", content: "TAIL-ONE", timestamp: 7 }); manager.appendMessage({ role: "user", content: "TAIL-TWO", timestamp: 8 });
		const originalIncluded = manager.getEntry(included), originalExcluded = manager.getEntry(excluded);
		const host = await f.start({ reopenSessionFile: file }), { binding } = activate(host); service = install(binding);
		const user = host.connect("mixed-ui", ["input.submit"]); await next(host, user, "NUMBER-MIXED");
		assert.match(wireText(f.requests.at(-1)), /Ran `\[#3\] echo DANGEROUS/);
		assert.match(wireText(f.requests.at(-1)), /\[#4\] EFFECTIVE-EDITED/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /RAW-EDITED|EXCLUDED-OUTPUT/);
		const before = await raw(host); await service.reduce("#3,#4"); await service.flush(); assert.equal(await raw(host), before);
		await next(host, user, "REDUCE-MIXED");
		assert.match(wireText(f.requests.at(-1)), /Ran `\[#3 omitted\]`/);
		assert.match(wireText(f.requests.at(-1)), /\[#4 omitted\]/);
		assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/); assert.match(wireText(f.requests.at(-1)), /MID-SYSTEM/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /INCLUDED-OUTPUT|EFFECTIVE-EDITED|OUTPUT-PATH|DANGEROUS/);
		assert.deepEqual(SessionManager.open(file).getEntry(included), originalIncluded); assert.deepEqual(SessionManager.open(file).getEntry(excluded), originalExcluded);
		assert.equal((await raw(host)).startsWith(before), true); await assert.rejects(access(sentinel), /ENOENT/);
	} finally { service?.dispose(); await f.close(); }
});

test("default native tool reduction retains IDs names arguments pairing and declarations", async () => {
	let first = true; const f = await fixture("native-pair", () => first ? (first = false, { tool: "native", args: { path: "EXACT-PATH" } }) : { text: "MAIN-ANSWER" }); let service;
	try {
		const host = await f.start({ tools: [{ name: "native", description: "native fixture", parameters: { type: "object", properties: { path: { type: "string" } } }, execute: async () => "NATIVE-RAW-RESULT" }] });
		const user = await turns(host), { binding } = activate(host); service = install(binding); const before = await raw(host);
		await service.reduce("#2,#3"); await service.flush(); await next(host, user, "NATIVE-NEXT");
		const payload = f.requests.at(-1), call = payload.messages.find(m => m.tool_calls)?.tool_calls[0];
		assert.deepEqual({ id: call.id, name: call.function.name, arguments: call.function.arguments }, { id: "call-1", name: "native", arguments: '{"path":"EXACT-PATH"}' });
		assert.equal(payload.messages.find(m => m.role === "tool").tool_call_id, "call-1");
		assert.match(JSON.stringify(payload.tools), /native/); assert.match(wireText(payload), /\[#3 omitted\]/); assert.doesNotMatch(wireText(payload), /NATIVE-RAW-RESULT/);
		assert.equal((await raw(host)).startsWith(before), true); assert.match(before, /NATIVE-RAW-RESULT/);
	} finally { service?.dispose(); await f.close(); }
});

test("automatic compression starts after a real projected request and is observable", async () => {
	const f = await fixture("automatic", p => ({ text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER" })); let service;
	try {
		const host = await f.start(), user = await turns(host), { binding } = activate(host); service = install(binding, { autoCompress: true, compressionMaxOutputTokens: 64 });
		await next(host, user, "AUTO-NEXT"); await service.waitForCompression();
		assert.ok(summaryRequests(f).length > 0); assert.equal(binding.audit().length, summaryRequests(f).length);
		assert.equal(summaryRequests(f)[0].max_tokens, 64); assert.equal((await service.flush()).ok, true);
	} finally { service?.dispose(); await f.close(); }
});

test("model chain resolves ordered keys and explicit allowlisted session fallback", async () => {
	const f = await fixture("session-fallback", p => ({ text: p.model.endsWith("-summary") ? "short" : SUMMARY })); let service;
	try {
		const host = await f.start(); await turns(host); const { binding } = activate(host);
		service = install(binding, { autoCompress: true, compressionFallbackModels: ["host/fallback"], compressionFallbackToSessionModel: true, compressionMaxOutputTokens: 128 }); const before = await raw(host);
		await service.compress(); const auxiliary = f.requests.slice(4);
		assert.deepEqual(auxiliary.map(p => p.model), ["primary-summary", "fallback-summary", "main-local"]);
		assert.deepEqual(auxiliary.map(p => p.max_tokens), [128, 128, 128]); assert.equal(await raw(host), before);
		service.configure({ compressionModel: "not-allowed" }); await assert.rejects(service.compress(), /allowlisted/); assert.equal(f.requests.length, 7);
	} finally { service?.dispose(); await f.close(); }
});

test("failed windows reopen at their fixed targets and context rather than growing the plan", async () => {
	let recover = false; const f = await fixture("failed-reopen", p => p.model.endsWith("-summary") ? (recover ? { text: SUMMARY } : { error: 503 }) : { text: "MAIN-ANSWER" }); let service;
	try {
		let host = await f.start(); await turns(host); let { binding } = activate(host);
		service = install(binding, { autoCompress: true, compressionMaxWindowTokens: 1, compressionContextSteps: 2 }); await service.compress();
		const initial = summaryRequests(f).map(p => wireText(p)), file = host.view().sessionFile; assert.ok(initial.length > 1);
		const firstIds = binding.readFrame().artifacts.records.filter(r => r.type === "run").map(r => r.windowEntryIds);
		service.dispose(); await host.dispose(); recover = true; host = await f.start({ reopenSessionFile: file }); ({ binding } = activate(host));
		service = install(binding, { autoCompress: true, compressionMaxWindowTokens: 60000, compressionContextSteps: 2 }); await service.compress();
		assert.deepEqual(summaryRequests(f).slice(initial.length).map(p => wireText(p)), initial);
		assert.deepEqual(binding.readFrame().artifacts.records.filter(r => r.type === "block").map(r => r.originalBlockIds), firstIds);
	} finally { service?.dispose(); await f.close(); }
});

test("text reduction preserves repeated native non-text payloads", async () => {
	const f = await fixture("repeated-payload"); let service;
	try {
		const initial = await f.start(); await turns(initial, 1); const file = initial.view().sessionFile; await initial.dispose();
		const manager = SessionManager.open(file), image = { type: "image", data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", mimeType: "image/gif" };
		manager.appendMessage({ role: "user", content: [{ type: "text", text: "REPEATED-RAW" }, image, { ...image }], timestamp: 5 });
		manager.appendMessage({ role: "user", content: "TAIL-ONE", timestamp: 6 }); manager.appendMessage({ role: "user", content: "TAIL-TWO", timestamp: 7 });
		const host = await f.start({ reopenSessionFile: file }), { binding } = activate(host); service = install(binding);
		await service.reduce("#3"); await service.flush(); await next(host, host.connect("image-ui", ["input.submit"]), "IMAGE-NEXT");
		assert.match(wireText(f.requests.at(-1)), /\[#3 omitted\]/); assert.match(await raw(host), /REPEATED-RAW/);
	} finally { service?.dispose(); await f.close(); }
});

test("malformed persisted strategy records fail closed before any provider request", async () => {
	const f = await fixture("invalid-records"); let service;
	try {
		const host = await f.start(); await turns(host); const { binding } = activate(host), frame = binding.readFrame();
		binding.artifacts.append(frame.basis, { expectedVersion: frame.artifacts.version, records: [{ type: "block", blockId: "forged" }] });
		service = install(binding, { autoCompress: true });
		await service.compress(); await assert.rejects(service.status(), /record|invalid|storage/i);
		const before = f.requests.length;
		await host.connect("invalid-ui", ["input.submit"]).submit({ key: "INVALID-NEXT", text: "INVALID-NEXT" }); await host.waitForIdle();
		assert.equal(host.view().phase, "failed"); assert.equal(f.requests.length, before); assert.equal(summaryRequests(f).length, 0);
	} finally { service?.dispose(); await f.close(); }
});

test("automatic unavailable model notification cannot escape the request callback", async () => {
	const f = await fixture("observer"); let service;
	try {
		const host = await f.start(), user = await turns(host), { binding } = activate(host);
		service = install(binding, { autoCompress: true, compressionModel: "not-allowed" }, { notify: () => { throw new Error("OBSERVER-FAILURE"); } });
		await next(host, user, "OBSERVER-NEXT"); await new Promise(r => setImmediate(r)); assert.equal(summaryRequests(f).length, 0);
		assert.match(wireText(f.requests.at(-1)), /\[#1\] SOURCE-1/);
	} finally { service?.dispose(); await f.close(); }
});

test("known artifact conflict latch survives configuration and cancellation without inference replay", async () => {
	const f = await fixture("conflict", p => ({ text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER" })); let service;
	try {
		const host = await f.start(); await turns(host); const { binding } = activate(host);
		const faulty = { ...binding, artifacts: { ...binding.artifacts, append: () => ({ status: "conflict", version: 0 }) } };
		service = install(faulty, { autoCompress: true }); await service.compress(); assert.equal(summaryRequests(f).length, 1);
		assert.throws(() => service.configure({ compressionMaxOutputTokens: 128 }), /storage|conflict/); assert.throws(() => service.cancelCompression(), /storage|conflict/); await assert.rejects(service.compress(), /storage|conflict/);
		assert.equal(summaryRequests(f).length, 1); await assert.rejects(service.status(), /storage|conflict/);
	} finally { service?.dispose(); await f.close(); }
});
