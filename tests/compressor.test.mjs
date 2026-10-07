import assert from "node:assert/strict";
import { test } from "node:test";

import {
	compressWindow,
	MIN_SUMMARY_CHARS,
	verifySummary,
} from "../src/compressor.ts";

const longText =
	"## Goal\nContinue the runtime model work.\n\n## Progress\nSlice A landed; the projection and store are in place and tested.";
const shortText = "done";

const window = {
	entries: [
		{
			entryId: "e1",
			ordinal: 1,
			messages: [{ role: "user", content: [{ type: "text", text: "one" }] }],
			startsTurn: true,
		},
		{
			entryId: "e2",
			ordinal: 2,
			messages: [{ role: "assistant", content: [{ type: "text", text: "two" }] }],
			startsTurn: false,
		},
	],
	entryIds: ["e1", "e2"],
	anchorEntryId: "e3",
	tokens: 200,
	fromOrdinal: 1,
	toOrdinal: 2,
};

function input(overrides = {}) {
	return {
		window,
		summarizer: async () => ({
			text: longText,
			usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 0 },
			model: { provider: "anthropic", id: "claude-haiku-4-5" },
		}),
		instructions: "be dense",
		blockId: 1,
		stepRange: { from: 1, to: 1 },
		atHostEntryId: "e2",
		model: { provider: "anthropic", id: "claude-sonnet-4-5" },
		now: () => "2026-09-17T07:00:00.000Z",
		...overrides,
	};
}

test("verifySummary accepts real text and rejects empty or tiny replies", () => {
	assert.deepEqual(verifySummary(longText), { ok: true });
	assert.equal(verifySummary("   ").ok, false);
	assert.equal(verifySummary(shortText).ok, false);
	assert.match(
		verifySummary(shortText).reason,
		new RegExp(String(MIN_SUMMARY_CHARS)),
	);
});

test("a verified summary becomes an accepted run plus a block", async () => {
	const outcome = await compressWindow(input());
	assert.equal(outcome.status, "ok");
	const { run, block } = outcome;
	assert.equal(run.outcome, "accepted");
	assert.equal(run.blockId, 1);
	assert.deepEqual(run.usage, {
		input: 100,
		output: 20,
		cacheRead: 5,
		cacheWrite: 0,
	});
	assert.deepEqual(run.stepRange, { from: 1, to: 1 });
	assert.equal(block.blockId, 1);
	assert.deepEqual(block.originalBlockIds, ["e1", "e2"]);
	assert.equal(block.text, longText);
	assert.equal(block.runId, run.id);
	assert.equal(block.verified, true);
	assert.equal(block.atHostEntryId, "e2");
});

test("the summarizer's own model wins over the configured one", async () => {
	const outcome = await compressWindow(
		input({
			summarizer: async () => ({
				text: longText,
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				model: { provider: "openai", id: "gpt-5-mini" },
			}),
		}),
	);
	assert.equal(outcome.status, "ok");
	assert.deepEqual(outcome.run.model, { provider: "openai", id: "gpt-5-mini" });
});

test("a too-short summary is rejected, and no block is stored", async () => {
	const outcome = await compressWindow(
		input({
			summarizer: async () => ({
				text: shortText,
				usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 },
				model: { provider: "anthropic", id: "claude-haiku-4-5" },
			}),
		}),
	);
	assert.equal(outcome.status, "rejected");
	assert.match(outcome.reason, /shorter than/);
	assert.equal(outcome.run.outcome, "rejected");
	assert.equal(outcome.block, undefined);
	// The tokens were really spent, so the ledger keeps them.
	assert.equal(outcome.run.usage.output, 2);
});

test("a throwing summarizer fails the run without a block", async () => {
	const outcome = await compressWindow(
		input({
			summarizer: async () => {
				throw new Error("provider 429");
			},
		}),
	);
	assert.equal(outcome.status, "failed");
	assert.equal(outcome.error, "provider 429");
	assert.equal(outcome.run.outcome, "failed");
	assert.deepEqual(outcome.run.usage, {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	});
	assert.deepEqual(outcome.run.model, {
		provider: "anthropic",
		id: "claude-sonnet-4-5",
	});
});

test("a failed run keeps the provider's error message for later diagnosis", async () => {
const outcome = await compressWindow(
input({
summarizer: async () => {
throw new Error("Summarization failed: 400 MissingSessionID");
},
}),
);
assert.equal(outcome.status, "failed");
assert.equal(
outcome.run.error,
"Summarization failed: 400 MissingSessionID",
);
});

test("a rejected run keeps the verification reason", async () => {
		const outcome = await compressWindow(
			input({
				summarizer: async () => ({
					text: "too short",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				}),
			}),
		);
assert.equal(outcome.status, "rejected");
assert.match(outcome.run.reason, /shorter than/);
});

test("the previous context travels to the summarizer as its own section", async () => {
	const context = {
		messages: [
			{ role: "user", content: [{ type: "text", text: "earlier step" }] },
		],
		stepRange: { from: 5, to: 8 },
	};
	const seen = [];
	const outcome = await compressWindow(
		input({
			context,
			summarizer: async (request) => {
				seen.push(request);
				return {
					text: longText,
					usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 0 },
					model: { provider: "anthropic", id: "claude-haiku-4-5" },
				};
			},
		}),
	);
	assert.equal(outcome.status, "ok");
	assert.deepEqual(seen[0].context, context);
	// The target's own range stays the one the block covers.
	assert.deepEqual(seen[0].stepRange, { from: 1, to: 1 });
	// The run record says which context the call was given, so a stored run shows
	// what the compressor saw without keeping the prompt text.
	assert.deepEqual(outcome.run.contextStepRange, { from: 5, to: 8 });
});

test("the window is handed to the summarizer verbatim", async () => {
	let seen = null;
	await compressWindow(
		input({
			summarizer: async (request) => {
				seen = request;
				return {
					text: longText,
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					model: { provider: "anthropic", id: "claude-haiku-4-5" },
				};
			},
		}),
	);
	assert.deepEqual(
		seen.messages.map((message) => message.content[0].text),
		["one", "two"],
	);
	assert.equal(seen.anchorEntryId, "e3");
	assert.equal(seen.instructions, "be dense");
});
