import assert from "node:assert/strict";
import { test } from "node:test";

import {
	contextStepsBefore,
	selectCompressionWindow,
	selectCompressionWindows,
	windowMessages,
} from "../src/window.ts";

const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text) => ({
	role: "assistant",
	content: [{ type: "text", text }],
});
const toolCall = (id, name) => ({
	role: "assistant",
	content: [{ type: "toolCall", id, name }],
});
const toolResult = (id, text) => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: [{ type: "text", text }],
});

/**
 * e1..e9: two plain turns, then a tool round trip, then a trailing exchange.
 *
 *   step 1 [u1]  step 2 [a1]  step 3 [u2]  step 4 [a2]  step 5 [u3]
 *   step 6 [toolCall c1] [toolResult c1]   step 7 [a3]   step 8 [u4]
 *
 * Only the tool result does not open a step, which is what keeps a window from
 * cutting between a tool call and its answer.
 */
function entries() {
	return [
		{ entryId: "e1", ordinal: 1, messages: [user("one")], startsStep: true },
		{
			entryId: "e2",
			ordinal: 2,
			messages: [assistant("one-a")],
			startsStep: true,
		},
		{ entryId: "e3", ordinal: 3, messages: [user("two")], startsStep: true },
		{
			entryId: "e4",
			ordinal: 4,
			messages: [assistant("two-a")],
			startsStep: true,
		},
		{ entryId: "e5", ordinal: 5, messages: [user("three")], startsStep: true },
		{
			entryId: "e6",
			ordinal: 6,
			messages: [toolCall("c1", "read")],
			startsStep: true,
		},
		{
			entryId: "e7",
			ordinal: 7,
			messages: [toolResult("c1", "file")],
			startsStep: false,
		},
		{
			entryId: "e8",
			ordinal: 8,
			messages: [assistant("three-a")],
			startsStep: true,
		},
		{ entryId: "e9", ordinal: 9, messages: [user("four")], startsStep: true },
	];
}

function base(overrides = {}) {
	const list = entries();
	return {
		entries: list,
		coveredIds: new Set(),
		protectedIds: new Set(["e9"]),
		boundaryIds: new Set(),
		tokensByEntry: new Map(list.map((entry) => [entry.entryId, 100])),
		minTokens: 1,
		maxTokens: 100000,
		...overrides,
	};
}

test("previous context is the last step-aligned entries before a window", () => {
	const list = entries();
	// A window starting at e5 (index 4) asks for two steps back: steps 3 and 4.
	const context = contextStepsBefore(list, 4, 2);
	assert.deepEqual(
		context.entries.map((entry) => entry.entryId),
		["e3", "e4"],
	);
});

test("previous context keeps a tool result with the step that opened it", () => {
	const list = entries();
	// A window starting at e8 (index 7): one step back is step 6 = e6 + its result.
	const context = contextStepsBefore(list, 7, 1);
	assert.deepEqual(
		context.entries.map((entry) => entry.entryId),
		["e6", "e7"],
	);
});

test("previous context takes what exists when fewer steps are available", () => {
	const list = entries();
	const context = contextStepsBefore(list, 4, 8);
	assert.deepEqual(
		context.entries.map((entry) => entry.entryId),
		["e1", "e2", "e3", "e4"],
	);
});

test("previous context is undefined at the first step or when disabled", () => {
	const list = entries();
	assert.equal(contextStepsBefore(list, 0, 4), undefined);
	assert.equal(contextStepsBefore(list, 4, 0), undefined);
});

test("previous context never opens with a partial step", () => {
	const list = [
		{
			entryId: "t1",
			ordinal: 1,
			messages: [toolResult("c0", "orphan")],
			startsStep: false,
		},
		{
			entryId: "e2",
			ordinal: 2,
			messages: [assistant("one-a")],
			startsStep: true,
		},
		{ entryId: "e3", ordinal: 3, messages: [user("two")], startsStep: true },
		{
			entryId: "e4",
			ordinal: 4,
			messages: [assistant("two-a")],
			startsStep: true,
		},
	];
	const context = contextStepsBefore(list, 3, 8);
	assert.deepEqual(
		context.entries.map((entry) => entry.entryId),
		["e2", "e3"],
	);
});

test("previous context stops at a host summary boundary", () => {
	const list = [
		{ entryId: "e1", ordinal: 1, messages: [user("before")], startsStep: true },
		{
			entryId: "b1",
			ordinal: undefined,
			messages: [assistant("branch summary")],
			startsStep: false,
		},
		{ entryId: "e3", ordinal: 3, messages: [user("after")], startsStep: true },
		{
			entryId: "e4",
			ordinal: 4,
			messages: [assistant("after-a")],
			startsStep: true,
		},
		{ entryId: "e5", ordinal: 5, messages: [user("next")], startsStep: true },
	];
	// The boundary sits between step 1 and the rest: context never crosses it.
	const context = contextStepsBefore(list, 4, 4);
	assert.deepEqual(
		context.entries.map((entry) => entry.entryId),
		["e3", "e4"],
	);
	// A boundary immediately before the window leaves no context at all.
	assert.equal(contextStepsBefore(list, 2, 4), undefined);
});

