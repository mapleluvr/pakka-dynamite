import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite } from "../index.ts";
import { activate, fixture, turns, smallConfig, SUMMARY } from "./helpers/pakka-fixture.mjs";

for (const queryable of [true,false]) test("a failed attempt resumes the saved fallback exactly once " +
	(queryable ? "after confirming its transaction" : "after reopening when receipt lookup is unavailable"), async () => {
	const f = await fixture("durable-fallback-checkpoint", (payload) => ({
		text:
			payload.model === "primary-summary" ? "NO" : payload.model === "fallback-summary" ? SUMMARY : "MAIN",
	}));
	const config = {
		...smallConfig,
		autoCompress: true,
		compressionFallbackModels: ["fallback"],
	};
	let service;
	try {
		let host = await f.start();
		await turns(host);
		let { binding } = activate(host);
		const stopped = Object.freeze({
			...binding,
			artifacts: Object.freeze({
				...binding.artifacts,
				receipt(scope,id) {
					if (!queryable) throw new Error("controlled interruption until reopen");
					return binding.artifacts.receipt(scope,id);
				},
				async append(scope, batch) {
					const receipt = await binding.artifacts.append(scope, batch);
					if (batch.records.some((r) => r.type === "run" && r.outcome === "rejected"))
						throw new Error("controlled stop after confirmed checkpoint commit");
					return receipt;
				},
			}),
		});
		service = createDynamite(stopped, { config });
		await service.compress();
		const [work] = binding.pendingWork();
		assert.equal(f.requests.filter((p) => p.model === "primary-summary").length, 1);
		assert.equal(f.requests.filter((p) => p.model === "fallback-summary").length, queryable ? 1 : 0);
		if (queryable) assert.equal(work, undefined);
		else {
			assert.ok(work, "remaining fallback is still the original durable work");
			assert.equal(work.stage, "ready");
			assert.equal(work.budget.reserved, 1);
			assert.equal(work.budget.maxCalls, 2);
			assert.equal(work.checkpoint.nextAttemptIndex, 1);
		}
		const file = host.view().sessionFile;
		service.dispose();
		await host.dispose();
		host = await f.start({ reopenSessionFile: file });
		({ binding } = activate(host));
		service = createDynamite(binding, { config });
		await service.recover();
		assert.equal(f.requests.filter((p) => p.model === "primary-summary").length, 1);
		assert.equal(f.requests.filter((p) => p.model === "fallback-summary").length, 1);
		assert.equal(binding.pendingWork().length, 0);
		assert.equal(binding.audit().length, 2);
		assert.equal(binding.readFrame().artifacts.records.filter((r) => r.type === "block").length, 1);
	} finally {
		service?.dispose();
		await f.close();
	}
});
