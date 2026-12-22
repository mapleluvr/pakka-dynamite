import { test } from "node:test";
import assert from "node:assert/strict";
// Use the exact provider implementation resolved by this Host (including a nested install).
const hostEntry = import.meta.resolve("@pakka/agent");
const { createModels, createProvider } = await import(import.meta.resolve("@earendil-works/pi-ai", hostEntry));
const oac = await import(import.meta.resolve("@earendil-works/pi-ai/api/openai-completions", hostEntry));
import { fixture, install, seed, SUMMARY } from "./helpers/durable-fixture.mjs";

for (const mode of ["below", "above", "applied"]) {
  test("Force after one tool effect: " + mode, async () => {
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
    const result = "RESULT:" + "abcd".repeat(mode === "below" ? 1000 : 10000);
    try {
      const models = createModels();
      models.setProvider(createProvider({
        id:"local", name:"Local", auth:{apiKey:{name:"Local",resolve:async()=>({auth:{apiKey:"LOCAL-ONLY"}})}},
        api:{"openai-completions":oac}, models:[{
          provider:"local", id:"local-model", name:"Local", api:"openai-completions", baseUrl:f.endpoint,
          input:["text"], reasoning:false, cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:10000, maxTokens:512,
        }]
      }));
      const host = await f.start({
        models, endpoint:undefined, apiKey:undefined, model:"local/local-model",
        tools:[{name:"stamp", description:"One local effect", parameters:{type:"object",properties:{}},
          async execute(){ ++effects; return result; }}]
      });
      const user = await seed(host);
      const { service, binding } = install(f, {
        applicationMode:"agent", compressionMaxOutputTokens:128, forceThresholdPercentage:90, autoCompress:mode==="applied",
      });
      if (mode === "applied") {
        await service.compress();
        service.configure({ autoCompress:false });
      }
      const before = binding.readFrame().artifacts.version;
      const start = f.requests.length;
      stage = "test";
      const input = await user.submit({key:"final", text:"Test A"});
      await host.waitForIdle();
      assert.equal(effects,1);
      assert.equal(f.requests.length-start,mode==="below"?2:1);
      assert.equal(host.view().phase,"ready",host.view().lastError);
      const receipt = user.receipt(input.id);
      assert.equal(receipt.state,"committed");
      if (mode !== "below") assert.deepEqual(receipt.generation,{status:"blocked", reason:"dynamite:capacity-exceeded"});
      const frame = binding.readFrame();
      const results = frame.projection.flatMap(e=>e.messages).filter(m=>m.role==="toolResult");
      assert.equal(results.length,1);
      assert.equal(results[0].toolCallId,"call-1");
      assert.equal(results[0].content[0].text,result);
      if (mode === "applied") {
        assert.notEqual(frame.artifacts.version,before);
        const trigger = frame.artifacts.records.filter(r=>r.type==="cursor").at(-1).lastTrigger;
        assert.equal(trigger.cause,"force");
        assert.ok(trigger.appliedBlockIds.length);
      }
      assert.equal(service.configure({forceThresholdPercentage:null}).forceThresholdPercentage,null);
      assert.equal(effects,1);
    } finally {await f.close();}
  });
}