test("window covers the free region and stops before the protected tail", () => {
	const window = selectCompressionWindow(base());
	assert.deepEqual(window.entryIds, [
		"e1",
		"e2",
		"e3",
		"e4",
		"e5",
		"e6",
		"e7",
		"e8",
	]);
	assert.equal(window.anchorEntryId, "e9");
	assert.equal(window.tokens, 800);
	assert.equal(window.fromOrdinal, 1);
	assert.equal(window.toOrdinal, 8);
	assert.equal(window.oversized, false);
});

test("plans every fixed window in one free region", () => {
	const list = Array.from({ length: 7 }, (_, index) => ({
		entryId: `p${index + 1}`,
		ordinal: index + 1,
		messages: [assistant(`step-${index + 1}`)],
		startsStep: true,
	}));
	const windows = selectCompressionWindows({
		entries: list,
		coveredIds: new Set(),
		protectedIds: new Set(["p7"]),
		boundaryIds: new Set(),
		tokensByEntry: new Map(list.map((entry) => [entry.entryId, 100])),
		minTokens: 1,
		maxTokens: 250,
	});
	assert.deepEqual(
		windows.map((window) => window.entryIds),
		[["p1", "p2"], ["p3", "p4"], ["p5", "p6"]],
	);
	assert.deepEqual(
		windows.map((window) => [window.fromOrdinal, window.toOrdinal]),
		[[1, 2], [3, 4], [5, 6]],
	);
});

test("a tool call is never separated from its result", () => {
	// The tail starts at the closing assistant message: the round trip is still a
	// unit, so it is covered whole and the window stops right before e8.
	const whole = selectCompressionWindow(
		base({ protectedIds: new Set(["e8", "e9"]) }),
	);
	assert.deepEqual(whole.entryIds, ["e1", "e2", "e3", "e4", "e5", "e6", "e7"]);
	assert.equal(whole.anchorEntryId, "e8");

	// The tail starts at the tool result instead: the call would lose its answer,
	// so the call stays raw and the window backs off to the step before it.
	const backedOff = selectCompressionWindow(
		base({ protectedIds: new Set(["e7", "e8", "e9"]) }),
	);
	assert.deepEqual(backedOff.entryIds, ["e1", "e2", "e3", "e4", "e5"]);
	assert.equal(backedOff.anchorEntryId, "e6");
});

test("a step can end inside a turn: the exchange is the unit, not the turn", () => {
	// Turn 1 is [u1][a1], turn 2 is [u2][a2]: the window stops after e2 without
	// waiting for the rest of turn 2.
	const window = selectCompressionWindow(
		base({ protectedIds: new Set(["e4", "e5", "e9"]) }),
	);
	assert.deepEqual(window.entryIds, ["e1", "e2", "e3"]);
	assert.equal(window.anchorEntryId, "e4");
});

test("a non-prefix covered window does not skip earlier raw entries", () => {
	// e5/e6 belong to a later successful window; the earlier raw prefix remains
	// eligible and must be retried first.
	const window = selectCompressionWindow(
		base({
			coveredIds: new Set(["e5", "e6"]),
			protectedIds: new Set(["e9"]),
		}),
	);
	assert.deepEqual(window.entryIds, ["e1", "e2", "e3", "e4"]);

	// If only the tool result remains in the free region, it cannot open a window.
	const midStep = selectCompressionWindow(
		base({
			coveredIds: new Set(["e1", "e2", "e3", "e4", "e5", "e6"]),
			protectedIds: new Set(["e8", "e9"]),
		}),
	);
	assert.equal(midStep, undefined);
});

test("the cap bounds one call: only whole steps that fit are taken", () => {
	// Every opening step is 100 tokens, the round trip (e6+e7) is 200.
	const window = selectCompressionWindow(base({ maxTokens: 150 }));
	assert.deepEqual(window.entryIds, ["e1"]);
	assert.equal(window.anchorEntryId, "e2");
	assert.equal(window.tokens, 100);

	const two = selectCompressionWindow(base({ maxTokens: 250 }));
	assert.deepEqual(two.entryIds, ["e1", "e2"]);
});

test("a single oversized step is still taken instead of stalling forever", () => {
	const window = selectCompressionWindow(base({ maxTokens: 50 }));
	assert.deepEqual(window.entryIds, ["e1"]);
	assert.equal(window.oversized, true);
});

test("already covered entries are skipped from the front", () => {
	const window = selectCompressionWindow(
		base({ coveredIds: new Set(["e1", "e2"]) }),
	);
	assert.deepEqual(window.entryIds, ["e3", "e4", "e5", "e6", "e7", "e8"]);
	assert.equal(window.anchorEntryId, "e9");
});

test("a later covered window does not hide an earlier uncovered gap", () => {
	const window = selectCompressionWindow(
		base({ coveredIds: new Set(["e1", "e2", "e5", "e6"]) }),
	);
	assert.deepEqual(window.entryIds, ["e3", "e4"]);
});

