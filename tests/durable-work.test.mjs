import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite } from "../index.ts";
import { activate, deferred, fixture, turns, smallConfig, SUMMARY } from "./helpers/pakka-fixture.mjs";
const config = { ...smallConfig, autoCompress: true };

test("a fixed compression plan commits before provider dispatch", async () => {
	const entered = deferred(),
		gate = deferred(),
		dispatch = deferred();
	const f = await fixture("durable-plan-preparation", (payload) => {
		if (payload.model.endsWith("-summary")) {
			dispatch.resolve();
			return { text: SUMMARY };
		}
		return { text: "MAIN" };
	});
	let service, pending;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		const wrapped = Object.freeze({
			...binding,
			createJob(basis, spec) {
				const job = binding.createJob(basis, spec);
				return Object.freeze({
					...job,
					async prepare() {
						await job.prepare();
						entered.resolve();
						await gate.promise;
					},
				});
			},
		});
		service = createDynamite(wrapped, { config });
		pending = service.compress();
		await Promise.race([
			entered.promise,
			dispatch.promise.then(() => {
				throw new Error("provider dispatched before prepared plan confirmation");
			}),
			pending.then(() => {
				throw new Error("compression finished without prepared plan confirmation");
			}),
		]);
		const [work] = binding.pendingWork();
		assert.equal(work.stage, "planned");
		assert.equal(work.metadata.schema, "dynamite.compression-work.v1");
		assert.deepEqual(work.metadata.config, service.config());
		assert.deepEqual(work.metadata.scope.targetEntryIds, work.targetEntryIds);
		assert.ok(Number.isSafeInteger(work.metadata.scope.inputBlockId));
		assert.equal("basis" in work.metadata.scope, false);
		assert.equal("targetMessages" in work.metadata.scope, false);
		assert.equal(f.requests.filter((p) => p.model.endsWith("-summary")).length, 0);
		gate.resolve();
		await pending;
		assert.equal(binding.pendingWork().length, 0);
		assert.equal(f.requests.filter((p) => p.model.endsWith("-summary")).length, 1);
	} finally {
		gate.resolve();
		if (pending) await Promise.allSettled([pending]);
		service?.dispose();
		await f.close();
	}
});

test("a sealed split-stage job reopens with its user turns and no new HTTP", async () => {
	const f = await fixture("durable-split-adoption", payload => ({
		text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN",
	}));
	const options = { config: { ...smallConfig, autoCompress: false, applicationMode: "only-force-push" } };
	let service;
	try {
		let host = await f.start();
		await turns(host);
		let { binding } = activate(host);
		service = createDynamite({
			...binding, artifacts: {
				...binding.artifacts,
				append() { throw Error("controlled interruption before adoption"); },
			},
		}, options);
		await assert.rejects(service.delegateCompression({
			id: "split-recovery", tags: "#2-4", instructions: "Keep exact identifiers",
		}));
		const [saved] = binding.pendingWork();
		assert.equal(saved.stage, "resultStored");
		assert.equal(saved.metadata.schema, "dynamite.compression-work.v2");
		assert.equal(saved.hasSealedResult, true);
		const retained = saved.metadata.scope.change.preservedUserIds;
		assert.equal(retained.length, 1);
		const count = f.requests.length;
		const file = host.view().sessionFile;
		service.dispose();
		await host.dispose();

		host = await f.start({ reopenSessionFile: file });
		({ binding } = activate(host));
		service = createDynamite(binding, options);
		await service.recover();
		await service.recover();
		assert.equal(binding.pendingWork().length, 0);
		assert.equal((await service.flush()).ok, true);
		const [receipt] = await service.changes();
		assert.equal(receipt.state, "applied");
		assert.deepEqual(receipt.preservedUserIds, retained);
		assert.equal(f.requests.length, count);
		assert.equal(f.requests.filter(p => p.model.endsWith("-summary")).length, 1);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("a sealed result resumes local Dynamite adoption with fixed input and no second HTTP", async () => {
	const f = await fixture("durable-local-adoption", (payload) => ({
		text: payload.model.endsWith("-summary") ? SUMMARY : "MAIN",
	}));
	let service;
	try {
		let host = await f.start();
		await turns(host);
		let { binding } = activate(host);
		const dropped = Object.freeze({
			...binding,
			artifacts: Object.freeze({
				...binding.artifacts,
				append() {
					throw new Error("controlled stop before artifact commit");
				},
			}),
		});
		service = createDynamite(dropped, { config });
		await service.compress();
		const saved = binding.pendingWork();
		assert.equal(saved.length, 1);
		assert.equal(saved[0].stage, "resultStored");
		assert.equal(saved[0].hasSealedResult, true);
		const requests = f.requests.length,
			file = host.view().sessionFile;
		service.dispose();
		await host.dispose();
		host = await f.start({ reopenSessionFile: file });
		({ binding } = activate(host));
		service = createDynamite(binding, { config });
		await service.recover();
		assert.equal(f.requests.length, requests);
		assert.equal(binding.pendingWork().length, 0);
		const artifacts = binding.readFrame().artifacts.records;
		assert.equal(artifacts.filter((r) => r.type === "block").length, 1);
		assert.equal(artifacts.filter((r) => r.type === "run").length, 1);
		await service.recover();
		assert.equal(f.requests.length, requests);
		assert.equal(binding.readFrame().artifacts.records.filter((r) => r.type === "block").length, 1);
	} finally {
		service?.dispose();
		await f.close();
	}
});
