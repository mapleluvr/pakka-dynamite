import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as agent from "@pakka/agent";
import { createDynamite, DEFAULT_STRATEGY_ID } from "../index.ts";
import { fixture as httpFixture, install, seed, next, wireText, SUMMARY } from "./helpers/durable-fixture.mjs";

const SOURCE = /\\"sourceEntryId\\":\\"([^"\\]+)\\"/g;
function candidate(payload) {
 const ids = payload.messages.flatMap(m => [...String(m.content).matchAll(SOURCE)].map(m => m[1]));
 assert.ok(ids.length, "production HTTP must carry the host-labelled source IDs");
 return { summary: SUMMARY, graphs: [{ id: "g", title: "NATIVE-SIDECAR", nodes: [{ id: "n", label: "native source", sourceEntryIds: [ids.at(-1)] }], edges: [], annotations: [{ nodeIds: ["n"], text: "NATIVE-ANNOTATION", sourceEntryIds: [ids.at(-1)] }] }], clues: [{ text: "NATIVE-CLUE", sourceEntryIds: [ids.at(-1)] }], unresolved: [] };
}
async function fixture(name, respond) {
 assert.equal(typeof agent.createCompresserSession, "function", "the installed host archive must supply the production Compresser port");
 return httpFixture("compresser-" + name, respond);
}
async function start(f, c, reopenSessionFile) {
 return f.start({ ...(reopenSessionFile ? { reopenSessionFile } : {}), inference: {
  compresserSession: c,
  models: [{ key: "summary", model: "summary-local", endpoint: f.endpoint, apiKey: "synthetic-summary-only", contextWindow: 16000, maxTokens: 1024 }],
  policies: [{ strategyId: DEFAULT_STRATEGY_ID, modelKeys: ["summary"], maxCalls: 40, maxJobCalls: 10, maxOutputTokens: 1024, timeoutMs: 5000 }],
 } });
}
async function container(f, toolCallingTolerance = 3, unresolvedErrorTolerance = 4) {
 return agent.createCompresserSession({ storageDir: join(f.root, "compresser"), toolCallingTolerance, unresolvedErrorTolerance });
}
function setup(f, config = {}, maxCalls = 10) {
 return install(f, { autoCompress: true, compressionFormat: "tool", ...config }, { compressionSession: { maxCalls } });
}
function good(payload, id = "complete-submission") { return { tools: [{ id, name: "submit_compaction", arguments: candidate(payload) }] }; }
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };


test("native Compresser production repairs stop/schema/source errors and adopts one atomic P1/P2/P3/P4 candidate", async () => {
 let n = 0;
 const f = await fixture("repairs", p => {
  if (p.model !== "summary-local") return { text: "MAIN" };
  n++;
  if (n === 1) return { text: "COMPRESSER-ONLY-DRAFT: retain this analysis" };
  const result = good(p, "submission-" + n);
  if (n === 2) delete result.tools[0].arguments.clues;
  if (n === 3) result.tools[0].arguments.clues[0].sourceEntryIds = ["foreign-source"];
  return result;
 });
 let c;
 try {
  c = await container(f); const host = await start(f, c), user = await seed(host);
  const { service, binding } = setup(f); await service.compress();
  const audit = binding.audit(), artifacts = await service.artifacts();
  assert.equal(n, 4); assert.equal(artifacts.length, 1);
  assert.deepEqual(audit.map(a => a.status), ["failed", "failed", "failed", "completed"]);
  const sent = f.requests.filter(p => p.model === "summary-local");
  assert.match(wireText(sent[3]), /COMPRESSER-ONLY-DRAFT/);
  assert.ok(sent[2].messages.some(m => m.role === "tool" && m.tool_call_id === "submission-2"));
  assert.match(wireText(sent[3]), /ENTIRE COMPLETE/);
  assert.equal(artifacts[0].sourceStatus, "current");
  assert.equal(artifacts[0].artifacts.graphs[0].annotations[0].text, "NATIVE-ANNOTATION");
  const records = binding.readFrame().artifacts.records, run = records.find(r => r.type === "run"), block = records.find(r => r.type === "block");
  assert.equal(run.outcome, "accepted"); assert.equal(run.usage.output, audit.reduce((sum, a) => sum + a.usage.output, 0));
  assert.equal(block.runId, run.id); assert.equal(records.filter(r => r.type === "run").length, 1);
  const state = await c.snapshot(); assert.equal(state.toolErrors, 2); assert.equal(state.unresolvedErrors, 1); assert.equal(state.conversations.length, 1);
  await writeFile(join(f.root, "compresser-observation.json"), JSON.stringify({ state, audit, records }, null, 2));
  service.configure({ autoCompress: false }); assert.equal((await service.flush()).ok, true);
  await next(host, user, "MAIN-AFTER-NATIVE-COMPACTION");
  assert.match(wireText(f.requests.at(-1)), /Compaction:1/); assert.doesNotMatch(wireText(f.requests.at(-1)), /NATIVE-(SIDECAR|ANNOTATION|CLUE)|COMPRESSER-ONLY-DRAFT/);
  await service.reduce([{ kind: "block", blockId: 1 }]); await service.flush();
  assert.deepEqual((await service.artifacts())[0].artifacts, artifacts[0].artifacts);
 } finally { await f.close(); await c?.close(); }
});


