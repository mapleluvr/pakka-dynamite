import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite } from "../index.ts";
import { activate, deferred, fixture, turns, smallConfig } from "./helpers/pakka-fixture.mjs";

test("artifact append awaits the actual SQLite commit before reporting accepted work", async () => {
	const f = await fixture("async-native-commit"),
		gate = deferred(),
		entered = deferred();
	let service, physical;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		const adapted = Object.freeze({
			...binding,
			artifacts: Object.freeze({
				...binding.artifacts,
				append(scope, batch) {
					entered.resolve();
					physical = gate.promise.then(() => binding.artifacts.append(scope, batch));
					void physical.catch(() => {});
					return physical;
				},
			}),
		});
		service = createDynamite(adapted, { config: smallConfig });
		let settled = false;
		const pending = service.reduce("#1");
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await entered.promise;
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(settled, false, "acceptance waits for the real commit receipt");
		assert.equal(binding.readFrame().artifacts.version, 0);
		gate.resolve();
		assert.equal((await pending).accepted.length, 1);
		assert.equal(binding.readFrame().artifacts.version, 1);
		assert.equal(host.view().phase, "ready");
	} finally {
		gate.resolve();
		if (physical) await Promise.allSettled([physical]);
		service?.dispose();
		await f.close();
	}
});
