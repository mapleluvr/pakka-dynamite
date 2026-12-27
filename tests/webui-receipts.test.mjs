import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeValue } from "@pakka/protocol/extensions";
import { actions, createDynamitePlugin, createDynamiteWorkbench, manifest } from "../webui.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { createDynamite } from "../index.ts";
import { fixture as durableHost, smallConfig, turns, SUMMARY } from "./helpers/pakka-fixture.mjs";

for (const changed of [false,true]) test("plugin reopens sealed automatic work before ordinary frames are available; changed config="+changed, async () => {
  const f = await durableHost("bootstrap-sealed", p=>({text:p.model.endsWith("-summary")?SUMMARY:"MAIN"}));
  const defaults = { ...smallConfig, autoCompress:true, compressionFormat:"text" };
  let release;
  try {
    let host=await f.start();
    await turns(host);
    const owner=host.connect("dynamite",["real_context.write","context_artifacts.write","model.infer"]);
    const id = "default-context-strategy";
    owner.activateStrategy({id,hooks:["real_context.write","context_artifacts.write"]});
    const binding=owner.bindStrategy(id);
    const old=createDynamite({...binding,artifacts:{...binding.artifacts,append(){throw Error("stop before adoption");}}},{config:defaults});
    await old.compress();
    assert.equal(binding.pendingWork()[0]?.hasSealedResult,true);
    const file=host.view().sessionFile, count=f.requests.length;
    old.dispose();
    await host.dispose();

    host=await f.start({reopenSessionFile:file});
    const {sessionId,conversationId}=host.view();
    const ref={...target,sessionId,conversationId};
    const runtime={
      records:()=>({get:async()=>({version:0,data:null})}),
      view:()=>({conversations:[ref]}), catalog:()=>({}), prepareExecution:async()=>{},modelChoices:async()=>[],
    };
    let restored;
    const observed={...host,connect(...args){
      const owner=host.connect(...args);
      return {...owner,bindStrategy(...params){return restored=owner.bindStrategy(...params);}};
    }};
    const plugin=createDynamitePlugin({defaults:changed?{...defaults,compressionWindowTokens:5}:defaults});
    release=await plugin.setupConversation({runtime,target:ref,host:observed});
    if (changed) {
      assert.equal(restored.pendingWork().length,1);
      const service=plugin.service({
        runtime,
        people:{current:()=>({id:"owner"}),resourceId:()=>"ref",check(){}},
        workspace:{bind:()=>({inputHistory:async()=>({items:[]})})},
      });
      const page=await actions.view({service:()=>service.bind({},ref,()=>{})},{});
      assert.equal(page.config.compressionWindowTokens,5);
      assert.equal(page.status,null);
      assert.match(page.error,/原压缩工作/);
      assert.equal(f.requests.length,count);
      return;
    }
    assert.equal(restored.pendingWork().length,0);
    assert.equal(restored.readFrame().artifacts.records.filter(r=>r.type==="block").length,1);
    assert.equal(f.requests.length,count);
  } finally {await release?.();await f.close();}
});
import { fixture, install } from "./helpers/durable-fixture.mjs";

import { bindExtensionService } from "@pakka/client/extensions";

const target = { sessionId: "child", conversationId: "one", key: "default", profile: "default", incarnation: "now" };
const none = { backgroundCount: 0, activeCount: 0, pairCount: 0, reduceCount: 0 };
const applied = { blockIds: [3], blockCount: 1, pairCount: 0, reduceCount: 2 };
const result = { ok: true, message: "done", artifactVersion: "4", applied, remaining: { ...none, backgroundCount: 1 } };

function setup({ flush, status, conversations = [target], check = () => {} } = {}) {
  let reads = 0;
  const service = {
    flush: flush ?? (async () => result),
    config: () => DEFAULT_CONFIG,
    status: status ?? (async () => null),
  };
  const client = createDynamiteWorkbench({
    runtime: {
      view: () => ({ conversations }),
      records: () => ({ get: async () => { reads++; return { version: 0, data: null }; } }),
    },
    resolve: async ref => {
      assert.deepEqual(ref, target);
      return { service, models: [], execution: { mode: "independent" } };
    },
  }).bind(target, "owner", check);
  const context = { target, check, service: () => client, requestId: "original" };
  return {
    reads: () => reads,
    client,
    run: async () => decodeValue(manifest.actions.find(a => a.id === "run").output, await actions.run(context, { kind: "flush" })),
    view: () => actions.view(context, {}),
  };
}