test("native Compresser provider failure continues through the native failed-run boundary without an outer retry", async () => {
 let n = 0;
 const f = await fixture("provider", p => p.model !== "summary-local" ? { text: "MAIN" } : ++n === 1 ? { text: "KEEP-PROVIDER-DRAFT" } : n === 2 ? { error: 400 } : good(p));
 let c;
 try {
  c = await container(f); await seed(await start(f, c)); const { service, binding } = setup(f);
  await service.compress(); assert.equal(n, 3); assert.equal((await service.artifacts()).length, 1);
  assert.match(wireText(f.requests.at(-1)), /KEEP-PROVIDER-DRAFT/); assert.equal(binding.audit().length, 3);
  assert.equal((await c.snapshot()).unresolvedErrors, 2);
 } finally { await f.close(); await c?.close(); }
});


test("native Compresser Session services several jobs from one external Conversation without sharing its model history", async () => {
 let n = 0;
 const f = await fixture("separate-jobs", p => p.model !== "summary-local" ? { text: "MAIN" } : ++n === 1 ? { text: "ONLY-IN-FIRST-COMPRESSER-CONTEXT" } : good(p, "call-" + n));
 let c;
 try {
  c = await container(f); const host = await start(f, c), user = await seed(host); const { service } = setup(f);
  await service.compress(); service.configure({ autoCompress: false }); await service.flush();
  for (const key of ["MORE-SOURCE-5", "MORE-SOURCE-6", "MORE-SOURCE-7"]) await next(host, user, key);
  service.configure({ autoCompress: true }); await service.compress();
  const state = await c.snapshot(); assert.ok(state.conversations.length >= 2);
  assert.equal(new Set(state.conversations.map(row => row.sourceConversationId)).size, 1);
  assert.equal(new Set(state.conversations.map(row => row.conversationId)).size, state.conversations.length);
  assert.ok((await service.artifacts()).length >= 2);
  const sent = f.requests.filter(p => p.model === "summary-local"); assert.doesNotMatch(wireText(sent[2]), /ONLY-IN-FIRST-COMPRESSER-CONTEXT/);
  await writeFile(join(f.root, "compresser-observation.json"), JSON.stringify({ state, artifacts: await service.artifacts() }, null, 2));
 } finally { await f.close(); await c?.close(); }
});


for (const mode of ["tool", "stop"]) test(`native Compresser ${mode} tolerance seals the shared container without recreating a fallback Conversation`, async () => {
 let n = 0;
 const f = await fixture("seal-" + mode, p => { if (p.model !== "summary-local") return { text: "MAIN" }; n++; return mode === "stop" ? { text: "INCOMPLETE DRAFT" } : { tools: [{ id: "invalid-" + n, name: "submit_compaction", arguments: {} }] }; });
 let c;
 try {
  c = await container(f); await seed(await start(f, c)); const { service, binding } = setup(f, { compressionAttemptsPerModel: 7 });
  await service.compress(); const count = mode === "tool" ? 3 : 4;
  assert.equal(n, count); assert.equal((await service.artifacts()).length, 0); assert.equal(binding.audit().length, count);
  const state = await c.snapshot(); assert.equal(state.status, "sealed"); assert.equal(state.conversations.length, 1); assert.ok(state.lastError.reason);
  assert.equal(binding.readFrame().artifacts.records.find(r => r.type === "run").outcome, "failed");
  await writeFile(join(f.root, "compresser-observation.json"), JSON.stringify({ state, audit: binding.audit() }, null, 2));
 } finally { await f.close(); await c?.close(); }
});


