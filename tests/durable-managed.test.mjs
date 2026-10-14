import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRuntime } from "@pakka/agent";
import { createDynamite, DEFAULT_STRATEGY_ID } from "../index.ts";
import { fixture, next, wireText } from "./helpers/durable-fixture.mjs";

const grants = ["real_context.write", "context_artifacts.write", "model.infer", "branch.control"];
function install(host, config = {}) {
 const owner = host.connect("same-owner-name", grants);
 owner.activateStrategy({ id: DEFAULT_STRATEGY_ID, hooks: ["real_context.write", "context_artifacts.write"] });
 const binding = owner.bindStrategy(DEFAULT_STRATEGY_ID);
 const service = createDynamite(binding, {config: {protectedTail: {steps: 2,tokens: 1},compressionWindowTokens: 1,compressionMaxWindowTokens: 60000,compressionAttemptsPerModel: 1,compressionModel: "summary",...config}});
 return { owner, binding, service };
}
function runtimeOptions(f, maxCalls = 8) {
 return {cwd: f.root,dataDir: f.dataDir,endpoint: f.endpoint,model: "main-local",apiKey: "local-only",systemPrompt: "MANAGED-SYSTEM",
  limits: {maxConversations: 8,maxPrimaryAttempts: 64,maxAuxiliaryAttempts: 8},
  inference: {models: [{key: "summary",model: "summary-local",endpoint: f.endpoint,apiKey: "local-summary-only",contextWindow: 16000,maxTokens: 512}],policies: [{strategyId: DEFAULT_STRATEGY_ID,modelKeys: ["summary"],maxCalls,maxJobCalls: 1,maxOutputTokens: 128,timeoutMs: 5000}]}};
}
async function seed(host, prefix) {
 const user = host.connect("same-user-name", ["input.submit"]);
 for(let i = 1;i <= 4;i++) await next(host,user,`${prefix}-SOURCE-${i}`);
 return user;
}

test("Durable MAS: same strategy and principals isolate numbering, records and projection across two Conversations",async()=>{
 const f = await fixture("managed-isolation");let runtime,a,b;
 try {
  runtime = await createRuntime(runtimeOptions(f));
  const ar = await runtime.createConversation({key: "a"}),br = await runtime.createConversation({key: "b"});
  const ah = await runtime.conversation(ar),bh = await runtime.conversation(br);
  const au = await seed(ah,"A"),bu = await seed(bh,"B");
  a = install(ah);b = install(bh);
  const af = a.binding.readFrame(),bf = b.binding.readFrame();
  assert.equal(af.sessionId,bf.sessionId);assert.notEqual(af.conversationId,bf.conversationId);assert.notEqual(af.providerSessionId,bf.providerSessionId);
  assert.deepEqual((await a.service.reduce("#1")).accepted.map(item=>item.label),["#1"]);assert.equal((await a.service.flush()).ok,true);
  assert.equal(b.binding.readFrame().artifacts.records.length,0);
  assert.throws(()=>b.binding.artifacts.read(af.basis),/scope|basis|foreign|external|expired/i);
  await next(ah,au,"A-NEXT");const aWire = wireText(f.requests.at(-1));
  assert.match(aWire,/\[#1 omitted\]/);assert.doesNotMatch(aWire,/A-SOURCE-1|B-SOURCE/);
  await next(bh,bu,"B-NEXT");const bWire = wireText(f.requests.at(-1));
  assert.match(bWire,/\[#1\] B-SOURCE-1/);assert.doesNotMatch(bWire,/omitted|A-SOURCE/);
  a.owner.deactivateStrategy(DEFAULT_STRATEGY_ID);
  await next(bh,bu,"B-AFTER-A-REVOKED");assert.match(wireText(f.requests.at(-1)),/\[#1\] B-SOURCE-1/);
  await writeFile(join(f.root,"managed-frames.json"),JSON.stringify({a:af,b:b.binding.readFrame(),runtime:runtime.view()},null,2));
 }finally{a?.service.dispose();b?.service.dispose();await runtime?.close();await f.close();}
});

test("Durable MAS: summary spend is strategy+Session, including second Conversation and closed reopen",async()=>{
 const f = await fixture("managed-budget");let runtime,a,b,c;
 try {
  const options = runtimeOptions(f,1);runtime = await createRuntime(options);
  const ar = await runtime.createConversation({key: "a"}),br = await runtime.createConversation({key: "b"});
  const ah = await runtime.conversation(ar),bh = await runtime.conversation(br);
  await seed(ah,"A");await seed(bh,"B");a = install(ah,{autoCompress:true,compressionMaxOutputTokens:64});b = install(bh,{autoCompress:true,compressionMaxOutputTokens:64});
  await a.service.compress();assert.equal(f.requests.filter(request=>request.model==="summary-local").length,1);
  await b.service.compress();assert.equal(f.requests.filter(request=>request.model==="summary-local").length,1);
  assert.ok(b.binding.readFrame().artifacts.records.some(record=>record.type==="run"&&record.outcome==="failed"));
  assert.equal(b.binding.readFrame().artifacts.records.filter(record=>record.type==="block").length,0);
  assert.equal(runtime.view().budget.auxiliaryAttempts,1);
  const old = b.binding.readFrame(),sessionFile = runtime.view().sessionFile;
  a.service.dispose();b.service.dispose();a=b=undefined;await runtime.close();
  const requestsBeforeReopen = f.requests.length;runtime = await createRuntime({...options,reopenSessionFile:sessionFile});
  assert.equal(f.requests.length,requestsBeforeReopen);
  const reopened = await runtime.conversation(br);b = install(reopened,{autoCompress:true,compressionMaxOutputTokens:64});
  const fresh = b.binding.readFrame();assert.equal(fresh.conversationId,old.conversationId);assert.equal(fresh.providerSessionId,old.providerSessionId);assert.notEqual(fresh.leaseId,old.leaseId);
  assert.throws(()=>b.binding.artifacts.read(old.basis),/scope|basis|foreign|external|expired/i);
  await b.service.compress();assert.equal(f.requests.filter(request=>request.model==="summary-local").length,1);
  // A brand-new plan/Conversation cannot be suppressed merely by B's restored
  // retry gate: it must exercise the previously spent durable Session policy.
  const cr=await runtime.createConversation({key:"c"}),ch=await runtime.conversation(cr);
  await seed(ch,"C");c=install(ch,{autoCompress:true,compressionMaxOutputTokens:64});
  assert.equal(c.binding.readFrame().artifacts.records.length,0);await c.service.compress();
  assert.ok(c.binding.readFrame().artifacts.records.some(record=>record.type==="run"&&record.outcome==="failed"));
  assert.equal(c.binding.readFrame().artifacts.records.filter(record=>record.type==="block").length,0);
  assert.equal(f.requests.filter(request=>request.model==="summary-local").length,1);assert.equal(runtime.view().budget.auxiliaryAttempts,1);
  await writeFile(join(f.root,"budget-reopen.json"),JSON.stringify({old,fresh,postReopenFreshPlan:c.binding.readFrame(),runtime:runtime.view()},null,2));
 }finally{a?.service.dispose();b?.service.dispose();c?.service.dispose();await runtime?.close();await f.close();}
});
