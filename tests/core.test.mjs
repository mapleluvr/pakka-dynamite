import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { projectionPrefix, splitNativePair } from "../src/core/coverage.ts";
import { turnProtection } from "../src/core/protection.ts";

test("a new instruction releases only the temporary hold on atomic steps", () => {
  const tail = new Set(["tail"]);
  const history = ["old", "user", "active", "receipt", "note"];
  const scan = () => turnProtection(history, tail, id => id === "user", id => id === "old" || id === "active" ? id : undefined);
  assert.deepEqual(scan().protectedIds, new Set(["tail", "active"]));
  history.push("user");
  assert.deepEqual(scan().protectedIds, new Set(["tail"]));
  assert.deepEqual(tail, new Set(["tail"]));
});

test("the first refusal stops adoption in host order; no speculative reads after a blocked source", () => {
  const seen = [];
  const blocks = [3, 7, 1].map(blockId => ({blockId}));
  const decision = projectionPrefix(blocks, b => {
    seen.push(b.blockId);
    return b.blockId === 7 ? {ready:false, reason:"changed"} : {ready:true};
  });
  assert.deepEqual(seen,[3,7]);
  assert.deepEqual(decision,{applied:[blocks[0]],pending:[
    {blockId:7,reason:"changed"},{blockId:1,reason:"out-of-prefix"},
  ]});
});

test("a split native pair reports the complete parallel exchange in source order", () => {
  const assistant = {entryId:"a",messages:[{role:"assistant",content:[
    {type:"toolCall",id:"c"},{type:"toolCall",id:"d"},
  ]}]};
  const result = id => ({entryId:id,messages:[{role:"toolResult",toolCallId:id}]});
  const visible = [assistant, result("d"), result("c")];
  assert.equal(splitNativePair([["a","d","c"]],visible),undefined);
  assert.deepEqual(splitNativePair([["a","d"],["c"]],visible),["a","d","c"]);
  assert.deepEqual(splitNativePair([["a","d","c"]],[...visible,{...result("d"),entryId:"again"}]),["a","d","c","again"]);
});

test("ordinal planning separates source facts from frozen delivery, cuts and optional feedback", async () => {
  const {createOrdinalPlan, ordinalHeader, callHint} = await import("../src/core/index.ts");
  const plan = createOrdinalPlan([], {retained:()=>true,delivered:new Map([["a","dest"]])});
  plan.observe("ignored",1,{role:"user",content:"real user"},false);
  plan.observe("a",1,{role:"assistant",content:"actual [#3]"},false);
  plan.observe("b",2,{role:"assistant",content:"stale\n\n[#3]"},false);
  assert.deepEqual(plan.take("out","toolResult"),[]);
  assert.deepEqual(plan.take("old","user",false),[]);
  const addresses = plan.take("dest","user");
  assert.equal(ordinalHeader(4,undefined,addresses),"[#4] [prev assistant: #1,#2; trailing #3 is stale in #2] ");
  assert.equal(ordinalHeader(4,undefined,addresses,new Set(["b"])),"[#4] [prev assistant: #1] ");
  assert.deepEqual(plan.take("next","custom"),[]);
  assert.equal(callHint("#2","[args #2/1 4000 tok]"),"[args #2/1 4000 tok]");
  assert.equal(callHint("#2/2","[args #2/1 4000 tok]"),"[call #2/2] [args #2/1 4000 tok]");
});

test("one host-free core exports window selection, review and route measurements together", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(pkg.exports["./core"]?.import, "./dist/src/core/index.js");
  const core = await import("../src/core/index.ts");
  for (const name of ["createContextReader", "createContextIndex", "planReduction", "pairProjection",
    "createStepFeedback", "selectCompressionWindows", "contextStepsBefore", "materialMeter", "cleanupReview"]) {
    assert.equal(typeof core[name], "function", name);
  }
  const count = core.materialMeter({ weight: () => 1, materialText: m => m.body, countText: text => text.length });
  const current = count.material([{ role: "user", body: "x".repeat(96) }]).total;
  assert.equal(current, 96);
  assert.equal(core.cleanupReview(core.cleanupRange(100, 70), current, 6).goal, 70);
});
