import { test } from "node:test";
import assert from "node:assert/strict";
import * as policy from "../src/application-policy.ts";
import { createStepFeedback } from "../src/step-feedback.ts";

test("cleanup range: bounded headroom, explicit percent of trigger, no fabricated trigger", () => {
  for (const [trigger, goal] of [
    [100000,60000], [150000,90000], [176800,106080], [200000,120000], [250000,150000],
    [300000,180000], [312500,187500], [400000,275000], [500000,375000], [681574,511180], [1000000,750000],
  ]) {
    const range = policy.cleanupRange(trigger);
    assert.equal(range.goal, goal);
    assert.equal(range.headroom, trigger - goal);
    assert.equal(range.trigger, trigger);
    assert.ok(goal < range.prepare && range.prepare < range.critical && range.critical < trigger);
  }
  assert.equal(policy.cleanupRange(500001, 60).goal, 300000);
  assert.equal(policy.cleanupRange(250000, 80).goal, 200000);
  for (const bad of [0,1,-1,undefined,NaN,Infinity,2.4]) assert.equal(policy.cleanupRange(bad), undefined);
  for (const bad of [0,-1,100,NaN,Infinity,1.1]) assert.equal(policy.cleanupRange(250000, bad), undefined);
});

const view = (tokens, net) => policy.cleanupReview(policy.cleanupRange(250000), tokens, net);
test("prepare and critical gaps use net ready changes once, even for overshoot or growing replacements", () => {
  assert.equal(view(190000,0).phase,"normal");
  assert.equal(view(215999,32000).phase,"normal");
  assert.equal(view(216000,32000).phase,"prepare");
  assert.equal(view(232000,32000).phase,"critical");
  assert.equal(view(232000,32000).remaining,68000);
  assert.equal(view(255578,22670).remaining,82908);
  assert.equal(view(232000,-500).remaining,100500);
  assert.equal(view(232000,120000).remaining,0);
  assert.equal(view(undefined,0),undefined);
});

function batch(entries, size = 2) {
  const i = entries.length + 1, id = "read" + i;
  const entry = (ordinal, message) => ({ ordinal, entryId: "e"+ordinal, messages: [message] });
  return [...entries, entry(i,{role:"assistant",stopReason:"toolUse",content:[{type:"toolCall",name:"read",arguments:{},id}]}),
    entry(i+1,{role:"toolResult",toolName:"read",toolCallId:id,isError:false,content:[{type:"text",text:"a".repeat(size)}]})];
}
test("cleanup guidance escalates on a new result, distinguishes the goal from ready work and respects controls", () => {
  const feedback = createStepFeedback();
  let entries = batch([], 20000);
  const render = (cleanup,extra={}) => feedback({entries,scope:"a",remind:true,cleanup,...extra}).get(entries.at(-1).entryId) ?? "";
  render(view(180000,0));
  entries = batch(entries);
  const hint = render(view(216000,32000));
  assert.match(hint,/prepare cleanup.*216000.*trigger 250000.*goal 150000.*ready 32000.*68000.*ctx_reduce/);
  assert.doesNotMatch(hint,/gentle|sweep|minimum/);
  assert.equal(render(view(216000,32000)),hint);
  entries = batch(entries);
  assert.doesNotMatch(render(view(217000,32000)),/cleanup/);
  entries = batch(entries);
  assert.match(render(view(232000,32000)),/critical cleanup.*68000/);
  entries = batch(entries);
  assert.doesNotMatch(render(view(233000,110000)),/critical cleanup/);
  entries = batch(entries);
  assert.doesNotMatch(render(view(234000,10),{showTokenHints:false}),/234000|250000|150000|99990/);
  assert.doesNotMatch(render(view(236000,10),{remind:false}),/review/);
});

test("a large remaining gap surfaces additional independent whole groups, without widening or stale picks", () => {
  let entries = [];
  for (const size of [5000,12000,8000,17000,13000,1]) {
    entries = batch(entries);
    entries.at(-2).messages[0].content[0].arguments = { path: "x".repeat(size) };
  }
  const render = createStepFeedback();
  const show = extra => render({ entries, scope:"groups", remind:true, cleanup:view(232000,0),
    protectedIds:new Set(["e8"]), ...extra }).get("e12") ?? "";
  const hint = show({});
  assert.match(hint,/review group #1-2:.*also inspect whole groups separately: #9-10 .*; #3-4 /);
  assert.doesNotMatch(hint, /#5-6|#7-8/);
  assert.equal(show({}),hint);
  assert.doesNotMatch(show({pending:new Set(["e10"])}), /#9-10/);
  for (const cleanup of [view(190000,0),view(232000,99999)]) {
    const shown = createStepFeedback()({entries,scope:"small",remind:true,cleanup}).get("e12");
    assert.doesNotMatch(shown,/also inspect/);
  }
  const quiet = show({showTokenHints:false});
  assert.match(quiet,/also inspect whole groups separately: #9-10; #3-4/);
  assert.doesNotMatch(quiet,/~|tok|args/);
});

test("resume and missing carriers cannot consume the next cleanup notice", () => {
  const f = createStepFeedback();
  const render = entries => f({entries,scope:"b",remind:true,resume:true,cleanup:view(232000,0)});
  const older = batch([], 40000);
  assert.doesNotMatch([...render(older).values()].join(), /review/);
  const blocked = batch(older);
  blocked.at(-1).messages[0].isError = true;
  assert.doesNotMatch([...render(blocked).values()].join(), /review/);
  assert.match(render(batch(blocked)).get("e6"),/critical cleanup/);
});
