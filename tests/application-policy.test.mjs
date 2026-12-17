import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../index.ts";
import { createRequestPlanner } from "../src/application-policy.ts";

test("minimum and optional headroom refer to the same horizon; don't add them", () => {
  for (const [scheduled, minimum, recommended] of [
    [8000, 4000, 54000],
    [12000, 0, 50000],
    [48000, 0, 14000],
  ]) {
    assert.deepEqual(api.pressureFor(144000, 150000, 3600, scheduled), {
      target: 150000,
      projected: 162000,
      steps: 5,
      scheduled,
      minimum,
      recommended,
    });
  }
  assert.equal(api.pressureFor(144000, 150000, undefined, 0), undefined);
  assert.equal(api.pressureFor(144000, undefined, 9000, 0), undefined);
  assert.equal(api.pressureFor(144000, 150000, undefined, -9000).minimum, 3000);
});

function observe(plan, step, opts = {}) {
  const before = ["old", "kept", ...Array.from({ length: step }, (_, i) => "batch" + i)];
  return plan({
    scope: "route",
    path: before,
    success: step ? "assistant" + step : undefined,
    current: before,
    after: ["omitted", ...before.slice(1)],
    ready: ["a"],
    tokens: 140000,
    window: 204000,
    threshold: { mode: "tokens", tokens: 150000 },
    queueLimit: 30000,
    queued: 0,
    net: 500,
    ...opts,
  });
}

test("under target: hold indefinitely even past both limits; only explicit pressure spends the batch", () => {
  for (const [net, queued] of [[20000, 70000], [45000, 0]]) {
    const plan = api.createApplicationPlanner();
    for (let i = 0; i < 128; i++) {
      const decision = observe(plan, i, { tokens: i < 64 ? 80000 : 140000, net, queued });
      assert.equal(decision.apply, false, "step " + i);
      assert.equal(decision.pressure, undefined);
    }
    const paid = observe(plan, 128, { tokens: 140000, growth: 3000, net, queued });
    assert.equal(paid.reason, "pressure");
    assert.equal(paid.pressure.scheduled, net);
  }
});

test("a target check leads forecast application by one request without changing its timing", () => {
  for (const net of [600, 18000]) {
    const plan = api.createApplicationPlanner();
    const run = (n, overrides) => observe(plan, n, { tokens: 137000 + n * 2000, growth: 2000, net, ...overrides });
    assert.equal(run(0).targetReview?.imminent, false);
    const before = run(1);
    assert.equal(before.apply, false);
    assert.equal(before.pressure, undefined);
    assert.deepEqual(before.targetReview, {
      current: 139000, target: 150000, ceiling: 163200, ready: net, imminent: true,
    });
    assert.deepEqual(run(1).targetReview, before.targetReview);
    const due = run(2);
    assert.equal(due.reason, "pressure");
    assert.equal(due.pressure.scheduled, net);
    assert.equal(due.targetReview, undefined);
  }
});

test("only a viable ordinary batch with real target headroom warrants a preview", () => {
  const run = (opts) => observe(api.createApplicationPlanner(), 1, {
    tokens: 139000, growth: 2000, net: 9000, ...opts,
  });
  for (const opts of [
    { window: undefined }, { window: 187500 }, { ready: [] }, { net: 0 }, { net: -1 },
    { after: ["old", "kept", "batch0"] }, { tokens: 155000 }, { tokens: 190000 },
  ]) assert.equal(run(opts).targetReview, undefined, JSON.stringify(opts));
  assert.equal(run({ threshold: { mode: "percentage", percentage: 80 } }).targetReview, undefined);
  const near = run({ growth: undefined, tokens: 148500 });
  assert.equal(near.apply, false);
  assert.equal(near.targetReview.imminent, true);
  assert.equal(run({ growth: undefined, tokens: 145000 }).targetReview.imminent, false);
  assert.equal(run({ growth: undefined, tokens: 149900 }).reason, "pressure");
  const plan = api.createApplicationPlanner();
  observe(plan, 0);
  const ride = observe(plan, 1, {
    tokens: 139000, growth: 2000, current: ["other", "kept", "x"], after: ["other", "omitted", "x"],
  });
  assert.equal(ride.reason, "ride");
  assert.equal(ride.targetReview, undefined);
});

