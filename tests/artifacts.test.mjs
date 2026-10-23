import assert from "node:assert/strict";
import { test } from "node:test";
import { compressWindow } from "../src/compressor.ts";
import { makeSummarizer } from "../src/summarizer.ts";
import { decodeRecords } from "../src/store.ts";
import { normalizeConfig } from "../src/config.ts";

const summary = "P1: The source records a failed attempt, a revised implementation and an unresolved follow-up. Preserve those distinctions and the exact source identifiers.";
const submission = () => ({
 summary,
 graphs: [{ id: "g1", title: "Local changes", nodes: [{ id: "n1", label: "Observed failure", sourceEntryIds: ["e1"] }, { id: "n2", label: "Revision planned", sourceEntryIds: ["e2"] }], edges: [{ from: "n1", to: "n2", label: "followed by", sourceEntryIds: ["e1", "e2"] }], annotations: [{ nodeIds: ["n2"], text: "Execution after revision is unverified.", sourceEntryIds: ["e2"] }] }],
 clues: [{ text: "Failure and revision in the local attempt", sourceEntryIds: ["e1", "e2"] }],
 unresolved: [{ text: "Re-run the check", sourceEntryIds: ["e2"] }],
});
const call = args => ({ id: "call-artifacts", name: "submit_compaction", arguments: args });
const usage = { input: 100, output: 40, cacheRead: 0, cacheWrite: 0 };
const model = { provider: "host", id: "summary" };
const entries = ["e1", "e2"].map((entryId, i) => ({ entryId, ordinal: i + 1, startsTurn: i === 0, messages: [{ role: i === 0 ? "user" : "assistant", content: [{ type: "text", text: i === 0 ? "Observed failure" : "Revision planned" }] }] }));
const input = (result, extra = {}) => ({
 format: "tool", window: { entries, entryIds: ["e1", "e2"], anchorEntryId: "e3", tokens: 200, fromOrdinal: 1, toOrdinal: 2 },
 summarizer: async () => result, instructions: "preserve evidence", blockId: 1, stepRange: { from: 1, to: 1 }, atHostEntryId: "e2", model,
 targetContentVersions: ["v1", "v2"], contextContentVersions: [], planId: "host-plan", now: () => "2026-10-23T12:00:00.000Z", ...extra,
});

test("tool mode frames source identities and declares the structured submission on the inference port", async () => {
 let request;
 const result = { text: "", toolCall: call(submission()), attemptId: "attempt-1", usage, model };
 const outcome = await compressWindow(input(result, { summarizer: makeSummarizer({ model, infer: async r => { request = r; return result; } }) }));
 assert.equal(request.outputTool?.name, "submit_compaction");
 assert.equal(request.outputTool.parameters.additionalProperties, false);
 assert.match(JSON.stringify(request.messages), /e1/);
 assert.match(JSON.stringify(request.messages), /Observed failure/);
 assert.equal(outcome.status, "ok");
 assert.equal(outcome.block.text, summary);
 assert.deepEqual(outcome.block.artifacts, { schemaVersion: 1, toolCallId: "call-artifacts", graphs: submission().graphs, clues: submission().clues, unresolved: submission().unresolved });
 assert.deepEqual(outcome.block.sourceContentVersions, ["v1", "v2"]);
 assert.equal(outcome.attemptId, "attempt-1");
 assert.deepEqual(decodeRecords([outcome.run, outcome.block])[1].artifacts, outcome.block.artifacts);
 assert.equal(normalizeConfig({ compressionFormat: "tool" }).config.compressionFormat, "tool");
});

test("ordinary final text cannot supply a candidate in tool mode", async () => {
 const outcome = await compressWindow(input({ text: summary, usage, model, attemptId: "a" }));
 assert.equal(outcome.status, "rejected");
 assert.equal(outcome.block, undefined);
 assert.equal(outcome.run.usage.output, 40);
 assert.equal(outcome.attemptId, "a");
});

for (const [name, mutate] of [
 ["unknown source", s => { s.clues[0].sourceEntryIds = ["foreign"]; }],
 ["duplicate node", s => { s.graphs[0].nodes.push(s.graphs[0].nodes[0]); }],
 ["dangling edge", s => { s.graphs[0].edges[0].to = "missing"; }],
 ["dangling annotation", s => { s.graphs[0].annotations[0].nodeIds = ["missing"]; }],
 ["blank clue", s => { s.clues[0].text = "  "; }],
 ["missing clues", s => { s.clues = []; }],
 ["extra authority field", s => { s.targetEntryIds = ["foreign"]; }],
 ["oversize label", s => { s.graphs[0].nodes[0].label = "x".repeat(501); }],
 ["duplicate sources", s => { s.clues[0].sourceEntryIds = ["e1", "e1"]; }],
]) test(`invalid submission rejects ${name} while retaining exact attempt and usage`, async () => {
 const s = submission(); mutate(s);
 const outcome = await compressWindow(input({ text: summary, toolCall: call(s), usage, model, attemptId: "a" }));
 assert.equal(outcome.status, "rejected");
 assert.equal(outcome.block, undefined);
 assert.equal(outcome.attemptId, "a");
 assert.equal(outcome.run.usage.output, 40);
});

test("a graphless target can still produce a source-linked clue", async () => {
 const s = submission(); s.graphs = []; s.unresolved = [];
 const outcome = await compressWindow(input({ text: "", toolCall: call(s), usage, model }));
 assert.equal(outcome.status, "ok");
 assert.deepEqual(outcome.block.artifacts.graphs, []);
});

test("candidate near the byte limit cannot produce an over-limit persisted bundle", async () => {
 const s = submission(); s.summary = "s".repeat(80);
 s.graphs[0].annotations = Array.from({ length: 65 }, () => ({ nodeIds: [], text: "x".repeat(4000), sourceEntryIds: ["e1"] }));
 const excess = Buffer.byteLength(JSON.stringify(s), "utf8") - 262140;
 assert.ok(excess > 0 && excess < 4000);
 s.graphs[0].annotations[0].text = "x".repeat(4000 - excess);
 assert.equal(Buffer.byteLength(JSON.stringify(s), "utf8"), 262140);
 const toolCall = { ...call(s), id: "c".repeat(256) };
 const outcome = await compressWindow(input({ text: "", toolCall, usage, model }));
 assert.equal(outcome.status, "rejected");
 assert.equal(outcome.block, undefined);
});

test("recovered sidecar corruption cannot be silently dropped by record decoding", () => {
 const block = { type: "block", id: "b", timestamp: "t", atHostEntryId: "e2", blockId: 1, originalBlockIds: ["e1", "e2"], text: summary, runId: "r", verified: true,
 artifacts: { schemaVersion: 1, toolCallId: "c", graphs: submission().graphs, clues: submission().clues, unresolved: [] } };
 block.artifacts.graphs[0].edges[0].to = "missing";
 assert.throws(() => decodeRecords([block]), /invalid|storage/);
});
