import assert from "node:assert/strict";
import { test } from "node:test";
import { readConversationText } from "./helpers/native-storage.mjs";

import { createDynamite } from "../index.ts";
import { fixture, install, next, seed, wireText } from "./helpers/durable-fixture.mjs";
import { seedNativeHistory } from "./helpers/durable-seed.mjs";

test("Durable head checkpoint and multi-message contribution retain per-entry ordinals and original provenance", async () => {
	const f = await fixture("head-multiple");
	try {
		let host = await f.start();
		const user = host.connect("source-user", ["input.submit"]);
		await next(host, user, "BEFORE-HEAD");
		const file = host.view().sessionFile,
			conversationId = host.view().conversationId;
		await host.dispose();
		const records = await seedNativeHistory(file, conversationId, [
			{
				kind: "fixture.checkpoint",
				head: "self",
				model: [
					{ role: "system", content: "LEADING-SYSTEM-NATIVE", timestamp: 1 },
					{ role: "user", content: "NATIVE-CHECKPOINT", timestamp: 1 },
				],
			},
			{
				kind: "fixture.multiple",
				model: [
					{ role: "user", content: "GROUP-FIRST", timestamp: 2 },
					{ role: "user", content: "GROUP-SECOND", timestamp: 3 },
				],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-ONE", timestamp: 4 }],
			},
			{
				kind: "fixture.user",
				model: [{ role: "user", content: "TAIL-TWO", timestamp: 5 }],
			},
		]);
		host = await f.start({ reopenSessionFile: file });
		const { binding, service } = install(f),
			operator = host.connect("reopened-user", ["input.submit"]);
		const frame = binding.readFrame();
		assert.equal(frame.entries.find((entry) => entry.id === String(records[1].id)).raw.model.length, 2);
		assert.ok(
			frame.projection.some(
				(entry) => entry.sourceEntryId === String(records[0].id) && entry.boundary !== null,
			),
		);
		await next(host, operator, "HEAD-NEXT");
		const wire = wireText(f.requests.at(-1));
		assert.match(wire, /LEADING-SYSTEM-NATIVE/);
		assert.match(wire, /NATIVE-CHECKPOINT/);
		assert.doesNotMatch(wire, /BEFORE-HEAD|\[#\d+\] NATIVE-CHECKPOINT/);
		// The two numbered entries before the native head retain #1/#2 in
		// file history. Navigation changes visibility, not source ordinals.
		const first = wire.match(/\[#(\d+)\] GROUP-FIRST/),
			second = wire.match(/\[#(\d+)\] GROUP-SECOND/);
		assert.ok(first && second);
		assert.equal(first[1], "3");
		assert.equal(second[1], "3");
		assert.deepEqual(
			(await service.reduce("#" + first[1])).accepted.map((item) => item.label),
			["#" + first[1]],
		);
		assert.equal((await service.flush()).ok, true);
		await next(host, operator, "HEAD-REDUCED");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /BEFORE-HEAD|GROUP-FIRST|GROUP-SECOND/);
		assert.deepEqual(
			binding.readFrame().entries.find((entry) => entry.id === String(records[1].id)).raw,
			records[1],
		);
	} finally {
		await f.close();
	}
});

// A missing raw-entry mapping must fail on the real next provider request,
// not pass merely because both tarballs compile against the same version.
test("installed Dynamite numbers Durable messages without changing raw history", async () => {
	const f = await fixture("numbering");
	try {
		const host = await f.start();
		const user = await seed(host);
		const { binding } = install(f);
		const before = await readConversationText(host.view().sessionFile, host.view().conversationId);

		const frame = binding.readFrame();
		assert.ok(frame.entries.some((entry) => entry.type === "pi.user"));
		assert.ok(frame.projection.some((entry) => wireText({ messages: entry.messages }).includes("SOURCE-1")));
		await next(host, user, "NUMBERED-NEXT");
		assert.match(wireText(f.requests.at(-1)), /\[#1\] SOURCE-1/);
		assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/);
		assert.ok(
			(await readConversationText(host.view().sessionFile, host.view().conversationId)).startsWith(before),
		);
		assert.doesNotMatch(
			await readConversationText(host.view().sessionFile, host.view().conversationId),
			/\[#1\]/,
		);
	} finally {
		await f.close();
	}
});

test("installed Dynamite reduce and flush omit the checked source only on wire", async () => {
	const f = await fixture("reduce");
	try {
		const host = await f.start();
		const user = await seed(host);
		const { service } = install(f);
		const before = await readConversationText(host.view().sessionFile, host.view().conversationId);

		const result = await service.reduce("#1");
		assert.deepEqual(
			result.accepted.map((item) => item.label),
			["#1"],
		);
		assert.equal((await service.flush()).ok, true);
		assert.equal(await readConversationText(host.view().sessionFile, host.view().conversationId), before);

		await next(host, user, "REDUCED-NEXT");
		assert.match(wireText(f.requests.at(-1)), /\[#1 omitted\]/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /SOURCE-1/);
		assert.match(wireText(f.requests.at(-1)), /SOURCE-2/);
		assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/);
		assert.match(await readConversationText(host.view().sessionFile, host.view().conversationId), /SOURCE-1/);
	} finally {
		await f.close();
	}
});

for (const cap of [64, 128]) {
	test(`installed Dynamite compression dispatches cap ${cap} and adopts a source-bound summary`, async () => {
		const f = await fixture("compression-" + cap);
		try {
			const host = await f.start();
			const user = await seed(host);
			const { binding, service } = install(f, {
				autoCompress: true,
				compressionMaxOutputTokens: cap,
			});
			const before = await readConversationText(host.view().sessionFile, host.view().conversationId);

			const sourceFrame = binding.readFrame();
			const [checkpoint, ...turns] = sourceFrame.projection;
			assert.equal(checkpoint.boundary, "system");
			assert.deepEqual(turns.map((entry) => entry.messages.map((m) => m.role)), [
				["user"], ["assistant"], ["user"], ["assistant"],
				["user"], ["assistant"], ["user"], ["assistant"],
			]);
			await service.compress();
			assert.deepEqual(
				f.requests
					.filter((request) => request.model === "summary-local")
					.map((request) => request.max_tokens),
				[cap],
			);
			assert.equal(await readConversationText(host.view().sessionFile, host.view().conversationId), before);

			assert.equal(binding.audit().length, 1);
			assert.equal((await service.flush()).ok, true);
			service.configure({ autoCompress: false });
			await next(host, user, "SUMMARY-NEXT");
			assert.match(wireText(f.requests.at(-1)), /Compaction:1/);
			assert.match(wireText(f.requests.at(-1)), /Preserve source decisions/);
			// Durable 1.12 starts with the system checkpoint. Three complete turns fit
			// between it and the protected tail; only those turns may be replaced.
			const block = binding.readFrame().artifacts.records.find((record) => record.type === "block");
			assert.deepEqual(block.originalBlockIds, turns.slice(0, 6).map((entry) => entry.sourceEntryId));
			const prompt = wireText(f.requests.find((request) => request.model === "summary-local"));
			for (const key of ["SOURCE-1", "SOURCE-2", "SOURCE-3"]) assert.ok(prompt.includes(key));
			assert.doesNotMatch(prompt, /LEADING-SYSTEM|SOURCE-4/);
			const sent = wireText(f.requests.at(-1));
			assert.match(sent, /LEADING-SYSTEM/);
			assert.match(sent, /SOURCE-4/);
			assert.doesNotMatch(sent, /SOURCE-1|SOURCE-2|SOURCE-3/);
			assert.match(
				await readConversationText(host.view().sessionFile, host.view().conversationId),
				/SOURCE-1|SOURCE-2|SOURCE-3/,
			);
		} finally {
			await f.close();
		}
	});
}

test("installed Dynamite reload and reopen rebuild reduction from records, not old scopes", async () => {
	const f = await fixture("reopen");
	try {
		let host = await f.start();
		let user = await seed(host);
		let { binding, service } = install(f);
		assert.deepEqual(
			(await service.reduce("#1")).accepted.map((item) => item.label),
			["#1"],
		);
		assert.equal((await service.flush()).ok, true);
		const old = binding.readFrame();
		const file = host.view().sessionFile;
		await host.reload();
		await next(host, user, "RELOADED");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /SOURCE-1/);
		service.dispose();
		await host.dispose();
		host = await f.start({ reopenSessionFile: file });
		({ binding, service } = install(f));
		assert.equal(binding.readFrame().sessionId, old.sessionId);
		assert.notEqual(binding.readFrame().leaseId, old.leaseId);
		assert.deepEqual(binding.readFrame().entries.slice(0, old.entries.length), old.entries);
		user = host.connect("reopened-user", ["input.submit"]);
		await next(host, user, "REOPENED");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /SOURCE-1/);
		assert.match(wireText(f.requests.at(-1)), /\[#1 omitted\]/);
		assert.equal(f.requests.filter((request) => request.model === "summary-local").length, 0);
	} finally {
		await f.close();
	}
});

test("installed Dynamite cannot acquire projection from artifact-only grants", async () => {
	const f = await fixture("permissions");
	try {
		const host = await f.start();
		const owner = host.connect("artifact-only", ["context_artifacts.write"]);
		owner.activateStrategy({
			id: "default-context-strategy",
			hooks: ["context_artifacts.write"],
		});
		assert.throws(() => createDynamite(owner.bindStrategy("default-context-strategy")), /real_context/);
		assert.equal(f.requests.length, 0);
		assert.throws(() => host.connect("outsider", []).bindStrategy("default-context-strategy"), /owner/);
	} finally {
		await f.close();
	}
});