test("real empty flush reaches the UI as a zero change receipt, without a request or refresh", async () => {
  const f = await fixture("webui-empty");
  try {
    await f.start();
    install(f);
    const api = setup({ flush: () => f.service.flush() });
    const receipt = await api.run();
    assert.deepEqual(receipt.target, target);
    assert.equal(receipt.kind, "flush");
    assert.equal(receipt.flush.ok, false);
    assert.match(receipt.flush.message, /nothing/i);
    assert.equal(api.reads(), 0);
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test("the committed receipt survives an unavailable refresh; an unknown write stays unknown", async () => {
  let calls = 0;
  const api = setup({
    flush: async () => { calls++; return result; },
    status: async () => { throw Error("unavailable"); },
  });
  const receipt = await api.run();
  assert.deepEqual(receipt, { target, kind: "flush", flush: result });
  assert.equal(api.reads(), 0);
  assert.ok((await api.view()).error);
  assert.equal(calls, 1);
  await assert.rejects(setup({ flush: async () => { throw Error("lost"); } }).run(), /lost/);
});

test("the original Conversation after 128 others stays selected, including a same-ID sibling", async () => {
  const conversations = Array.from({ length: 128 }, (_, i) => ({ ...target, sessionId: "other-" + i }));
  const api = setup({ conversations });
  await assert.rejects(api.view(), /binding changed/);
  await assert.rejects(api.run(), /binding changed/);
  conversations.push(target);
  assert.deepEqual((await api.view()).target, target);
  assert.deepEqual((await api.run()).target, target);
  conversations[128] = { ...target, incarnation: "replacement" };
  await assert.rejects(api.run(), /binding changed/);
});

test("losing manage permission during resolution or publication prevents the effect or result", async () => {
  let revoked = false, calls = 0;
  const api = setup({
    check: permission => { if (revoked && permission === "manage") throw Error("revoked"); },
    flush: async () => { calls++; revoked = true; return result; },
  });
  await assert.rejects(api.run(), /revoked/);
  await assert.rejects(api.run(), /revoked/);
  assert.equal(calls, 1);
  assert.equal((await api.view()).canConfigure, false);
});

test("view transmits ordinary eligibility separately from candidates and accepts negative net savings", async () => {
  const application = {
    artifactVersion: "3", candidates: { ...none, backgroundCount: 1, activeCount: 1, reduceCount: 3 },
    eligible: { blockCount: 1, pairCount: 0, reduceCount: 2 }, estimatedNetTokens: -32,
  };
  const status = { compression: "idle", blocks: { count: 0, throughStep: 0 }, queue: { count: 3, tokens: 100 } };
  const api = setup({ status: async options => options?.application ? { ...status, application } : status });
  assert.deepEqual((await api.view()).status, { ...status, application });
});

test("lost replies are checked by original request only; wrong targets, actions and late results stay unknown", async () => {
  const { resolveRun } = await import("../src/webui/receipts.ts");
  const trace = [];
  const controller = new AbortController();
  const request = { requestId: "original", kind: "flush" };
  const value = { kind: "flush", target, flush: result };
  const operation = { extension: "dynamite", actorId: "owner", action: "run", requestId: request.requestId, state: "done", value };
  let original = operation;
  const bindings = bindExtensionService({
    async call(input) { trace.push(input.action); throw Error("reply lost"); },
    async operationByRequest(input) {
      trace.push("check");
      assert.deepEqual(input, { extension: "dynamite", requestId: request.requestId, target });
      return original;
    },
  }, {
    personId: "owner", extensionId: "dynamite", serverId: "server", target, signal: controller.signal,
    backend: () => ({ facet: "backend", phase: "ready", manifest, generation: "g" }),
  });
  const resolve = (mode = "check") => resolveRun(bindings, request, mode, controller.signal);
  assert.deepEqual(await resolve("run"), value);
  assert.deepEqual(trace, ["run", "check"]);
  for (const mismatch of [
    { requestId: "different" }, { action: "save" }, { actorId: "another" }, { state: "unknown" },
    { value: { kind: "cancel", target } },
    ...["sessionId", "key", "incarnation", "conversationId", "profile"].map(field => ({
      value: { ...value, target: { ...target, [field]: "other" } },
    })),
  ]) {
    original = { ...operation, ...mismatch };
    assert.equal(await resolve(), null);
  }
  original = operation;
  const late = resolve();
  controller.abort();
  assert.equal(await late, null);
  assert.deepEqual(trace.filter(action => action === "run"), ["run"]);
});

test("configuration lookup uses operation.id, validates the receipt and never reconciles as a side effect", async () => {
  const { checkSave } = await import("../src/webui/receipts.ts");
  const request = { requestId: "client", expectedVersion: 0, target };
  const saved = {
    target: { sessionId: target.sessionId, conversationId: target.conversationId },
    actorId: "owner", requestId: "scoped", version: 1, config: DEFAULT_CONFIG, history: null,
  };
  const base = { action: "save", extension: "dynamite", actorId: "owner", id: "scoped", requestId: "client", state: "unknown" };
  let operation = base, lookup = saved;
  const calls = [];
  const bindings = {
    target, personId: "owner", extensionId: "dynamite",
    async operationByRequest(id) {
      assert.equal(id, "client");
      return operation;
    },
    async call(action, input) {
      calls.push([action, input]);
      return { state: "done", value: lookup };
    },
  };
  const check = () => checkSave(bindings, request, new AbortController().signal);
  assert.deepEqual(await check(), { kind: "stored", receipt: saved });
  assert.deepEqual(calls, [["receipt", { requestId: "scoped" }]]);
  lookup = null;
  assert.equal(await check(), null);
  lookup = { ...saved, target: { ...saved.target, sessionId: "other" } };
  await assert.rejects(check());
  operation = { ...base, state: "done", value: { kind: "saved", receipt: saved } };
  assert.deepEqual(await check(), { kind: "saved", receipt: saved });
  for (const mismatch of [{ actorId: "other" }, { requestId: "other" }, { action: "run" }, { extension: "other" }, { id: "other" }]) {
    operation = { ...base, state: "done", value: { kind: "saved", receipt: saved }, ...mismatch };
    await assert.rejects(check());
  }
  await assert.rejects(checkSave(bindings, { ...request, target: { ...target, sessionId: "sibling" } }, new AbortController().signal));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([action]) => action === "receipt"));
});

test("a reopened page verifies the original incarnation via the SDK and never invokes an old binding", async () => {
  const { resolveRun, checkSave } = await import("../src/webui/receipts.ts");
  const controller = new AbortController();
  const trace = [];
  const value = { kind: "flush", target, flush: result };
  const operation = { extension: "dynamite", actorId: "owner", action: "run", id: "scoped", requestId: "original", state: "done", value };
  const bindings = bindExtensionService({
    async operationByRequest(input) {
      trace.push(input.target);
      assert.deepEqual(input.target, target);
      return input.requestId === "original" ? operation :
        { ...operation, requestId: "save", action: "save", state: "unknown", value: undefined };
    },
    async call(input) {
      trace.push(input.action);
      assert.equal(input.target.incarnation, "next");
      assert.deepEqual(input.input, { requestId: "scoped" });
      return { ...operation, action: "receipt", requestId: input.requestId, value: null };
    },
  }, {
    personId: "owner", extensionId: "dynamite", serverId: "server", target: { ...target, incarnation: "next" },
    signal: controller.signal, backend: () => ({ facet: "backend", phase: "ready", manifest, generation: "g" }),
  });
  const request = { requestId: "original", kind: "flush", target };
  const check = (original, mode = "check") => resolveRun(bindings, original, mode, controller.signal);
  assert.deepEqual(await check(request), value);
  assert.equal(await check(request, "run"), null);
  assert.equal(await check({ ...request, target: { ...target, sessionId: "other" } }), null);
  assert.equal(await checkSave(bindings, { requestId: "save", target, expectedVersion: 0 }, controller.signal), null);
  assert.deepEqual(trace, [target, target, "receipt"]);
});

test("without a usable preview, ordinary status and history remain readable", async () => {
  const status = { compression: "idle", blocks: { count: 0, throughStep: 0 }, queue: { count: 0, tokens: 0 } };
  const service = setup({ status: async options => {
    if (options?.application) throw Error("preview not available");
    return status;
  } });
  assert.deepEqual((await service.view()).status, status);
});

test("the final Backend publication checks receipt access after the domain await", async () => {
  let permission;
  const service = () => ({
    async receipt() { return null; },
    async reconcile() { return null; },
    check(p) { permission = p; throw Error("revoked"); },
  });
  for (const action of ["receipt", "reconcile"]) {
    await assert.rejects(actions[action]({ service }, { requestId: "scoped" }), /revoked/);
    assert.equal(permission, action === "receipt" ? "read" : "manage");
  }
});

test("flush feedback distinguishes partial, full, zero and missing evidence without parsing prose", async () => {
  const { flushSummary } = await import("../src/webui/receipts.ts");
  assert.match(flushSummary(result), /部分.*3 项.*1 项/);
  assert.match(flushSummary({ ...result, remaining: none }), /已应用 3 项/);
  assert.match(flushSummary({ ok: false, message: "success" }), /未应用/);
  assert.match(flushSummary({ ok: true, message: "0 items" }), /已应用.*数量未报告/);
});

test("blocked is scoped to the observed committed input, Session, branch and setup lifetime", async () => {
  const f = await fixture("webui-blocked");
  try {
    const host = await f.start();
    const { sessionId, conversationId, branchId } = host.view();
    const ref = { ...target, sessionId, conversationId };
    let listener;
    let latest = "39", revision = 1, history = [];
    const runtime = {
      observationRevision: () => revision,
      previewConversation: async () => ({ ref, entries: [{ id: latest, conversationId, messages: [{ role: "user" }] }] }),
      view: () => ({ conversations: [ref] }),
      records: () => ({ get: async () => ({ version: 0, data: null }) }),
      catalog: () => ({}), prepareExecution: async () => {}, modelChoices: async () => [],
    };
    const plugin = createDynamitePlugin();
    const observed = {
      ...host, subscribe: fn => { listener = fn; return () => { listener = undefined; }; },
    };
    const bind = () => plugin.setupConversation({ runtime, target: ref, host: observed });
    const service = plugin.service({
      runtime,
      people: { current: () => ({ id: "owner" }), resourceId: () => "ref", check() {} },
      workspace: { bind: () => ({ inputHistory: async () => ({ items: history.map(receipt => ({ receipt })) }) }) },
    });
    const read = async () => (await actions.view({ service: () => service.bind({}, ref, () => {}) }, {})).interruption;
    const committed = { id: "input-1", state: "committed", entryId: "39", sessionId, branchId };
    const blocked = { ...committed, generation: { status: "blocked", reason: "dynamite:capacity-exceeded" } };
    const emit = receipt => listener({ type: "receipt", receipt });
    const dispose = await bind();
    emit(committed);
    emit(blocked);
    assert.deepEqual(await read(), { inputId: "input-1", entryId: "39", status: "blocked", reason: "capacity-exceeded" });
    emit({ ...blocked, generation: { status: "blocked", reason: "private host detail" } });
    assert.equal((await read()).reason, "unspecified");
    latest = "51";
    assert.equal(await read(), null, "a Pocket input produced no Host Client event");
    const pocket = { actorId: "owner", target: ref, id: "pocket", entryId: latest, status: "unanswered", reason: "blocked" };
    history = [pocket];
    assert.deepEqual(await read(), { inputId: "pocket", entryId: latest, status: "blocked", reason: "unspecified" });
    for (const invalid of [{ actorId: "other" }, { status: "done" }, { reason: "aborted" }, { target: { ...ref, incarnation: "earlier" } }]) {
      history = [{ ...pocket, ...invalid }];
      assert.equal(await read(), null);
    }
    history = [pocket];
    runtime.observationRevision = () => revision++;
    assert.equal(await read(), null, "evidence changed during observation");
    runtime.observationRevision = () => revision;
    latest = "39";
    emit({ ...committed, id: "input-2", entryId: "50" });
    emit(blocked);
    assert.equal(await read(), null, "late event for an earlier input");
    for (const stale of [{ branchId: "old" }, { sessionId: "sibling" }]) {
      emit({ ...committed, ...stale });
      emit({ ...blocked, ...stale });
      assert.equal(await read(), null);
    }
    emit(committed);
    emit(blocked);
    listener({ type: "state", phase: "transitioning" });
    assert.equal(await read(), null);
    emit(committed);
    emit(blocked);
    await dispose();
    assert.equal(listener, undefined);
    const disposeAgain = await bind();
    assert.equal(await read(), null);
    await disposeAgain();
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});