test("a rising five-step forecast cannot hide a smaller current deficit", () => {
  const plan = api.createApplicationPlanner();
  const opts = { threshold: { mode: "tokens", tokens: 200000 }, window: 272000, growth: 1101 };
  observe(plan, 0, { ...opts, ready: [], tokens: 199000 });
  const d = observe(plan, 1, { ...opts, tokens: 205150, net: 7952 });
  assert.equal(d.reason, "pressure");
  assert.equal(d.pressure.minimum, 2703);
  assert.equal(d.pressure.scheduled, 7952);
});

test("recover useful space near the target; do not dribble tiny edits at a stable high waterline", () => {
  const plan = api.createApplicationPlanner();
  assert.equal(observe(plan, 0, { tokens: 148975, net: 4096 }).apply, false);
  assert.equal(observe(plan, 1, { tokens: 149500, net: 200 }).apply, false);
  assert.equal(observe(plan, 2, { tokens: 149500, net: 3000 }).reason, "pressure");
  const high = api.createApplicationPlanner();
  observe(high, 1, { tokens: 158000, ready: [] });
  assert.equal(observe(high, 2, { tokens: 158000, net: 2200 }).reason, "pressure");
});

test("percentage can establish low occupancy without a window; absent evidence retains fallback", () => {
  const opts = { threshold: { mode: "percentage", percentage: 65 }, window: undefined, queued: 80000 };
  const plan = api.createApplicationPlanner();
  for (let i = 0; i < 6; i++) assert.equal(observe(plan, i, { ...opts, percent: 30 }).apply, false);
  assert.equal(observe(plan, 6, opts).reason, "volume");
});

test("known low occupancy can ride only a compatible change, never a retry or a loss", () => {
  for (const [net, success, reason] of [[45000, "new", "ride"], [45000, undefined, undefined], [-300, "new", undefined]]) {
    const plan = api.createApplicationPlanner();
    observe(plan, 0, { ready: [] });
    const r = observe(plan, 1, { tokens: 80000, success, net, queued: 60000,
      current: ["edited", "kept", "x"], after: ["edited", "omitted", "x"] });
    assert.equal(r.reason, reason);
  }
});

test("sustained pressure: wait follows the oldest eligible item, not projections or new work", () => {
  const apply = api.createApplicationPlanner();
  const plan = input => apply({ ...input, tokens: 155000 });
  observe(plan, 0, { ready: [] });
  for (let i = 0; i < 12; i++) assert.equal(observe(plan, 0).apply, false);
  assert.equal(observe(plan, 1, { ready: ["b"] }).apply, false);
  assert.equal(observe(plan, 2, { ready: ["b", "c"] }).apply, false);
  assert.equal(observe(plan, 3, { ready: ["b", "c", "d"] }).apply, false);
  assert.equal(observe(plan, 4, { ready: ["b", "e"] }).reason, "wait");
  assert.equal(observe(plan, 5, { scope: "other" }).waited, 0);
});

test("only ride a known rewrite inside its affected suffix, never ordinary appends", () => {
  for (const [before, after, ride] of [
    [["old", "changed", "x"], ["old", "omitted", "x"], true],
    [["old", "changed", "x"], ["omitted", "changed", "x"], false],
    [["old", "kept", "x"], ["old", "omitted", "x"], false],
  ]) {
    const plan = api.createApplicationPlanner();
    observe(plan, 0, { ready: [] });
    assert.equal(observe(plan, 1, { current: before, after }).apply, ride);
  }
});

