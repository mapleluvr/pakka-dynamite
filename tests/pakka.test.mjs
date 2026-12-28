import assert from "node:assert/strict";
import { test } from "node:test";
import { blockSqliteWrites } from "./helpers/native-storage.mjs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as dynamite from "../index.ts";
import {
	activate,
	deferred,
	fixture,
	turns,
	raw,
	SUMMARY,
	smallConfig,
	wireText,
} from "./helpers/pakka-fixture.mjs";

function install(binding, config = {}, extra = {}) {
	assert.equal(
		typeof dynamite.createDynamite,
		"function",
		"Public package must install the governed default service",
	);
	return dynamite.createDynamite(binding, {
		config: { applicationMode: "automatic", forceThresholdPercentage: null, ...smallConfig, ...config },
		...extra,
	});
}
function tool(get) {
	assert.equal(
		typeof dynamite.createDynamiteTool,
		"function",
		"Public package must expose the scoped native tool adapter",
	);
	return dynamite.createDynamiteTool(get);
}
const summaryRequests = (f) => f.requests.filter((p) => p.model.endsWith("-summary"));
async function next(host, user, key) {
	await user.submit({ key, text: key });
	await host.waitForIdle();
	assert.equal(host.view().phase, "ready", host.view().lastError);
}

test("default service manual reduce and flush affects next payload but not raw history", async () => {
	const f = await fixture("manual");
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(binding);
		const before = await raw(host);
		assert.equal(service.config().autoCompress, false);
		assert.equal((await service.reduce("#1")).accepted[0].label, "#1");
		assert.equal((await service.status()).queue.count, 1);
		assert.equal((await service.flush()).ok, true);
		assert.equal(await raw(host), before);
		await next(host, user, "AFTER-FLUSH");
		assert.match(wireText(f.requests.at(-1)), /\[#1 omitted\]/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /SOURCE-1/);
		assert.match(wireText(f.requests.at(-1)), /\[#3\] \[prev assistant: #2\] SOURCE-2/);
		assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/);
		assert.equal((await raw(host)).startsWith(before), true);
		assert.doesNotMatch(await raw(host), /"type":"context_edit"|"type":"compaction"|omitted/);
		assert.match(await service.info(), /queue 0 item/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("request trigger re-reads its own artifact version and keeps protected tail", async () => {
	const f = await fixture("request-trigger");
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(binding, { threshold: { mode: "tokens", tokens: 1 } });
		await service.reduce("#1,#8");
		await next(host, user, "TRIGGER");
		assert.match(wireText(f.requests.at(-1)), /\[#1 omitted\]/);
		assert.doesNotMatch(wireText(f.requests.at(-1)), /\[#\d+\] MAIN-ANSWER/);
		assert.match(wireText(f.requests.at(-1)), /\[#9\] \[prev assistant: #8\] TRIGGER/);
		assert.equal((await service.status()).queue.count, 1);
		const { artifacts } = binding.readFrame();
		// Queue, apply, then bind the addresses of the four retained replies.
		assert.equal(artifacts.version, 3);
		assert.equal(artifacts.records.at(-1).type, "prefix");
		assert.equal(artifacts.records.at(-1).addresses.length, 4);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("default service cannot install under artifact-only ownership or a non-owner", async () => {
	const f = await fixture("ownership");
	try {
		const host = await f.start();
		const { owner, binding } = activate(host, ["context_artifacts.write"]);
		assert.throws(() => install(binding), /real_context/);
		assert.throws(() => host.connect("other", []).bindStrategy(binding.id), /owner/);
		assert.equal(f.requests.length, 0);
		owner.deactivateStrategy(binding.id);
		assert.throws(() => install(binding), /inactive|lease/);
	} finally {
		await f.close();
	}
});

for (const cap of [64, 128])
	test(`default compression cap ${cap} is consumed on wire and auxiliary history stays separate`, async () => {
		const f = await fixture("cap-" + cap, (p) => ({
			text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
		}));
		let service;
		try {
			const host = await f.start(),
				user = await turns(host),
				{ binding } = activate(host);
			service = install(binding, {
				autoCompress: true,
				compressionMaxOutputTokens: cap,
			});
			const before = await raw(host);
			await service.compress();
			assert.equal(await raw(host), before);
			assert.deepEqual(
				summaryRequests(f).map((p) => p.max_tokens),
				[cap],
			);
			assert.match(wireText(summaryRequests(f)[0]), /compression-target/);
			assert.match(wireText(summaryRequests(f)[0]), /## Goal/);
			assert.equal((await service.status()).blocks.count, 0);
			assert.equal((await service.flush()).ok, true);
			service.configure({ autoCompress: false });
			await next(host, user, "AFTER-SUMMARY");
			assert.match(wireText(f.requests.at(-1)), /\[Compaction:1\]/);
			// The initial checkpoint precedes the first user. Only the protected
			// turn remains verbatim alongside the summary and latest input.
			assert.match(wireText(f.requests.at(-1)), /SOURCE-4/);
			assert.match(wireText(f.requests.at(-1)), /LEADING-SYSTEM/);
			assert.doesNotMatch(wireText(f.requests.at(-1)), /SOURCE-1|SOURCE-2|SOURCE-3/);
			assert.equal(binding.audit().length, 1);
			assert.equal(binding.audit()[0].maxOutputTokens, cap);
			assert.equal(binding.audit()[0].usage.cost, null);
		} finally {
			service?.dispose();
			await f.close();
		}
	});

test("summary reduction omits checked range without resurrecting source", async () => {
	const f = await fixture("omit", (p) => ({
		text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(binding, { autoCompress: true });
		await service.compress();
		await service.flush();
		service.configure({ autoCompress: false });
		await service.reduce("Compaction:1");
		await service.flush();
		await next(host, user, "OMITTED-NEXT");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /Compaction:1|SOURCE-1|SOURCE-2|SOURCE-3|source decisions/);
		assert.match(wireText(f.requests.at(-1)), /SOURCE-4/);
		assert.match(await raw(host), /SOURCE-1/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("ordered fallback retains exact target and previous-context framing", async () => {
	let primary = 0;
	const notices = [];
	const f = await fixture("fallback", (p) =>
		p.model === "primary-summary"
			? ++primary === 1
				? { error: 503 }
				: { text: "short" }
			: { text: p.model === "fallback-summary" ? SUMMARY : "MAIN-ANSWER" },
	);
	let service;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		service = install(
			binding,
			{
				autoCompress: true,
				compressionAttemptsPerModel: 2,
				compressionFallbackModels: ["fallback"],
				compressionMaxWindowTokens: 1,
				compressionContextSteps: 2,
			},
			{ notify: (message) => notices.push(message) },
		);
		await service.compress();
		const calls = summaryRequests(f);
		assert.deepEqual(
			calls.slice(0, 3).map((p) => p.model),
			["primary-summary", "primary-summary", "fallback-summary"],
		);
		assert.equal(wireText(calls[0]), wireText(calls[1]));
		assert.equal(wireText(calls[1]), wireText(calls[2]));
		assert.ok(calls[3], JSON.stringify(notices));
		const framed = calls[3].messages.at(-1).content;
		assert.match(framed, /<previous-context.*context-only.*SOURCE-1.*<\/previous-context>/s);
		const target = framed.slice(framed.indexOf("<compression-target"));
		assert.match(target, /^<compression-target.*MAIN-ANSWER.*<\/compression-target>/s);
		assert.doesNotMatch(target, /SOURCE-1|SOURCE-2/);
		const runs = binding.readFrame().artifacts.records.filter((r) => r.type === "run");
		assert.equal(runs[0].usageStatus, "unknown");
		assert.deepEqual(
			runs.slice(0, 3).map((r) => r.windowEntryIds),
			[runs[0].windowEntryIds, runs[0].windowEntryIds, runs[0].windowEntryIds],
		);
		assert.equal(binding.audit().length, calls.length);
	} finally {
		service?.dispose();
		await f.close();
	}
});

for (const change of ["edit", "ABA", "reload", "owner", "dispose", "configure", "cancel", "newSession"])
	test(`default compression ${change} stops future attempts and never activates late result`, async () => {
		const entered = deferred(),
			release = deferred();
		const f = await fixture("cancel-" + change, async (p) => {
			if (p.model.endsWith("-summary")) {
				entered.resolve();
				await release.promise;
				return { text: SUMMARY };
			}
			return { text: "MAIN-ANSWER" };
		});
		let service;
		try {
			const host = await f.start();
			await turns(host);
			const { owner, binding } = activate(host);
			service = install(binding, {
				autoCompress: true,
				compressionAttemptsPerModel: 2,
				compressionFallbackModels: ["fallback"],
				compressionMaxWindowTokens: 1,
			});
			// With a one-token window the first target is the first user only.
			const frame = binding.readFrame(),
				source = frame.projection.find((e) => e.messages.some((m) => m.role === "user")).sourceEntryId;
			const pending = service.compress();
			await entered.promise;
			assert.match(wireText(summaryRequests(f)[0]), /SOURCE-1/);
			if (change === "edit")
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
			if (change === "ABA") {
				const leaf = host.view().leafId;
				owner.branch(owner.capture(), source);
				owner.branch(owner.capture(), leaf);
			}
			if (change === "reload") await host.reload();
			if (change === "newSession") await host.newSession();
			if (change === "owner") owner.deactivateStrategy(binding.id);
			if (change === "dispose") service.dispose();
			if (change === "configure") service.configure({ compressionMaxOutputTokens: 128 });
			if (change === "cancel") service.cancelCompression();
			release.resolve();
			await pending;
			assert.equal(summaryRequests(f).length, 1);
			if (!["owner", "dispose"].includes(change)) {
				service.configure({ autoCompress: false });
				assert.equal((await service.status()).blocks.count, 0);
				assert.equal((await service.flush()).ok, false);
				assert.equal(binding.readFrame().artifacts.records.filter((r) => r.type === "block").length, 0);
			} else await assert.rejects(service.status(), /disposed|inactive|lease/);
		} finally {
			release.resolve();
			service?.dispose();
			await f.close();
		}
	});

test("ordinary unrelated tail growth during compression is accepted", async () => {
	const entered = deferred(),
		release = deferred();
	const f = await fixture("growth", async (p) => {
		if (p.model.endsWith("-summary")) {
			entered.resolve();
			await release.promise;
			return { text: SUMMARY };
		}
		return { text: "MAIN-ANSWER" };
	});
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ binding } = activate(host);
		service = install(binding, { autoCompress: true });
		const pending = service.compress();
		await entered.promise;
		await next(host, user, "NORMAL-TAIL");
		release.resolve();
		await pending;
		assert.equal((await service.flush()).ok, true);
		service.configure({ autoCompress: false });
		await next(host, user, "GROWTH-NEXT");
		assert.match(wireText(f.requests.at(-1)), /Compaction:1/);
		assert.match(wireText(f.requests.at(-1)), /NORMAL-TAIL/);
	} finally {
		release.resolve();
		service?.dispose();
		await f.close();
	}
});

test("completed candidate is invalidated by later source edit", async () => {
	const f = await fixture("completed-edit", (p) => ({
		text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		const host = await f.start(),
			user = await turns(host),
			{ owner, binding } = activate(host);
		service = install(binding, { autoCompress: true });
		await service.compress();
		const target = binding
			.readFrame()
			.projection.find((e) => e.messages.some((m) => m.role === "assistant")).sourceEntryId;
		await owner.commit(owner.capture(), {
			type: "edit",
			targetId: target,
			text: "NEW-SOURCE",
		});
		assert.equal((await service.flush()).ok, false);
		service.configure({ autoCompress: false });
		await next(host, user, "EDIT-NEXT");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /Compaction:1/);
		assert.match(wireText(f.requests.at(-1)), /NEW-SOURCE/);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("reopen and reload rebuild fresh scopes and retain record and raw identities", async () => {
	const f = await fixture("reopen", (p) => ({
		text: p.model.endsWith("-summary") ? SUMMARY : "MAIN-ANSWER",
	}));
	let service;
	try {
		let host = await f.start();
		await turns(host);
		let { binding } = activate(host);
		service = install(binding, { autoCompress: true });
		await service.compress();
		await service.flush();
		service.configure({ autoCompress: false });
		const original = binding.readFrame(),
			file = host.view().sessionFile;
		service.dispose();
		await host.dispose();
		host = await f.start({ reopenSessionFile: file });
		({ binding } = activate(host));
		assert.equal(binding.readFrame().sessionId, original.sessionId);
		assert.deepEqual(binding.readFrame().entries.slice(0, original.entries.length), original.entries);
		assert.deepEqual(binding.readFrame().artifacts.records, original.artifacts.records);
		assert.notEqual(binding.readFrame().leaseId, original.leaseId);
		service = install(binding);
		const user = host.connect("reopened-ui", ["input.submit"]);
		await next(host, user, "REOPENED");
		await host.reload();
		await next(host, user, "RELOADED");
		assert.doesNotMatch(wireText(f.requests.at(-1)), /\[#\d+\] MAIN-ANSWER/);
		assert.match(wireText(f.requests.at(-1)), /\[prev assistant: #\d+\] RELOADED/);
		assert.match(wireText(f.requests.at(-1)), /Compaction:1/);
		assert.equal(summaryRequests(f).length, 1);
	} finally {
		service?.dispose();
		await f.close();
	}
});

test("physical artifact write fault after inference never replays or permits projection", async () => {
	const entered = deferred(),
		release = deferred();
	const f = await fixture("storage-fault", async (p) => {
		if (p.model.endsWith("-summary")) {
			entered.resolve();
			await release.promise;
			return { text: SUMMARY };
		}
		return { text: "MAIN-ANSWER" };
	});
	let service, unblock;
	try {
		const host = await f.start();
		await turns(host);
		const { binding } = activate(host);
		service = install(binding, {
			autoCompress: true,
			compressionAttemptsPerModel: 2,
			compressionFallbackModels: ["fallback"],
		});
		const pending = service.compress();
		await entered.promise;
		unblock = blockSqliteWrites(host.view().sessionFile);
		release.resolve();
		await pending;
		await assert.rejects(() => service.compress(), /failed|storage|persist/);
		assert.equal(summaryRequests(f).length, 1);
		assert.throws(() => service.configure({ autoCompress: true }), /failed|storage|persist/);
		await assert.rejects(service.status(), /failed|storage|persist/);
		assert.equal(host.view().phase, "failed");
		assert.throws(() => host.connect("no-http", ["input.submit"]), /failed/);
		unblock();
		unblock = undefined;
		await host.newSession();
		assert.equal(
			(await service.status()).blocks.count,
			0,
			"Explicit new session must not inherit the old namespace fault",
		);
	} finally {
		release.resolve();
		unblock?.();
		service?.dispose();
		await f.close();
	}
});

test("scoped reduce tool uses model attribution and cannot refresh old invocation", async () => {
	let service, scope;
	const native = tool(() => service),
		entered = deferred(),
		release = deferred();
	const f = await fixture("tool", (p) =>
		wireText(p).includes("TOOL-TRIGGER") && !p.messages.some((m) => m.role === "tool")
			? { tool: "ctx_reduce", args: { tags: "#1" } }
			: { text: "MAIN-ANSWER" },
	);
	try {
		const host = await f.start({
			tools: [
				{
					...native,
					execute: async (args, signal, invocation) => {
						scope = invocation;
						return native.execute(args, signal, invocation);
					},
				},
			],
		});
		const user = await turns(host),
			{ binding } = activate(host);
		service = install(binding);
		await next(host, user, "TOOL-TRIGGER");
		assert.equal(binding.readFrame().artifacts.records.find((r) => r.type === "reduce").source, "model");
		assert.match(wireText(f.requests.at(-1)), /queued 1 item/);
		await host.newSession();
		await assert.rejects(native.execute({ tags: "#1" }, undefined, scope), /invocation|scope/);
		assert.equal(binding.readFrame().artifacts.records.length, 0);
		await assert.rejects(native.execute({ tags: "#1" }, undefined, {}), /scope|invocation/);
	} finally {
		service?.dispose();
		await f.close();
	}
});
