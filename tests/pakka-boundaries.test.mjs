import assert from "node:assert/strict";
import { test } from "node:test";
import { seedNativeHistory } from "./helpers/durable-seed.mjs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { createDynamite } from "../index.ts";
import { activate, fixture, turns, raw, SUMMARY, smallConfig, wireText } from "./helpers/pakka-fixture.mjs";
const install = (binding, config = {}, extra = {}) =>
	createDynamite(binding, { config: { ...smallConfig, ...config }, ...extra });
const summaryRequests = (f) => f.requests.filter((p) => p.model.endsWith("-summary"));
async function next(host, user, key) {
	await user.submit({ key, text: key });
	await host.waitForIdle();
	assert.equal(host.view().phase, "ready", host.view().lastError);
}

test("system and context edits align included/excluded bash without raw renumbering or execution", async () => {
	const f = await fixture("mixed-history");
	let service;
	try {
		const initial = await f.start();
		await turns(initial, 1);
		const file = initial.view().sessionFile,
			conversationId = initial.view().conversationId;
		await initial.dispose();
		const sentinel = join(f.cwd, "executed.txt");
		const records = await seedNativeHistory(file, conversationId, [
			// Native Durable model accepts pi-ai Message, not legacy coding-agent
			// bashExecution. Keep execution metadata in data and its immutable
			// rendered contribution in model; excluded execution contributes none.
			{
				kind: "fixture.included",
				data: {
					role: "bashExecution",
					command: `echo DANGEROUS > "${sentinel}"`,
					output: "INCLUDED-OUTPUT",
					cancelled: true,
					truncated: true,
					fullOutputPath: "OUTPUT-PATH",
					exitCode: 7,
					timestamp: 3,
				},
				model: [
					{
						role: "user",
						content: `Ran \`echo DANGEROUS > "${sentinel}"\`\nINCLUDED-OUTPUT\nOUTPUT-PATH`,
						timestamp: 3,
					},
				],
			},
			{
				kind: "fixture.excluded",
				data: {
					role: "bashExecution",
					command: "EXCLUDED-COMMAND",
					output: "EXCLUDED-OUTPUT",
					cancelled: false,
					truncated: false,
					excludeFromContext: true,
					exitCode: 0,
					timestamp: 4,
				},
				model: [],
			},
			{
				kind: "fixture.system",
				model: [{ role: "system", content: "MID-SYSTEM", timestamp: 5 }],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "RAW-EDITED", timestamp: 6 }],
			},
			(previous) => ({
				kind: "fixture.edit",
				edits: [
					{
						target: previous[3].id,
						action: "replace",
						messages: [{ role: "user", content: "EFFECTIVE-EDITED", timestamp: 6 }],
					},
				],
			}),
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-ONE", timestamp: 7 }],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-TWO", timestamp: 8 }],
			},
		]);
		const originalIncluded = records[0],
			originalExcluded = records[1];
		const included = String(originalIncluded.id),
			excluded = String(originalExcluded.id);
		const host = await f.start({ reopenSessionFile: file }),
			{ binding } = activate(host);
		service = install(binding);
		const user = host.connect("mixed-ui", ["input.submit"]);
		await next(host, user, "NUMBER-MIXED");
		assert.match(wireText(f.requests.at(-1)), /\[#3\] \[prev assistant: #2\] Ran `echo DANGEROUS/);
		assert.match(wireText(f.requests.at(-1)), /\[#4\] EFFECTIVE-EDITED/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /RAW-EDITED|EXCLUDED-OUTPUT/);
		const before = await raw(host);
		await service.reduce("#3,#4");
		await service.flush();
		assert.equal(await raw(host), before);
		await next(host, user, "REDUCE-MIXED");
		assert.match(wireText(f.requests.at(-1)), /\[#3 omitted\]/);
		assert.match(wireText(f.requests.at(-1)), /\[#4 omitted\]/);
		assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/);
		assert.match(wireText(f.requests.at(-1)), /MID-SYSTEM/);
		assert.doesNotMatch(
			wireText(f.requests.at(-1)),
			/INCLUDED-OUTPUT|EFFECTIVE-EDITED|OUTPUT-PATH|DANGEROUS/,
		);
		assert.deepEqual(
			binding.readFrame().entries.find((entry) => entry.id === included).raw,
			originalIncluded,
		);
		assert.deepEqual(
			binding.readFrame().entries.find((entry) => entry.id === excluded).raw,
			originalExcluded,
		);
		assert.equal((await raw(host)).startsWith(before), true);
		await assert.rejects(access(sentinel), /ENOENT/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("result-only reduction retains the native pair; the final mark folds even a small call", async () => {
	let first = true;
	const f = await fixture("native-pair", () =>
		first ? ((first = false), { tool: "native", args: { path: "EXACT-PATH" } }) : { text: "MAIN-ANSWER" },
	);
	let service;
	try {
		const host = await f.start({
			tools: [
				{
					name: "native",
					description: "native fixture",
					parameters: {
						type: "object",
						properties: { path: { type: "string" } },
					},
					execute: async () => "NATIVE-RAW-RESULT",
				},
			],
		});
		const user = await turns(host),
			{ binding } = activate(host);
		service = install(binding);
		const before = await raw(host);
		await service.reduce("#3");
		await service.flush();
		await next(host, user, "NATIVE-NEXT");
		const payload = f.requests.at(-1),
			call = payload.messages.find((m) => m.tool_calls)?.tool_calls[0];
		assert.deepEqual(
			{
				id: call.id,
				name: call.function.name,
				arguments: call.function.arguments,
			},
			{ id: "call-1", name: "native", arguments: '{"path":"EXACT-PATH"}' },
		);
		assert.equal(payload.messages.find((m) => m.role === "tool").tool_call_id, "call-1");
		assert.match(JSON.stringify(payload.tools), /native/);
		assert.match(wireText(payload), /\[#3 omitted\]/);
		assert.doesNotMatch(wireText(payload), /NATIVE-RAW-RESULT/);
		await service.reduce("#2");
		await service.flush();
		await next(host, user, "NATIVE-FOLDED");
		const folded = f.requests.at(-1);
		assert.match(wireText(folded), /completed tools #2/);
		assert.doesNotMatch(JSON.stringify(folded.messages), /EXACT-PATH|NATIVE-RAW-RESULT|call-1/);
		assert.match(JSON.stringify(folded.tools), /native/);
		assert.match(service.expand({tag:3}).text, /NATIVE-RAW-RESULT/);
		assert.equal((await raw(host)).startsWith(before), true);
		assert.match(before, /NATIVE-RAW-RESULT/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("automatic compression starts after a real projected request and is observable", async () => {
	const f = await fixture("automatic", (p) => ({
		text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(binding, {
			applicationMode: "automatic",
			forceThresholdPercentage: null,
			autoCompress: true,
			compressionMaxOutputTokens: 64,
		});
		await next(host, user, "AUTO-NEXT");
		await service.waitForCompression();
		assert.ok(summaryRequests(f).length > 0);
		assert.equal(binding.audit().length, summaryRequests(f).length);
		assert.equal(summaryRequests(f)[0].max_tokens, 64);
		assert.equal((await service.flush()).ok, true);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("model chain resolves ordered keys and explicit allowlisted session fallback", async () => {
	const f = await fixture("session-fallback", (p) => ({
		text: p.model.endsWith("-summary") ? "short" : SUMMARY,
	}));
	let service;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		service = install(binding, {
			autoCompress: true,
			compressionFallbackModels: ["host/fallback"],
			compressionFallbackToSessionModel: true,
			compressionMaxOutputTokens: 128,
		});
		const before = await raw(host);
		await service.compress();
		const auxiliary = f.requests.slice(4);
		assert.deepEqual(
			auxiliary.map((p) => p.model),
			["primary-summary", "fallback-summary", "main-local"],
		);
		assert.deepEqual(
			auxiliary.map((p) => p.max_tokens),
			[128, 128, 128],
		);
		assert.equal(await raw(host), before);
		service.configure({ compressionModel: "not-allowed" });
		await assert.rejects(service.compress(), /allowlisted/);
		assert.equal(f.requests.length, 7);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("failed windows reopen at their fixed targets and context rather than growing the plan", async () => {
	let recover = false;
	const f = await fixture("failed-reopen", (p) =>
		p.model.endsWith("-summary") ? (recover ? { text: SUMMARY } : { error: 503 }) : { text: "MAIN-ANSWER" },
	);
	let service;
	try {
		let host = await f.start();
		await turns(host);
		let { binding } = activate(host);
		service = install(binding, {
			autoCompress: true,
			compressionMaxWindowTokens: 1,
			compressionContextSteps: 2,
		});
		await service.compress();
		const initial = summaryRequests(f).map((p) => wireText(p)),
			file = host.view().sessionFile;
		assert.ok(initial.length > 1);
		const firstIds = binding
			.readFrame()
			.artifacts.records.filter((r) => r.type === "run")
			.map((r) => r.windowEntryIds);
		service.dispose();
		await host.dispose();
		recover = true;
		host = await f.start({ reopenSessionFile: file });
		({ binding } = activate(host));
		service = install(binding, {
			autoCompress: true,
			compressionMaxWindowTokens: 60000,
			compressionContextSteps: 2,
		});
		await service.compress();
		assert.deepEqual(
			summaryRequests(f)
				.slice(initial.length)
				.map((p) => wireText(p)),
			initial,
		);
		assert.deepEqual(
			binding
				.readFrame()
				.artifacts.records.filter((r) => r.type === "block")
				.map((r) => r.originalBlockIds),
			firstIds,
		);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("text reduction preserves repeated native non-text payloads", async () => {
	const f = await fixture("repeated-payload");
	let service;
	try {
		const initial = await f.start();
		await turns(initial, 1);
		const file = initial.view().sessionFile,
			conversationId = initial.view().conversationId;
		await initial.dispose();
		const image = {
			type: "image",
			data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
			mimeType: "image/gif",
		};
		const records = await seedNativeHistory(file, conversationId, [
			{
				kind: "fixture.image",
				model: [
					{
						role: "user",
						content: [{ type: "text", text: "REPEATED-RAW" }, image, { ...image }],
						timestamp: 5,
					},
				],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-ONE", timestamp: 6 }],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-TWO", timestamp: 7 }],
			},
		]);
		const host = await f.start({ reopenSessionFile: file }),
			{ binding } = activate(host);
		const observedPatches = [];
		// Passive observation of the real public port; the original projector's
		// plan is returned unchanged for the real native gate and HTTP dispatch.
		const observedBinding = Object.freeze({
			...binding,
			installProjector(projector) {
				return binding.installProjector(async (frame, signal) => {
					const plan = await projector(frame, signal);
					if (plan.status === "apply") observedPatches.push(...structuredClone(plan.patches ?? []));
					return plan;
				});
			},
		});
		service = install(observedBinding);
		await service.reduce("#3");
		await service.flush();
		await next(host, host.connect("image-ui", ["input.submit"]), "IMAGE-NEXT");
		const patch = observedPatches.find(
			(p) => p.sourceEntryId === String(records[0].id) && p.messageIndex === 0,
		);
		assert.ok(
			patch && Array.isArray(patch.content),
			"Native image source must have a real text-only render patch",
		);
		assert.deepEqual(
			patch.content.filter((p) => p.type === "image"),
			[image, image],
		);
		const wire = wireText(f.requests.at(-1));
		assert.match(wire, /\[#3 omitted\]/);
		assert.doesNotMatch(wire, /REPEATED-RAW/);
		// The host's text-only model intentionally downgrades consecutive images
		// to one placeholder. This is NOT evidence of base64 vision transport.
		assert.match(wire, /\(image omitted: model does not support images\)/);
		assert.doesNotMatch(wire, /R0lGOD/);
		assert.deepEqual(binding.readFrame().entries.find((e) => e.id === String(records[0].id)).raw, records[0]);
		assert.match(await raw(host), /REPEATED-RAW/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("malformed persisted strategy records fail closed before any provider request", async () => {
	const f = await fixture("invalid-records");
	let service;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host),
			frame = binding.readFrame();
		assert.equal(
			(
				await binding.artifacts.append(frame.basis, {
					expectedVersion: frame.artifacts.version,
					records: [{ type: "block", blockId: "forged" }],
				})
			).status,
			"committed",
		);
		const before = f.requests.length;
		service = install(binding, { autoCompress: true });
		await service.compress();
		await assert.rejects(service.status(), /record|invalid|storage/i);
		// Preserve the baseline effect boundary: the next main request must fail
		// during projection, before either primary or summary provider dispatch.
		await host.connect("invalid-ui", ["input.submit"]).submit({
			key: "INVALID-NEXT",
			text: "INVALID-NEXT",
		});
		await host.waitForIdle();
		assert.equal(host.view().phase, "failed");
		assert.match(host.view().lastError ?? "", /record|invalid|storage/i);
		assert.equal(f.requests.length, before);
		assert.equal(summaryRequests(f).length, 0);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("automatic unavailable model notification cannot escape the request callback", async () => {
	const f = await fixture("observer");
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(
			binding,
			{ autoCompress: true, compressionModel: "not-allowed" },
			{
				notify: () => {
					throw new Error("OBSERVER-FAILURE");
				},
			},
		);
		await next(host, user, "OBSERVER-NEXT");
		await new Promise((r) => setImmediate(r));
		assert.equal(summaryRequests(f).length, 0);
		assert.match(wireText(f.requests.at(-1)), /\[#1\] SOURCE-1/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("known artifact conflict latch survives configuration and cancellation without inference replay", async () => {
	const f = await fixture("conflict", (p) => ({
		text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		const faulty = {
			...binding,
			artifacts: {
				...binding.artifacts,
				append: () => ({ status: "conflict", version: 0 }),
			},
		};
		service = install(faulty, { autoCompress: true });
		await service.compress();
		assert.equal(summaryRequests(f).length, 1);
		assert.throws(() => service.configure({ compressionMaxOutputTokens: 128 }), /storage|conflict/);
		assert.throws(() => service.cancelCompression(), /storage|conflict/);
		await assert.rejects(service.compress(), /storage|conflict/);
		assert.equal(summaryRequests(f).length, 1);
		await assert.rejects(service.status(), /storage|conflict/);
	} finally {
		service?.dispose();
		await f.close();
	}
});
