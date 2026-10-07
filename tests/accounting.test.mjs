import assert from "node:assert/strict";
import { test } from "node:test";

import { accountTokens, billedPromptTokens } from "../src/accounting.ts";

const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text, usage) => ({
	role: "assistant",
	content: [{ type: "text", text }],
	...(usage ? { usage } : {}),
});

const entry = (entryId, message) => ({ entryId, messages: [message] });

test("billed prompt tokens are input + cacheRead + cacheWrite", () => {
	assert.equal(
		billedPromptTokens({ input: 100, cacheRead: 20, cacheWrite: 5, output: 900 }),
		125,
	);
	// A provider that reports only one bucket still measures something.
	assert.equal(billedPromptTokens({ cacheRead: 40 }), 40);
	assert.equal(billedPromptTokens({ output: 40 }), undefined);
	assert.equal(billedPromptTokens(undefined), undefined);
	assert.equal(billedPromptTokens("nope"), undefined);
});

test("the first measurement is a baseline, not a charge to the entries", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", user("first question")),
			entry("e2", assistant("first answer", { input: 1000 })),
		],
	});
	// The prompt of the first call holds the system prompt, tool definitions and
	// the whole history: charging it to e1 would invent thousands of tokens.
	assert.equal(accounting.tokensByEntry.get("e1"), 4);
	assert.equal(accounting.measuredEntries, 0);
	assert.equal(accounting.estimatedEntries, 2);
	assert.equal(accounting.newWorkTokens, 0);
	assert.equal(accounting.lastPromptTokens, 1000);
	assert.equal(accounting.phasePeakTokens, 1000);
});

test("the delta between two calls is what entered in between", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", user("first question")),
			entry("e2", assistant("first answer", { input: 1000 })),
			entry("e3", {
				role: "toolResult",
				toolCallId: "c1",
				content: [{ type: "text", text: "a tool result" }],
			}),
			entry("e4", assistant("second answer", { input: 1200, cacheRead: 200 })),
		],
	});
	// 1400 - 1000 = 400 tokens entered between the two calls, and they belong to
	// e2/e3 (the assistant tool call and the tool result that answered it).
	assert.equal(
		(accounting.tokensByEntry.get("e2") ?? 0) +
			(accounting.tokensByEntry.get("e3") ?? 0),
		400,
	);
	assert.equal(accounting.measuredEntries, 2);
	assert.equal(accounting.newWorkTokens, 400);
	assert.equal(accounting.lastPromptTokens, 1400);
	assert.equal(accounting.phasePeakTokens, 1400);
	// e1 precedes the baseline call and e4 is the newest message (billed by the next
	// call), so both keep their estimate.
	assert.equal(accounting.estimatedEntries, 2);
});

test("the split keeps the billed total exactly, whatever the estimator says", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", assistant("baseline", { input: 500 })),
			entry("e2", user("short")),
			entry("e3", user("a much longer question than the other one")),
			entry("e4", assistant("answer", { input: 1501 })),
		],
		// A deliberately coarse estimator: the split may be lopsided, the sum is real.
		estimate: () => 7,
	});
	const measured = ["e1", "e2", "e3"].map((id) =>
		accounting.tokensByEntry.get(id),
	);
	assert.equal(
		measured.reduce((sum, tokens) => sum + tokens, 0),
		1001,
	);
	assert.equal(accounting.newWorkTokens, 1001);
});

test("a group with no estimated weight still charges the billed tokens", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", assistant("baseline", { input: 500 })),
			entry("e2", { role: "toolResult", toolCallId: "c1", content: [] }),
			entry("e3", assistant("answer", { input: 900 })),
		],
		estimate: () => 0,
	});
	assert.equal(accounting.tokensByEntry.get("e2"), 400);
	assert.equal(accounting.newWorkTokens, 400);
});

test("a prompt drop is a phase boundary, not negative work", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", assistant("baseline", { input: 5000 })),
			entry("e2", user("queued for reduce")),
			entry("e3", assistant("after the projection landed", { input: 1200 })),
			entry("e4", user("next question")),
			entry("e5", assistant("next answer", { input: 1600 })),
		],
	});
	// The drop means our own projection removed text: the baseline resets there and
	// the phase counts from scratch.
	assert.equal(accounting.phaseResets, 1);
	assert.equal(accounting.newWorkTokens, 400);
	assert.equal(accounting.lastPromptTokens, 1600);
	assert.equal(accounting.phasePeakTokens, 1600);
	// Nothing is attributed across a phase boundary: the pairs counted are the ones
	// inside the new phase.
	assert.equal(accounting.measuredEntries, 2);
});

test("entries without a measurement fall back to the estimator", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", assistant("baseline", { input: 500 })),
			entry("e2", user("12345678")),
		],
	});
	// e2 is the in-flight tail: the provider has not billed for it yet, and e1 is
	// the baseline call's own message.
	assert.equal(accounting.tokensByEntry.get("e2"), 2);
	assert.equal(accounting.estimatedEntries, 2);
	assert.equal(accounting.measuredEntries, 0);
});

test("assistant messages without usage are not measurements", () => {
	const accounting = accountTokens({
		entries: [
			entry("e1", assistant("older answer")),
			entry("e2", assistant("baseline", { input: 900 })),
			entry("e3", user("question")),
			entry("e4", assistant("answer", { input: 1000 })),
		],
	});
	assert.equal(accounting.phaseResets, 0);
	assert.equal(accounting.newWorkTokens, 100);
	// The baseline call is the baseline: e1 was already inside it, so the delta
	// belongs to e2 and e3.
	assert.equal(accounting.measuredEntries, 2);
});
