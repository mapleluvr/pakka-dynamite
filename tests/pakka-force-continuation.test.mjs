import { test } from "node:test";
import assert from "node:assert/strict";
// Use the exact provider implementation resolved by this Host (including a nested install).
const hostEntry = import.meta.resolve("@pakka/agent");
const { createModels, createProvider } = await import(import.meta.resolve("@earendil-works/pi-ai", hostEntry));
const oac = await import(import.meta.resolve("@earendil-works/pi-ai/api/openai-completions", hostEntry));
import { fixture, install, seed, SUMMARY } from "./helpers/durable-fixture.mjs";

// The middle rows differ only in the presence of a ready background block.
for (const [mode, repeats, ready, blocked] of [
  ["unknown window", 1000, false, true],
  ["below", 1000, false, false],
  ["without P1", 8450, false, true],
  ["P1 makes room", 8450, true, false],
  ["above", 10000, false, true],
  ["applied", 10000, true, true],
]) {
  test("Force around a tool effect: " + mode, async () => {
    const unknown = mode === "unknown window";
    let stage = "seed", effects = 0;
    const f = await fixture("force-" + mode, payload => {
      if (payload.model === "summary-local") return { text: SUMMARY };
      if (stage === "seed") return { text: "SEED " + "z".repeat(540) };
      if (stage === "test") {
        stage = "after";
        return {tools:[{id:"call-1", name:"stamp", arguments:{}}]};
      }
      return { text:"FINISHED" };
    });
    const result = "RESULT:" + "abcd".repeat(repeats);
    try {
      const models = createModels();
      models.setProvider(createProvider({
        id:"local", name:"Local", auth:{apiKey:{name:"Local",resolve:async()=>({auth:{apiKey:"LOCAL-ONLY"}})}},
        api:{"openai-completions":oac}, models:[{
          provider:"local", id:"local-model", name:"Local", api:"openai-completions", baseUrl:f.endpoint,
          input:["text"], reasoning:false, cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:unknown ? 0 : 10000, maxTokens:512,
        }]
      }));
      const setup = {
        models, endpoint:undefined, apiKey:undefined, model:"local/local-model",
        tools:[{name:"stamp", description:"One local effect", parameters:{type:"object",properties:{}},
          async execute(){ ++effects; return result; }}]
      };
      const host = await f.start(setup);
      const user = await seed(host);
      const { service, binding } = install(f, {
        applicationMode:"agent", compressionMaxOutputTokens:128, forceThresholdPercentage:90, autoCompress:ready,
      });
      if (ready) {
        await service.compress();
        service.configure({ autoCompress:false });
      }
      const before = binding.readFrame().artifacts.version;
      const start = f.requests.length;
      stage = "test";
      const input = await user.submit({key:"final", text:"Test A"});
      await host.waitForIdle();
      if (unknown) {
        assert.equal(effects, 0);
        assert.equal(f.requests.length, start);
        assert.equal(host.view().phase, "ready");
        assert.deepEqual(user.receipt(input.id).generation, {status:"blocked", reason:"dynamite:capacity-unknown"});
        for (const forceThresholdPercentage of [90, null]) {
          service.configure({forceThresholdPercentage});
          const status = await service.status({application:true});
          assert.equal(status.occupancy, undefined);
          assert.ok(status.application);
          assert.deepEqual(JSON.parse(JSON.stringify(status)), status);
        }
        assert.equal(f.requests.length, start);
        return;
      }
      assert.equal(effects,1);
      assert.equal(f.requests.length-start, blocked ? 1 : 2);
      assert.equal(host.view().phase,"ready",host.view().lastError);
      const receipt = user.receipt(input.id);
      assert.equal(receipt.state,"committed");
      if (blocked) assert.deepEqual(receipt.generation,{status:"blocked", reason:"dynamite:capacity-exceeded"});
      else {
        const wire = JSON.stringify(f.requests.at(-1).messages);
        assert.ok(wire.includes(result));
        assert.equal(wire.includes("[Compaction:"), ready);
      }
      const frame = binding.readFrame();
      const results = frame.projection.flatMap(e=>e.messages).filter(m=>m.role==="toolResult");
      assert.equal(results.length,1);
      assert.equal(results[0].toolCallId,"call-1");
      assert.equal(results[0].content[0].text,result);
      if (ready) {
        assert.notEqual(frame.artifacts.version,before);
        const trigger = frame.artifacts.records.filter(r=>r.type==="cursor").at(-1).lastTrigger;
        assert.equal(trigger.cause,"force");
        assert.ok(trigger.appliedBlockIds.length);
      }
      assert.equal(service.configure({forceThresholdPercentage:null}).forceThresholdPercentage,null);
      const file = host.view().sessionFile;
      const sent = f.requests.length;
      service.dispose();
      await host.dispose();
      const reopened = await f.start({...setup, reopenSessionFile:file});
      const fresh = install(f, {applicationMode:"agent", autoCompress:false, forceThresholdPercentage:90});
      await reopened.waitForIdle();
      const current = fresh.binding.readFrame();
      assert.equal(current.sessionId, frame.sessionId);
      assert.equal(current.leafId, frame.leafId);
      assert.equal(current.artifacts.version, frame.artifacts.version);
      const restored = current.projection.flatMap(e=>e.messages).filter(m=>m.role==="toolResult");
      assert.deepEqual(restored, results);
      assert.equal(f.requests.length, sent);
      assert.equal(effects,1);
    } finally {await f.close();}
  });
}
