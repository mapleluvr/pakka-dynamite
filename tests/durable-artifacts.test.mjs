import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture, install, seed, next, wireText, SUMMARY } from "./helpers/durable-fixture.mjs";

const SOURCE = /\\"sourceEntryId\\":\\"([^"\\]+)\\"/g;
function candidate(payload) {
	const ids = [...payload.messages.flatMap((m) => [...String(m.content).matchAll(SOURCE)].map((m) => m[1]))];
	assert.ok(ids.length, "real provider must receive host-labelled source entries");
	return {
		summary: SUMMARY,
		graphs: [
			{
				id: "g",
				title: "SIDE-CAR-GRAPH",
				nodes: [{ id: "n", label: "SIDE-CAR-NODE", sourceEntryIds: [ids.at(-1)] }],
				edges: [],
				annotations: [
					{
						nodeIds: ["n"],
						text: "SIDE-CAR-ANNOTATION: later outcome unverified",
						sourceEntryIds: [ids.at(-1)],
					},
				],
			},
		],
		clues: [{ text: "SIDE-CAR-CLUE", sourceEntryIds: [ids.at(-1)] }],
		unresolved: [],
	};
}
function reply(payload) {
	return payload.model === "summary-local"
		? {
				tools: [
					{
						id: "submit-call",
						name: "submit_compaction",
						arguments: candidate(payload),
					},
				],
			}
		: { text: "MAIN-ANSWER" };
}

test("tool production persists source-bound sidecars atomically, keeps them out of main HTTP, and retains them across reduce/reopen", async () => {
	const f = await fixture("tool-artifacts", reply);
	try {
		const host = await f.start();
		const user = await seed(host);
		const initialFile = host.view().sessionFile,
			initialRaw = await readFile(initialFile, "utf8");
		let { service, binding } = install(f, {
			autoCompress: true,
			compressionFormat: "tool",
			compressionMaxOutputTokens: 128,
		});
		await service.compress();
		const summaryRequests = f.requests.filter((r) => r.model === "summary-local");
		assert.equal(summaryRequests.length, 1);
		assert.equal(summaryRequests[0].tools?.[0]?.function?.name, "submit_compaction");
		assert.equal(summaryRequests[0].max_tokens, 128);
		const blocks = binding.readFrame().artifacts.records.filter((r) => r.type === "block");
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0].artifacts.graphs[0].title, "SIDE-CAR-GRAPH");
		const queriesBefore = f.requests.length,
			artifacts = await service.artifacts();
		assert.equal(f.requests.length, queriesBefore);
		assert.equal(artifacts.length, 1);
		assert.equal(artifacts[0].sourceStatus, "current");
		assert.deepEqual(artifacts[0].sourceEntryIds, blocks[0].originalBlockIds);
		assert.deepEqual(artifacts[0].sourceContentVersions, blocks[0].sourceContentVersions);
		assert.ok(Object.isFrozen(artifacts[0].artifacts.graphs[0].nodes));
		assert.throws(() => {
			artifacts[0].artifacts.clues[0].text = "changed";
		}, TypeError);
		service.configure({ autoCompress: false });
		assert.equal((await service.flush()).ok, true);
		await next(host, user, "MAIN-AFTER-TOOL-COMPACTION");
		const main = f.requests.at(-1);
		assert.match(wireText(main), /Compaction:1/);
		assert.equal(wireText(main).includes("SIDE-CAR-"), false);
		assert.equal((await readFile(initialFile, "utf8")).startsWith(initialRaw), true);
		const journal = binding.readFrame().artifacts;
		assert.equal(
			journal.records.some((r) => r.type === "run" && r.id === blocks[0].runId),
			true,
		);
		assert.equal(binding.audit().filter((a) => a.status === "completed").length, 1);
		assert.deepEqual((await service.artifacts())[0].artifacts, artifacts[0].artifacts);
		await service.reduce([{ kind: "block", blockId: 1 }]);
		assert.equal((await service.flush()).ok, true);
		await next(host, user, "MAIN-AFTER-REDUCE-TOOL-BLOCK");
		assert.equal(wireText(f.requests.at(-1)).includes("Compaction:1"), false);
		assert.deepEqual((await service.artifacts())[0].artifacts, artifacts[0].artifacts);
		service.dispose();
		await host.dispose();
		const reopened = await f.start({ reopenSessionFile: initialFile });
		({ service, binding } = install(f, { compressionFormat: "tool" }));
		assert.deepEqual((await service.artifacts())[0].artifacts, artifacts[0].artifacts);
		const after = reopened.connect("operator-reopen", ["input.submit"]);
		await next(reopened, after, "MAIN-AFTER-SIDECAR-REOPEN");
		assert.equal(wireText(f.requests.at(-1)).includes("SIDE-CAR-"), false);
		assert.equal(f.requests.filter((r) => r.model === "summary-local").length, 1);
		await writeFile(
			join(f.root, "tool-production.json"),
			JSON.stringify({ artifacts, journal, audit: binding.audit() }, null, 2),
		);
	} finally {
		await f.close();
	}
});

