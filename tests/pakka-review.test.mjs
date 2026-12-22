import { test } from "node:test";
import assert from "node:assert/strict";
import { createDynamite } from "../index.ts";

for (const committed of [true, false])
	test(`multiple ${committed ? "committed source" : "candidate context"} blocks rebuild in source order on the next wire`, async () => {
		const f = await fixture("rebuilt-source-order-" + committed, (payload) => ({ text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN" }));
		let service;
		try {
			const host = await f.start(), user = await turns(host, committed ? 5 : 4), { owner, binding } = activate(host);
			service = createDynamite(binding, { config: { ...smallConfig, applicationMode: "automatic", forceThresholdPercentage: null, autoCompress: true, compressionMaxWindowTokens: 10, compressionContextSteps: committed ? 0 : 2 } });
			await service.compress();
			const original = binding.readFrame().artifacts.records.filter(record => record.type === "block");
			assert.equal(original.length, committed ? 4 : 3);
			if (committed) assert.equal((await service.flush()).ok, true);
			service.configure({ autoCompress: false });
			const edited = committed ? original[0].originalBlockIds[0] : original[1].contextEntryIds[0];
			assert.equal((await owner.commit(owner.capture(), { type: "edit", targetId: edited, text: "EDITED-EARLY-SOURCE" })).status, "committed");
			service.configure({ autoCompress: true }); await service.compress();
			assert.equal((await service.flush()).ok, true);
			assert.equal((await service.status()).blocks.count, committed ? 4 : 3);
			const records = binding.readFrame().artifacts.records;
			assert.deepEqual(records.filter(record => record.type === "block").slice(0, original.length), original, "raw records and stable IDs remain intact");
			service.configure({ autoCompress: false });
			const before = f.requests.length;
			await user.submit({ key: "rebuilt-next", text: "NEXT" }); await host.waitForIdle();
			assert.equal(host.view().phase, "ready", host.view().lastError);
			assert.equal(f.requests.length, before + 1, "the next main request reaches the real provider");
			assert.deepEqual([...wireText(f.requests.at(-1)).matchAll(/\[Compaction:(\d+)\]/g)].map(match => Number(match[1])), committed ? [5, 2, 3, 4] : [4, 5, 3]);
		} finally { service?.dispose(); await f.close(); }
	});
import { fixture, turns, activate, smallConfig, SUMMARY, wireText } from "./helpers/pakka-fixture.mjs";

test("invalid committed coverage retires and permits a new valid prefix", async () => {
	const f = await fixture("stale-coverage", (payload) => ({
		text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start();
		const user = await turns(host);
		const { owner, binding } = activate(host);
		service = createDynamite(binding, { config: { ...smallConfig, applicationMode: "automatic", forceThresholdPercentage: null, autoCompress: true } });
		await service.compress();
		assert.equal((await service.flush()).ok, true);
		const first = binding.readFrame().artifacts.records.find((record) => record.type === "block");
		assert.ok(first);
		assert.equal(
			(await owner.commit(owner.capture(), { type: "edit", targetId: first.originalBlockIds[0], text: "EDITED-SOURCE" })).status,
			"committed",
		);
		service.configure({ autoCompress: false });
		await user.submit({ key: "growth", text: "GROWTH" });
		await host.waitForIdle();
		const reduction = await service.reduce("#1");
		assert.equal(reduction.accepted.length, 1);
		service.configure({ autoCompress: true });
		await service.compress();
		assert.equal((await service.flush()).ok, true);
		assert.equal((await service.status()).blocks.count, 1);
		service.configure({ autoCompress: false });
		await user.submit({ key: "next", text: "NEXT" });
		await host.waitForIdle();
		const payload = wireText(f.requests.at(-1));
		assert.match(payload, /\[Compaction:2\]/);
		assert.doesNotMatch(payload, /EDITED-SOURCE/);
		assert.equal(host.view().phase, "ready");
	} finally {
		service?.dispose();
		await f.close();
	}
});


test("invalid candidate context coverage is retired before recompression", async () => {
	const f = await fixture("stale-candidate-context", (payload) => ({
		text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start();
		const user = await turns(host, 4);
		const { owner, binding } = activate(host);
		service = createDynamite(binding, {
			config: { ...smallConfig, autoCompress: true, compressionMaxWindowTokens: 10, compressionContextSteps: 2 },
		});
		await service.compress();
		const candidate = binding.readFrame().artifacts.records.find(
			(record) => record.type === "block" && record.contextEntryIds?.length,
		);
		assert.ok(candidate, "the candidate must carry previous-context provenance");
		const editedContextId = candidate.contextEntryIds[0];
		const before = f.requests.length;
		service.configure({ autoCompress: false });
		assert.equal(
			(await owner.commit(owner.capture(), { type: "edit", targetId: editedContextId, text: "EDITED-CONTEXT" })).status,
			"committed",
		);
		service.configure({ autoCompress: true });
		await service.compress();
		const retryRequests = f.requests.slice(before).filter((payload) => payload.model.endsWith("-summary"));
		assert.ok(retryRequests.length > 0, "an invalidated candidate must be recompressed");
		assert.ok(retryRequests.some((payload) => /EDITED-CONTEXT/.test(wireText(payload))));
		assert.equal(host.view().phase, "ready");
		await user.submit({ key: "candidate-tail", text: "CANDIDATE-TAIL" });
		await host.waitForIdle();
		assert.equal(host.view().phase, "ready", host.view().lastError);
	} finally {
		service?.dispose();
		await f.close();
	}
});
for (const fallback of [false, true])
	test(`incomplete SSE summaries ${fallback ? "use ordered fallback" : "exhaust without a block"}`, async () => {
		const f = await fixture("length-" + fallback, (payload) => ({
			text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN",
			finishReason: payload.model === "primary-summary" ? "length" : "stop",
		}));
		let service;
		try {
			const host = await f.start();
			await turns(host);
			const { binding } = activate(host);
			service = createDynamite(binding, {
				config: {
					...smallConfig,
					applicationMode: "automatic",
					forceThresholdPercentage: null,
					autoCompress: true,
					compressionAttemptsPerModel: 2,
					compressionMaxOutputTokens: 64,
					compressionFallbackModels: fallback ? ["fallback"] : [],
				},
			});
			await service.compress();
			const attempts = f.requests.filter((payload) => payload.model.endsWith("-summary"));
			assert.deepEqual(
				attempts.map((payload) => payload.model),
				fallback ? ["primary-summary", "primary-summary", "fallback-summary"] : ["primary-summary", "primary-summary"],
			);
			for (const payload of attempts) {
				assert.equal(payload.max_tokens, 64);
				assert.equal(wireText(payload), wireText(attempts[0]));
			}
			const audit = binding.audit();
			for (const failed of audit.slice(0, 2)) {
				assert.equal(failed.status, "failed");
				assert.match(failed.reason, /length|incomplete/i);
				assert.equal(failed.usageStatus, "known");
				assert.equal(failed.usage.output, 12);
			}
			const records = binding.readFrame().artifacts.records;
			assert.deepEqual(
				records.filter((record) => record.type === "run").map((record) => record.outcome),
				fallback ? ["failed", "failed", "accepted"] : ["failed", "failed"],
			);
			assert.equal(records.filter((record) => record.type === "block").length, fallback ? 1 : 0);
			assert.equal((await service.flush()).ok, fallback);
		} finally {
			service?.dispose();
			await f.close();
		}
	});

for (const reported of [false, true])
	test(`successful SSE usage is ${reported ? "reported when measured" : "unknown when absent"} in audit and service`, async () => {
		const f = await fixture("usage-" + reported, (payload) => ({
			text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN",
			...(payload.model.endsWith("-summary") && !reported ? { usage: null } : {}),
		}));
		let service;
		try {
			const host = await f.start();
			await turns(host);
			const { binding } = activate(host);
			service = createDynamite(binding, { config: { ...smallConfig, applicationMode: "automatic", forceThresholdPercentage: null, autoCompress: true } });
			await service.compress();
			const audit = binding.audit()[0];
			assert.equal(audit.status, "completed");
			assert.equal(audit.usageStatus, reported ? "known" : "unknown");
			assert.equal(audit.usage?.output, reported ? 12 : undefined);
			const run = binding.readFrame().artifacts.records.find((record) => record.type === "run");
			assert.equal(run.usageStatus, reported ? "reported" : "unknown");
			assert.equal(run.usage.output, reported ? 12 : 0);
			assert.equal((await service.status()).lastRun.usageStatus, reported ? "reported" : "unknown");
			if (!reported) assert.match(await service.info(), /unknown usage.*lower bounds/);
		} finally {
			service?.dispose();
			await f.close();
		}
	});