test("threshold, net savings, high-water batching and urgency are independent", () => {
  const plan = api.createApplicationPlanner();
  assert.equal(observe(plan, 1, { net: 35000 }).apply, false);
  assert.equal(observe(plan, 2, { tokens: 152000 }).apply, true);
  // Previously applied work stays out. Re-introducing "old" here really would be a rewrite.
  assert.equal(
    observe(plan, 3, {
      tokens: 153000,
      current: ["omitted", "kept", "batch0", "batch1", "batch2"],
      after: ["omitted", "omitted", "batch0", "batch1", "batch2"],
    }).apply,
    false,
  );
  assert.equal(observe(plan, 4, { tokens: 199000 }).apply, true);
  assert.equal(observe(plan, 5, { ready: [], tokens: 199000 }).apply, false);
  assert.equal(
    observe(plan, 6, { scope: "other", tokens: 144000, net: 8000, growth: 3600 }).pressure.minimum,
    4000,
  );
});

test("an accepted input from a different loadout never seeds the current capacity or trend", () => {
  const plan = createRequestPlanner();
  const run = (step, scope, route, prompt) =>
    plan({
      scope,
      entries: Array.from({ length: step }, (_, i) => ({ entryId: "a" + (i + 1) })),
      evidence: { success: "a" + step, route, provenInput: prompt, sample: 3600 },
      current: [{ role: "user" }],
      after: [{ role: "user" }],
      weight: () => 1000,
      usage: { tokens: 140000, contextWindow: 100000 },
      config: { threshold: { mode: "percentage", percentage: 65 }, queueThresholdTokens: 30000 },
      blocks: [],
      targets: [],
      queued: 0,
    }).pressure;
  assert.equal(run(1, "A", "x", 120000).target, 65000);
  assert.equal(run(2, "A", "x", 120000).target, 78000);
  assert.equal(run(2, "B", "x", 120000).target, 65000);
  assert.equal(run(3, "B", "x", 110000).target, 71500);
  assert.equal(run(4, "B", "y", 90000).target, 65000);
  assert.equal(run(5, "B", "y", 90000).steps, 0);
  assert.equal(run(6, "B", "y", 90000).steps, 5);
});

test("a known full-prefix break can ride on the first target-model request; a scope reset alone cannot", () => {
  const plan = createRequestPlanner();
  const current = [{ role: "user", content: "abc" }];
  const input = {
    scope: "A", entries: [{ entryId: "m" }], evidence: {}, current, after: [],
    weight: m => m.content.length, usage: { contextWindow: 100000 },
    config: { threshold: { mode: "percentage", percentage: 65 }, queueThresholdTokens: 30000 },
    blocks: [], targets: [{ kind: "message", entryId: "m" }], queued: 3,
  };
  assert.equal(plan(input).apply, false);
  assert.equal(plan({ ...input, scope: "new-settings" }).apply, false);
  const cold = { ...input, scope: "B", prefixInvalidated: true };
  assert.equal(plan({ ...cold, after: current }).apply, false);
  assert.equal(plan({ ...cold, after: [{ role: "user", content: "longer" }] }).apply, false);
  const decision = plan(cold);
  assert.equal(decision.reason, "ride");
  assert.equal(decision.residentTokens, 0);
  assert.equal(decision.earliestChange, 0);
  assert.equal(plan({ ...input, scope: "B" }).apply, false);
});

test("a changed timestamp or plugin-private details cannot manufacture a prefix ride", () => {
  const plan = createRequestPlanner();
  const run = (i, content) =>
    plan({
      scope: "model",
      entries: Array.from({ length: i }, (_, k) => ({ entryId: String(k) })),
      evidence: { success: String(i) },
      current: [
        { role: "user", timestamp: i, content, details: { private: BigInt(i) } },
        { role: "user", content: "body" },
      ],
      after: [
        { role: "user", timestamp: i, content },
        { role: "user", content: "" },
      ],
      weight: (m) => m.content.length,
      usage: { tokens: 1000, contextWindow: 100000 },
      config: { threshold: { mode: "percentage", percentage: 65 }, queueThresholdTokens: 30000 },
      blocks: [],
      targets: [{ kind: "message", entryId: "b" }],
      queued: 40,
    });
  assert.equal(run(1, "original").apply, false);
  assert.equal(run(2, "original").apply, false);
  assert.equal(run(3, "changed").reason, "ride");
});