test("a trailing covered entry leaves nothing to compress", () => {
	const window = selectCompressionWindow(
		base({ coveredIds: new Set(entries().map((entry) => entry.entryId)) }),
	);
	assert.equal(window, undefined);
});


test("small windows are not worth a model call", () => {
	const window = selectCompressionWindow(base({ minTokens: 801 }));
	assert.equal(window, undefined);
});

test("nothing is compressed when there is no complete free step", () => {
	// The protected tail starts mid-step (e7 protected, e6 not): that partial step
	// is left alone rather than split.
	const partial = selectCompressionWindow(
		base({ protectedIds: new Set(["e7", "e8", "e9"]) }),
	);
	assert.deepEqual(partial.entryIds, ["e1", "e2", "e3", "e4", "e5"]);
	assert.equal(partial.anchorEntryId, "e6");
});

test("a small lead-in cannot stall the window forever", () => {
	// Small step, then an over-cap step, then more material: from the small lead-in
	// nothing reaches the minimum (5k < 20k), so the window starts at the over-cap
	// step instead of giving up.
	const list = [
		{ entryId: "e1", ordinal: 1, messages: [user("small")], startsStep: true },
		{ entryId: "e2", ordinal: 2, messages: [user("huge")], startsStep: true },
		{ entryId: "e3", ordinal: 3, messages: [user("later")], startsStep: true },
		{ entryId: "e4", ordinal: 4, messages: [user("later")], startsStep: true },
		{ entryId: "e5", ordinal: 5, messages: [user("tail")], startsStep: true },
	];
	const window = selectCompressionWindow({
		entries: list,
		coveredIds: new Set(),
		protectedIds: new Set(["e5"]),
		boundaryIds: new Set(),
		tokensByEntry: new Map([
			["e1", 5000],
			["e2", 100000],
			["e3", 30000],
			["e4", 30000],
			["e5", 100],
		]),
		minTokens: 20000,
		maxTokens: 60000,
	});
	assert.deepEqual(window.entryIds, ["e2"]);
	assert.equal(window.tokens, 100000);
	assert.equal(window.oversized, true);
	assert.equal(window.anchorEntryId, "e3");
});

test("a window that would keep nothing at all is skipped", () => {
	// Everything from the first step opening fits under the cap, so the window
	// would replace the entire remaining context; better to leave it alone.
	const window = selectCompressionWindow(
		base({ protectedIds: new Set(), minTokens: 1, maxTokens: 100000 }),
	);
	assert.equal(window, undefined);
});

test("a smaller window is preferred over swallowing an over-cap step", () => {
	const list = entries();
	const window = selectCompressionWindow({
		entries: list,
		coveredIds: new Set(),
		protectedIds: new Set(["e9"]),
		boundaryIds: new Set(),
		tokensByEntry: new Map([
			["e1", 100],
			["e2", 100],
			["e3", 90000],
			["e4", 90000],
			["e5", 100],
			["e6", 100],
			["e7", 100],
			["e8", 100],
		]),
		minTokens: 1,
		maxTokens: 1000,
	});
	// The two opening steps fit under the cap and are taken alone.
	assert.deepEqual(window.entryIds, ["e1", "e2"]);
	assert.equal(window.oversized, false);
	assert.equal(window.anchorEntryId, "e3");
});

test("a boundary summary splits the free region and is never covered", () => {
	// A `/tree` summary sits at e5 (a step start, so the break is clean): the
	// window ends right before it and the summary itself stays raw forever.
	const stopped = selectCompressionWindow(
		base({ boundaryIds: new Set(["e5"]) }),
	);
	assert.deepEqual(stopped.entryIds, ["e1", "e2", "e3", "e4"]);
	assert.equal(stopped.anchorEntryId, "e5");
});

test("material after a boundary is reachable once the earlier segment is covered", () => {
	// Same summary, but the region before it is already compressed: compression
	// continues on the other side instead of stalling behind the boundary.
	const after = selectCompressionWindow(
		base({
			boundaryIds: new Set(["e5"]),
			coveredIds: new Set(["e1", "e2", "e3", "e4"]),
		}),
	);
	assert.deepEqual(after.entryIds, ["e6", "e7", "e8"]);
	assert.equal(after.anchorEntryId, "e9");
});

test("a boundary inside a step is not taken as the end of a partial step", () => {
	// The boundary is e7 (a tool result, so not a step start): the opening step
	// e6-e7 is left raw rather than compressed up to the boundary.
	const window = selectCompressionWindow(
		base({
			boundaryIds: new Set(["e7"]),
			protectedIds: new Set(["e9"]),
		}),
	);
	assert.deepEqual(window.entryIds, ["e1", "e2", "e3", "e4", "e5"]);
	assert.equal(window.anchorEntryId, "e6");
});

test("windowMessages flattens entries in order", () => {
	const window = selectCompressionWindow(base());
	assert.deepEqual(
		windowMessages(window).map(
			(message) => message.content[0].name ?? message.content[0].text,
		),
		["one", "one-a", "two", "two-a", "three", "read", "file", "three-a"],
	);
});