test("native Compresser completed sidecars reopen without replay or re-adoption", async () => {
 const f = await fixture("reopen", p => p.model === "summary-local" ? good(p) : { text: "MAIN" });
 let c;
 try {
  c = await container(f); const host = await start(f, c); await seed(host); let { service } = setup(f);
  await service.compress(); const original = await service.artifacts(), state = await c.snapshot(), file = host.view().sessionFile, count = f.requests.length;
  service.dispose(); await host.dispose(); await c.close(); c = await container(f);
  await start(f, c, file); ({ service } = setup(f, { autoCompress: false }));
  assert.deepEqual(await service.artifacts(), original); assert.deepEqual(await c.snapshot(), state); assert.equal(f.requests.length, count);
 } finally { await f.close(); await c?.close(); }
});


test("native shared sealing does not disclose another business Session's candidate through status or audit", async () => {
 const secret = "SOURCE_A_PRIVATE_SUMMARY", entered = defer(), release = defer();
 const first = await fixture("privacy-owner", p => {
  if (p.model !== "summary-local") return { text: "MAIN" };
  const result = good(p); result.tools[0].arguments.summary = secret + "\n" + SUMMARY;
  delete result.tools[0].arguments.clues; return result;
 });
 const second = await fixture("privacy-observer", async p => {
  if (p.model !== "summary-local") return { text: "MAIN" };
  const result = good(p); entered.resolve(); await release.promise; return result;
 });
 let c, pending;
 try {
  c = await container(first, 1, 4);
  await seed(await start(first, c)); await seed(await start(second, c));
  const owner = setup(first), observer = setup(second);
  pending = observer.service.compress(); await entered.promise;
  await owner.service.compress();
  const state = await c.snapshot(); assert.equal(state.status, "sealed"); assert.match(state.lastError.reason, new RegExp(secret));
  release.resolve(); await pending;
  const visible = { status: await observer.service.status(), audit: observer.binding.audit(), records: observer.binding.readFrame().artifacts.records };
  assert.doesNotMatch(JSON.stringify(visible), new RegExp(secret), "source-scoped status, failed run and audit must not contain a sibling's raw diagnostic");
  assert.equal((await observer.service.artifacts()).length, 0);
  assert.equal(second.requests.filter(p => p.model === "summary-local").length, 1);
  await writeFile(join(first.root, "privacy-observation.json"), JSON.stringify({ state, visible }, null, 2));
 } finally { release.resolve(); await pending?.catch(() => {}); await first.close(); await second.close(); await c?.close(); }
});


test("native Compresser source revocation refuses late candidates without another request", async () => {
 const entered = defer(), release = defer(); let n = 0;
 const f = await fixture("revoke", async p => { if (p.model !== "summary-local") return { text: "MAIN" }; n++; const result = good(p); entered.resolve(); await release.promise; return result; });
 let c;
 try {
  c = await container(f); await seed(await start(f, c)); const { service, owner, binding } = setup(f);
  const pending = service.compress(); await entered.promise; owner.deactivateStrategy(binding.id); release.resolve(); await pending;
  assert.equal(n, 1); await assert.rejects(service.artifacts(), /inactive|lease|owner/); f.binding = undefined;
 } finally { release.resolve(); await f.close(); await c?.close(); }
});


test("native Compresser opt-in rejects text format and legacy fallback instead of silently using a primitive", async () => {
 const f = await fixture("invalid-options", p => ({ text: "MAIN" }));
 try {
  await seed(await f.start()); const owner = f.host.connect("options-owner", ["real_context.write", "context_artifacts.write", "model.infer"]);
  owner.activateStrategy({ id: DEFAULT_STRATEGY_ID, hooks: ["real_context.write", "context_artifacts.write"] }); const binding = owner.bindStrategy(DEFAULT_STRATEGY_ID);
  for (const config of [{ compressionFormat: "text" }, { compressionFormat: "tool", compressionFallbackModels: ["summary"] }, { compressionFormat: "tool", compressionFallbackToSessionModel: true }]) {
   assert.throws(() => createDynamite(binding, { config, compressionSession: { maxCalls: 10 } }), /tool|fallback|fixed model/i);
  }
  assert.equal(f.requests.filter(p => p.model === "summary-local").length, 0);
 } finally { await f.close(); }
});