test("an opted-in material counter estimates both projections and caches unchanged text", () => {
  const plan = createRequestPlanner();
  let calls = 0;
  const common = { role: "user", content: "body" };
  const args = {
    scope: "model",
    entries: [{ entryId: "entry" }],
    evidence: {},
    current: [common, { role: "user", content: "x".repeat(3000) }],
    after: [common],
    weight: () => 4,
    materialText: (m) => m.content,
    countText: (text) => {
      calls++;
      return text.length;
    },
    usage: { tokens: 162000, contextWindow: 204000 },
    config: { threshold: { mode: "tokens", tokens: 150000 }, queueThresholdTokens: 30000 },
    blocks: [{ blockId: 1 }],
    targets: [],
    queued: 0,
  };
  const decision = plan(args);
  assert.equal(decision.pressure.scheduled, 3000);
  assert.equal(decision.residentTokens, 4);
  plan({ ...args, current: [common], targets: [], blocks: [] });
  assert.equal(calls, 2);
});

test("percent-only observations may trigger without inventing a token deficit", () => {
  const plan = api.createApplicationPlanner();
  const decision = observe(plan, 1, {
    window: undefined,
    percent: 70,
    threshold: { mode: "percentage", percentage: 65 },
  });
  assert.equal(decision.apply, true);
  assert.equal(decision.pressure, undefined);
});

test("a small ready saving covering the last gap overrides high-water batching", () => {
  const plan = api.createApplicationPlanner();
  observe(plan, 1, { tokens: 150100, ready: [] });
  const covered = observe(plan, 2, { tokens: 150500, net: 600 });
  assert.equal(covered.apply, true);
  assert.equal(covered.pressure.minimum, 0);
});

test("a single accepted prompt cannot supply a missing window or lower an absolute target", () => {
  const plan = api.createApplicationPlanner();
  const opts = { window: undefined, provenInput: 1000, tokens: 9000, ready: [] };
  assert.equal(
    observe(plan, 1, { ...opts, threshold: { mode: "percentage", percentage: 65 } }).pressure,
    undefined,
  );
  assert.equal(observe(plan, 2, opts).apply, false);
  assert.equal(observe(plan, 3, { ...opts, tokens: 160000 }).pressure.minimum, 10000);
});

test("the oldest wait survives failed steps and a failed request cannot earn an extra pass", () => {
  const plan = api.createApplicationPlanner();
  const steps = [1, 2, 2, 2, 3, 4];
  const result = steps.map((n, i) => observe(plan, n, i === 2 ? { success: undefined } : {}).waited);
  assert.deepEqual(result, [0, 1, 1, 1, 2, 3]);
});

test("growth needs comparable steps after a rewrite, and ready work is credited once", () => {
  const plan = api.createApplicationPlanner();
  const opts = { tokens: 144000, sample: 3600, ready: [] };
  observe(plan, 1, opts);
  assert.equal(observe(plan, 2, opts).pressure, undefined);
  const decision = observe(plan, 3, { ...opts, ready: ["item"], net: 8000 });
  assert.equal(decision.pressure.minimum, 4000);
  assert.equal(decision.pressure.scheduled, 8000);
  const changed = (i) => ({
    ...opts,
    current: ["omitted", "kept", ...Array.from({ length: i }, (_, n) => "batch" + n)],
  });
  assert.equal(observe(plan, 4, changed(4)).pressure, undefined);
  assert.equal(observe(plan, 5, changed(5)).pressure, undefined);
  assert.equal(observe(plan, 6, changed(6)).pressure.minimum, 12000);
});

test("route-bound accepted input only calibrates the soft target and resets on route change", () => {
  const plan = api.createApplicationPlanner(),
    threshold = { mode: "percentage", percentage: 65 };
  const sample = { window: 100000, tokens: 130000, threshold, provenInput: 120000 };
  assert.equal(observe(plan, 1, sample).pressure.target, 78000);
  assert.equal(observe(plan, 2, { ...sample, provenInput: undefined }).pressure.target, 78000);
  assert.equal(
    observe(plan, 3, { ...sample, provenInput: undefined, scope: "other" }).pressure.target,
    65000,
  );
});
