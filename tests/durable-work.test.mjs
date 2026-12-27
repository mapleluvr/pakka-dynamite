import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite } from "../index.ts";
import { activate, deferred, fixture, turns, smallConfig, SUMMARY } from "./helpers/pakka-fixture.mjs";
const config = { ...smallConfig, autoCompress: true };

for (const fault of ["conflict", "advanced", "lost-ack", "throw-after-commit", "foreign-ack", "unconfirmed", "quarantined-sibling"]) {
	test("sealed work: "+fault+" never repeats model effects", async () => {
		const f = await fixture("checked-commit-"+fault, payload=>({
			text:payload.model.endsWith("-summary") ? SUMMARY : "MAIN"
		}));
		let service;
		try {
			let host=await f.start();
			await turns(host);
			let {binding}=activate(host);
			const attempts=[];
			let committed;
			const wrapped={...binding,artifacts:{...binding.artifacts,
				async append(scope,batch) {
					attempts.push(structuredClone(batch));
					if (fault==="advanced" && attempts.length===1) {
						const frame=binding.readFrame();
						const other=await binding.artifacts.append(frame.basis,{
							expectedVersion:frame.artifacts.version,
							records:[{type:"reduce",id:"parallel",timestamp:new Date().toISOString(),
								atHostEntryId:frame.leafId,op:"queue",source:"user",
								targets:[{kind:"message",entryId:frame.projection.at(-1).sourceEntryId}]}]
						});
						assert.equal(other.status,"committed");
					}
					if (fault==="conflict" && attempts.length===1) return {status:"conflict",version:batch.expectedVersion};
					if (fault==="foreign-ack") return {status:"committed",version:batch.expectedVersion+1,transactionId:"unrelated"};
					if (fault==="unconfirmed" || fault==="quarantined-sibling") return {status:"unknown",reason:"no receipt"};
					committed=await binding.artifacts.append(scope,batch);
					if (fault==="lost-ack") return {status:"unknown",reason:"reply lost",transactionId:committed.transactionId};
					if (fault==="throw-after-commit") throw Error("reply lost");
					return committed;
				}
			}};
			service=createDynamite(wrapped,{config});
			await service.compress();
			const requests=f.requests.length,file=host.view().sessionFile;
			assert.equal(attempts.length,["advanced","conflict"].includes(fault) ? 2 : 1);
			assert.equal(f.requests.filter(p=>p.model.endsWith("-summary")).length,1);
			if (fault==="advanced") assert.equal(attempts[1].expectedVersion,attempts[0].expectedVersion+1);
			if (fault==="conflict" || fault==="advanced") {
				assert.deepEqual(attempts[0].attemptIds,attempts[1].attemptIds);
				assert.deepEqual(attempts[0].records,attempts[1].records);
				assert.deepEqual(attempts[0].checkpoint,attempts[1].checkpoint);
			}
			if (fault==="foreign-ack" || fault==="unconfirmed" || fault==="quarantined-sibling") {
				assert.equal(binding.pendingWork().length,1);
				await assert.rejects(service.status(), /storage|receipt/);
				if (fault==="unconfirmed" || fault==="foreign-ack") {
					const users=service.workingHistory({view:"users"});
					assert.match(users.users[0].text,/SOURCE/);
					assert.match(service.expand({tag:users.users[0].tag}).text,/SOURCE/);
					assert(service.search({query:"SOURCE",mode:"exact"}).hits.length>0);
					await assert.rejects(service.flush(), /storage|receipt/);
					assert.equal(attempts.length,1);
					assert.equal(f.requests.length,requests);
					return;
				}
			} else {
				assert.equal(committed.transactionId,attempts.at(-1).transactionId);
				await service.status();
				assert.equal(binding.pendingWork().length,0);
			}
			service.dispose();await host.dispose();
			host=await f.start({reopenSessionFile:file});
			({binding}=activate(host));
			if(fault==="quarantined-sibling") {
				const unknown={...binding.pendingWork()[0],jobId:"unknown",targetEntryIds:["elsewhere"],stage:"quarantined",hasSealedResult:false};
				service=createDynamite({...binding,pendingWork:()=>[unknown,...binding.pendingWork()]},{config});
				await assert.rejects(service.recover(),/unconfirmed/);
			} else {
				service=createDynamite(binding,{config});
				await service.recover();
			}
			assert.equal(binding.pendingWork().length,0);
			assert.equal(f.requests.length,requests);
			const records=binding.readFrame().artifacts.records;
			assert.equal(records.filter(r=>r.type==="run").length,1);
			assert.equal(records.filter(r=>r.type==="block").length,1);
		} finally { service?.dispose(); await f.close(); }
	});
}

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

for (const mode of ["explicit","automatic","disabled"]) test("sealed adoption after reopen: "+mode+" never issues a second summary request", async () => {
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
		service = createDynamite(binding, { config: mode==="disabled" ? {...config,autoCompress:false} : config });
		if (mode==="explicit") await service.recover();
		else {
			// A sealed result blocks ordinary host frames. Bootstrap must use the work port.
			await assert.rejects(service.status(), /awaits local adoption/);
			assert.equal(binding.pendingWork().length,1,"a status read is not a recovery trigger");
			await service.recover({ automatic:true });
			assert.equal(f.requests.length,requests);
			if (mode==="disabled") {
				assert.equal(binding.pendingWork().length,1);
				return;
			}
		}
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
