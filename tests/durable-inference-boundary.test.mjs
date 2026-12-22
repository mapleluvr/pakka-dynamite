import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRuntime } from "@pakka/agent";
import { createDynamite, DEFAULT_STRATEGY_ID } from "../index.ts";
import { fixture, next } from "./helpers/durable-fixture.mjs";

test("governed inference: no returned attempt receipt cannot become artifact adoption or poison later main input", async () => {
 const f = await fixture("missing-inference-receipt"); let runtime, service;
 try {
  runtime = await createRuntime({cwd:f.cwd,dataDir:f.dataDir,endpoint:f.endpoint,model:"main-local",apiKey:"local-only",limits:{maxConversations:4,maxPrimaryAttempts:64,maxAuxiliaryAttempts:8},inference:{models:[{key:"summary",model:"summary-local",endpoint:f.endpoint,apiKey:"local-summary-only",contextWindow:16000,maxTokens:512}],policies:[{strategyId:DEFAULT_STRATEGY_ID,modelKeys:["summary"],maxCalls:1,maxJobCalls:1,maxOutputTokens:64,timeoutMs:5000}]}});
  const ref=await runtime.createConversation({key:"A"}),host=await runtime.conversation(ref);
  const user=host.connect("operator",["input.submit"]);
  for(let i=1;i<=5;i++) await next(host,user,"SOURCE-"+i);
  const owner=host.connect("strategy-owner",["real_context.write","context_artifacts.write","model.infer"]);
  owner.activateStrategy({id:DEFAULT_STRATEGY_ID,hooks:["real_context.write","context_artifacts.write"]});
  const binding=owner.bindStrategy(DEFAULT_STRATEGY_ID);
  service=createDynamite(binding,{config:{applicationMode:"automatic",forceThresholdPercentage:null,autoCompress:true,protectedTail:{steps:2,tokens:1},compressionWindowTokens:1,compressionMaxWindowTokens:60000,compressionModel:"summary",compressionAttemptsPerModel:1,compressionMaxOutputTokens:64}});
  await service.compress(); assert.equal(f.requests.filter(r=>r.model==="summary-local").length,1);
  assert.equal((await service.flush()).ok,true);
  service.configure({autoCompress:false});
  for(let i=6;i<=9;i++) await next(host,user,"FRESH-SOURCE-"+i);
  const before=binding.readFrame().artifacts;
  service.configure({autoCompress:true,compressionInstructions:"fresh source plan after exact spend"});
  await service.compress();
  // A refused call has no SDK attempt ID. It must not be laundered into an
  // adoption or an apparent persistence failure; retained sources stay usable.
  await service.status();
  assert.deepEqual(binding.readFrame().artifacts,before);
  assert.equal(f.requests.filter(r=>r.model==="summary-local").length,1);
  await next(host,user,"MAIN-AFTER-EXHAUSTED-SUMMARY"); await service.waitForCompression();
  await service.status();
  assert.equal(host.view().phase,"ready"); assert.equal(runtime.view().phase,"ready");
  assert.equal(runtime.view().budget.auxiliaryAttempts,1);
  assert.equal(f.requests.filter(r=>r.model==="summary-local").length,1);
  await writeFile(join(f.root,"governed-boundary.json"),JSON.stringify({before,after:binding.readFrame().artifacts,runtime:runtime.view()},null,2));
 } finally {service?.dispose();await runtime?.close();await f.close();}
});