const deferred = () => {
	let resolve;
	const promise = new Promise((r) => {
		resolve = r;
	});
	return { promise, resolve };
};

for (const mode of ["revocation", "source-edit", "tail-growth"])
	test(`tool output during ${mode} follows source-job authority`, async () => {
		const entered = deferred(),
			release = deferred();
		const f = await fixture("tool-live-" + mode, async (payload) => {
			if (payload.model !== "summary-local") return { text: "MAIN" };
			const result = reply(payload);
			entered.resolve();
			await release.promise;
			return result;
		});
		try {
			const host = await f.start(),
				user = await seed(host);
			const { service, owner, binding } = install(f, {
				autoCompress: true,
				compressionFormat: "tool",
			});
			const frame = binding.readFrame(),
				source = frame.projection.find((e) => e.messages.some((m) => m.role === "assistant")).sourceEntryId;
			const pending = service.compress();
			await entered.promise;
			if (mode === "revocation") owner.deactivateStrategy(binding.id);
			if (mode === "source-edit")
				assert.equal(
					(
						await owner.commit(owner.capture(), {
							type: "edit",
							targetId: source,
							text: "EDITED-SOURCE",
						})
					).status,
					"committed",
				);
			if (mode === "tail-growth") await next(host, user, "ORDINARY-TAIL-GROWTH");
			release.resolve();
			await pending;
			assert.equal(host.view().phase, "ready", JSON.stringify(host.view()));
			assert.equal(f.requests.filter((r) => r.model === "summary-local").length, 1);
			if (mode === "revocation") {
				await assert.rejects(service.artifacts(), /inactive|lease|owner/);
				f.binding = undefined;
			} else {
				const artifacts = await service.artifacts();
				assert.equal(artifacts.length, mode === "tail-growth" ? 1 : 0);
				if (mode === "tail-growth") assert.equal(artifacts[0].sourceStatus, "current");
				else assert.equal(binding.audit()[0].status, "quarantined");
			}
		} finally {
			release.resolve();
			await f.close();
		}
	});

test("sidecar reads label edited source stale and preserve original artifact provenance", async () => {
	const f = await fixture("tool-stale-read", reply);
	try {
		const host = await f.start();
		await seed(host);
		const { service, owner } = install(f, {
			autoCompress: true,
			compressionFormat: "tool",
		});
		await service.compress();
		const before = await service.artifacts();
		const source = before[0].sourceEntryIds[0];
		assert.equal(
			(
				await owner.commit(owner.capture(), {
					type: "edit",
					targetId: source,
					text: "SOURCE-EDIT-AFTER-PRODUCTION",
				})
			).status,
			"committed",
		);
		const after = await service.artifacts();
		assert.equal(after[0].sourceStatus, "stale");
		assert.deepEqual(after[0].artifacts, before[0].artifacts);
		assert.deepEqual(after[0].sourceContentVersions, before[0].sourceContentVersions);
		assert.equal(f.requests.filter((r) => r.model === "summary-local").length, 1);
	} finally {
		await f.close();
	}
});

for (const mode of ["prose", "foreign-source", "duplicate-call", "truncated"])
	test(`real tool production rejects ${mode} without an active block`, async () => {
		const f = await fixture("tool-reject-" + mode, (payload) => {
			if (payload.model !== "summary-local") return { text: "MAIN" };
			if (mode === "prose") return { text: SUMMARY };
			const args = candidate(payload);
			if (mode === "foreign-source") args.clues[0].sourceEntryIds = ["foreign"];
			const tool = { id: "call", name: "submit_compaction", arguments: args };
			return {
				tools: mode === "duplicate-call" ? [tool, { ...tool, id: "call-two" }] : [tool],
				...(mode === "truncated" ? { finishReason: "length" } : {}),
			};
		});
		try {
			const host = await f.start();
			await seed(host);
			const { service, binding } = install(f, {
				autoCompress: true,
				compressionFormat: "tool",
			});
			await service.compress();
			assert.equal(f.requests.filter((r) => r.model === "summary-local").length, 1);
			assert.equal(
				binding.readFrame().artifacts.records.some((r) => r.type === "block"),
				false,
			);
			const run = binding.readFrame().artifacts.records.find((r) => r.type === "run");
			assert.ok(["failed", "rejected"].includes(run?.outcome));
			assert.ok(run.usage.output > 0);
		} finally {
			await f.close();
		}
	});
