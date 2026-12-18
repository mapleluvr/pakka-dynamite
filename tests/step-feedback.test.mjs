import assert from "node:assert/strict";
import { test } from "node:test";
import * as api from "../index.ts";
import { spentCallRanges } from "../src/step-feedback.ts";

const entry = (ordinal, message) => ({ ordinal, entryId: "e" + ordinal, messages: [message] });
const start = entry(1, { role: "user", content: "inspect" });
const tools = (n, ids, input, output = 200) =>
  entry(n, {
    role: "assistant",
    provider: "trusted",
    model: "x",
    api: "local",
    stopReason: "toolUse",
    usage: { input, cacheRead: 600, cacheWrite: 100, output },
    content: ids.map((id) => ({ type: "toolCall", name: "read", id, arguments: { file: id } })),
  });
const result = (n, id, size = 3) =>
  entry(n, {
    role: "toolResult",
    toolName: "read",
    toolCallId: id,
    isError: false,
    content: [{ type: "text", text: "data".repeat(size) }],
  });
const request = (entries, options = {}) => ({
  entries,
  scope: "session/model/template",
  remind: true,
  trustUsage: ({ provider }) => provider === "trusted",
  ...options,
});

const pluginBatch = () => {
  const a = tools(2, ["script", "meta"], 300, 9200);
  const [big, small] = a.messages[0].content;
  big.name = "ctx_diagram";
  big.arguments = { graph: { chunks: [{ custom: "body".repeat(9000) }] } };
  small.name = "other_ext";
  const first = result(3, "meta"),
    second = result(5, "script");
  first.messages[0].toolName = small.name;
  second.messages[0].toolName = big.name;
  return [start, a, first, second];
};

test("a later duplicate native id cannot leave an old per-call size or yield a spurious step delta", () => {
  const a = pluginBatch(),
    render = api.createStepFeedback();
  render(request([start]));
  assert.match(render(request(a)).get("e5"), /args #2/);
  const next = [...a, tools(6, ["meta"], 9620), result(7, "meta")];
  assert.doesNotMatch([...render(request(next)).values()].join(), /step #|review group|args #2/);
});

test("a plugin can fan out beyond the individual tag cap; never widen a sparse group", () => {
  const ids = Array.from({ length: 14 }, (_, i) => "node" + i);
  const a = tools(2, ids, 500);
  a.messages[0].content[0].arguments = { schema: "data".repeat(8500) };
  const dense = ids.map((id, i) => result(i + 3, id));
  const sparse = ids.map((id, i) => result(2 * i + 4, id));
  const hints = (results) =>
    [
      ...api
        .createStepFeedback()(request(append([start, a, ...results])))
        .values(),
    ].join();
  assert.match(hints(dense), /review group #2-16:/);
  assert.doesNotMatch(hints(sparse), /review group/);
});

test("third-party nested arguments and trusted output are immediate, per-call and independent of the result", () => {
  const entries = pluginBatch(),
    render = api.createStepFeedback();
  const before = structuredClone(entries);
  let calls = 0;
  const opts = {
    countText: (s) => {
      if (s.startsWith('{"graph"')) {
        calls++;
        return 8756;
      }
      return 2;
    },
  };
  const h = render(request(entries, opts));
  assert.equal(h.has("e3"), false);
  assert.match(h.get("e5"), /args #2\/1 8756 tok/);
  assert.match(h.get("e5"), /assistant #2 output 9200 tok/);
  assert.doesNotMatch(h.get("e5"), /review/);
  assert.doesNotMatch(h.get("e5"), /body|graph|script|text |step #/);
  assert.deepEqual(render(request(entries, opts)), h);
  assert.equal(calls, 1);
  assert.deepEqual(entries, before);
  const local = render(request(entries, { scope: "other", trustUsage: undefined }));
  assert.match(local.get("e5"), /args #2\/1 ~90\d\d tok/);
  assert.doesNotMatch(local.get("e5"), /output/);
  const noNumbers = render(request(append(entries), { showTokenHints: false }));
  assert.match(noNumbers.get("e7"), /review group #2-3,#5.*ctx_reduce/);
  assert.doesNotMatch(noNumbers.get("e7"), /tok|output|args #/);
  assert.equal(render(request(entries, { showTokenHints: false, remind: false })).size, 0);
});

test("parallel calls have independent sizes; output alone is never a reduction recommendation", () => {
  const entries = pluginBatch();
  entries[1].messages[0].content[1].arguments = { plan: ["ping".repeat(2500)] };
  const h = api.createStepFeedback()(request(entries));
  assert.match(h.get("e3"), /args #2\/2 ~25\d\d tok/);
  assert.doesNotMatch(h.get("e3"), /output|review/);
  assert.match(h.get("e5"), /args #2\/1 ~90\d\d tok.*output/);
  const tiny = [start, tools(2, ["a"], 500, 9500), result(3, "a")];
  const only = api.createStepFeedback()(request(tiny));
  assert.match(only.get("e3"), /assistant #2 output 9500/);
  assert.doesNotMatch(only.get("e3"), /args |review/);
  assert.equal(api.createStepFeedback()(request(entries, { maxHintChars: 3 })).size, 0);
});

test("review only the remainder of explicit result marks; hide other exclusions and recheck the tail", () => {
  const entries = append(pluginBatch());
  const materials = {
    results: new Set(["e3", "e5"]),
    steps: new Map([["e2", { arguments: 8900, reasoning: 1100, pair: true, selective: true }]]),
  };
  const opts = { materials, hidden: new Set(["e5"]), pending: new Set(["e3"]) };
  const hints = (overrides = {}) =>
    [...api.createStepFeedback()(request(entries, { ...opts, ...overrides })).values()].join();
  const shown = hints();
  assert.match(shown, /review group #2:/);
  assert.match(shown, /8900 args.*1100 reasoning.*results marked.*ctx_reduce.*ctx_compress.*resultTag 5.*Reasoning:2/);
  assert.doesNotMatch(shown, /review group #2-/);
  assert.doesNotMatch(hints({ showTokenHints: false }), /8900|1100/);
  for (const id of ["e2", "e3", "e5"])
    assert.doesNotMatch(hints({ protectedIds: new Set([id]) }), /review group/);
  assert.doesNotMatch(hints({ pending: new Set(["e2", "e3"]) }), /review group/);
  materials.results.delete("e5");
  assert.doesNotMatch(hints(), /review group/);
  assert.match(hints({ hidden: new Set() }), /review group #2,#5:/);
  assert.doesNotMatch(hints({ hidden: new Set(), materials: undefined }), /review group/);
});

test("explicitly spent small calls fold without metering; source, result and protection still matter", () => {
  const entries = [start, tools(2, ["a"], 300), result(3, "a")];
  const items = entries.slice(1).map((e) => ({
    label: "#" + e.ordinal, target: { kind: "message", entryId: e.entryId },
  }));
  const mark = (ids) => api.planReduction(items, [], { pending: [], applied: [] }, new Set(), entries, ids)
    .accepted.map((a) => a.target);
  const ordinary = mark(), signed = mark(new Set(["e2"]));
  assert.ok(ordinary[0].callGroup);
  assert.deepEqual(ordinary, signed);
  const fold = (state, protectedIds = []) => spentCallRanges(entries, state, new Set(protectedIds), new Set()).length;
  assert.equal(fold(ordinary.slice(0, 1)), 0);
  assert.equal(fold(ordinary, ["e3"]), 0);
  assert.equal(fold(ordinary), 1);
  entries[2].messages[0].content[0].text += " changed";
  assert.equal(fold(signed), 0);
});

test("no group recommendation for partial, ambiguous, failed, multimodal or pending calls", () => {
  for (const mutate of [
    (a) => a.pop(),
    (a) => a.push(structuredClone(a[2])),
    (a) => {
      a[2].messages[0].isError = true;
    },
    (a) => {
      a[2].messages[0].toolName = "mismatch";
    },
    (a) => {
      a[1].messages[0].content[1].id = "script";
    },
    (a) => {
      a[1].messages[0].stopReason = "aborted";
    },
    (a) => {
      a[3].messages[0].content.push({ type: "image", data: "img" });
    },
    (a) => {
      a[1].messages[0].content[1].name = a[2].messages[0].toolName = "ctx_reduce";
    },
    (a) => {
      a.splice(2, 0, entry(10, { role: "user", content: "intervene" }));
    },
  ]) {
    const entries = pluginBatch();
    mutate(entries);
    assert.doesNotMatch(
      [
        ...api
          .createStepFeedback()(request(append(entries)))
          .values(),
      ].join(),
      /review group/,
      String(mutate),
    );
  }
  for (const key of ["hidden", "pending"]) {
    const entries = append(pluginBatch()),
      render = api.createStepFeedback();
    render(request(entries));
    assert.doesNotMatch(
      [...render(request(entries, { [key]: new Set(["e3"]) })).values()].join(),
      /review group/,
    );
  }
});

test("local text is immediate; adjacent usage describes the previous batch once, only on the next result", () => {
  const render = api.createStepFeedback();
  const a = [start],
    b = [...a, tools(2, ["a", "b"], 300), result(3, "b", 1500), result(5, "a", 2500)];
  const c = [...b, tools(6, ["c"], 4100), result(7, "c")];
  c[4].messages[0].usage.cacheRead += 400;
  const original = structuredClone(c);
  render(request(a));
  const sizes = render(request(b));
  assert.match(sizes.get("e3"), /text ~1500 tok/);
  assert.match(sizes.get("e5"), /text ~2500 tok/);
  assert.doesNotMatch([...sizes.values()].join(), /step|review/);
  const hints = render(request(c));
  assert.equal(hints.get("e5"), sizes.get("e5"));
  assert.match(hints.get("e7"), /step #2 \+4200 tok; output 200; results #3,#5 ~4000/);
  assert.deepEqual(render(request(c)), hints);
  const next = render(request([...c, tools(8, ["d"], 4700), result(9, "d")]));
  assert.equal(next.get("e7"), hints.get("e7"));
  assert.deepEqual(c, original);
});

test("no attribution across changed projections, broken pairs, unknown usage, errors or injected input", () => {
  for (const alter of [
    (b, c) => {
      b.scope = c.scope = "other";
    },
    (b) => {
      b.entries[0].messages[0].content = "edited";
    },
    (_b, c) => {
      c.hidden = new Set(["e1"]);
    },
    (b) => {
      b.entries[1].messages[0].usage.output = undefined;
    },
    (b) => {
      b.entries[1].messages[0].usage.cacheWrite = -1;
    },
    (b) => {
      b.entries[1].messages[0].usage.cacheRead = 0.5;
    },
    (_b, c) => {
      c.entries[3].messages[0].usage.input = 400;
    },
    (_b, c) => {
      c.entries[3].messages[0].model = "y";
    },
    (_b, c) => {
      c.entries[3].messages[0].api = "other";
    },
    (_b, c) => {
      c.entries[3].messages[0].stopReason = "error";
    },
    (b) => {
      b.entries[2].messages[0].toolCallId = "missing";
    },
    (b) => {
      b.entries[2].messages[0].content.push({ type: "image", data: "123" });
    },
    (b) => {
      b.entries.splice(1, 0, entry(11, { role: "user", content: "interrupt" }));
    },
    (_b, c) => {
      delete c.trustUsage;
    },
    (_b, c) => {
      c.trustUsage = () => false;
    },
  ]) {
    const render = api.createStepFeedback();
    render(request([start]));
    const b = request([structuredClone(start), tools(2, ["a"], 300), result(3, "a", 4000)]);
    const c = request([...b.entries, tools(4, ["b"], 4500), result(5, "b")]);
    alter(b, c);
    render(b);
    assert.doesNotMatch([...render(c).values()].join(), /step/, String(alter));
  }
});

test("an explicit local encoder counts the text only, caches the prefix and degrades safely", () => {
  const render = api.createStepFeedback();
  let calls = 0;
  const entries = [start, tools(2, ["a"], 300), result(3, "a", 3000)];
  const opts = {
    countText: (text) => {
      calls++;
      assert.equal(text, "data".repeat(3000));
      return 1729;
    },
  };
  assert.match(render(request(entries, opts)).get("e3"), /text 1729 tok/);
  render(request([...entries, tools(4, ["b"], 5000)], opts));
  assert.equal(calls, 1);
  for (const value of [NaN, -1, 1.5, undefined, Infinity]) {
    assert.match(
      api
        .createStepFeedback()(request(entries, { countText: () => value }))
        .get("e3"),
      /text ~3000 tok/,
    );
  }
  assert.match(
    api
      .createStepFeedback()(
        request(entries, {
          countText: () => {
            throw Error();
          },
        }),
      )
      .get("e3"),
    /text ~3000 tok/,
  );
});

test("a later short receipt carries bounded, actionable candidates from eligible old results", () => {
  const render = api.createStepFeedback();
  const entries = [
    start,
    tools(2, ["a", "b", "c", "d", "e", "f"], 300),
    result(3, "a", 7000),
    result(4, "b", 8000),
    result(5, "c", 9000),
    result(6, "d", 3000),
    result(7, "e", 2750),
    result(8, "f", 2500),
  ];
  entries.find((e) => e.ordinal === 6).messages[0].isError = true;
  const options = { pending: new Set(["e4"]), hidden: new Set(["e5"]) };
  const more = append(entries);
  const first = render(request(more, options));
  assert.equal(first.has("e5"), false);
  const line = first.get("e10");
  assert.match(line, /review #3,#7,#8.*ctx_reduce/);
  assert.doesNotMatch(line, /#[456]/);
  assert.ok(line.length < 200);
  assert.deepEqual(render(request(more, options)), first);
  options.pending.add("e3");
  assert.doesNotMatch([...render(request(more, options)).values()].join(), /review/);
  assert.doesNotMatch(
    [
      ...api
        .createStepFeedback()(request(entries, { remind: false }))
        .values(),
    ].join(),
    /review/,
  );
});

test("a parallel housekeeping call or failure cannot mask useful results or become a suggestion", () => {
  const render = api.createStepFeedback();
  const a = [start, tools(2, ["a", "b", "c"], 300), result(3, "a", 9000), result(4, "b"), result(5, "c")];
  a[1].messages[0].content[1].name = a[3].messages[0].toolName = "ctx_reduce";
  a[4].messages[0].isError = true;
  const more = append(a);
  const hints = render(request(more));
  assert.match(hints.get("e7"), /review #3:/);
  assert.equal(hints.has("e4"), false);
  assert.equal(hints.has("e5"), false);
  assert.deepEqual(render(request(more)), hints);
  assert.doesNotMatch(
    [
      ...render(
        request([...a, entry(6, { role: "user", content: "continue" })], { pending: new Set(["e3"]) }),
      ).values(),
    ].join(),
    /review/,
  );
});

test("medium plugin inputs accumulate even when each label is too small to show", () => {
  const entries = [start];
  for (let i = 0; i < 11; i++) {
    const id = "graph" + i,
      a = tools(2 * i + 2, [id], 100),
      r = result(2 * i + 3, id, 1);
    const call = a.messages[0].content[0];
    call.name = r.messages[0].toolName = "build_graph";
    call.arguments = { plan: { nodes: ["part".repeat(800)] } };
    entries.push(a, r);
  }
  const hints = api.createStepFeedback()(request(append(entries)));
  assert.equal(hints.size, 1);
  assert.match(hints.get("e25"), /review group #2-3/);
  assert.doesNotMatch(hints.get("e25"), /args |output|text /);
});

test("many moderately sized results accumulate even when individual sizes are suppressed", () => {
  const entries = [start];
  for (let i = 0; i < 12; i++)
    entries.push(tools(2 * i + 2, ["a" + i], 300), result(2 * i + 3, "a" + i, 200));
  const hints = api.createStepFeedback()(request(append(entries)));
  assert.equal(hints.size, 1);
  assert.match(hints.get("e27"), /review/);
  assert.doesNotMatch(hints.get("e27"), /text/);
});

test("batch receipt is compact, duplicate targets are inert and invalid fragments stay visible", () => {
  const candidates = [1, 2, 3, 4, 5].map((i) => ({
    label: "#" + i,
    target: { kind: "message", entryId: "e" + i },
  }));
  const state = { pending: [candidates[3].target], applied: [candidates[4].target] };
  const receipt = api.planReduction(
    candidates,
    [{ label: "#99", reason: "unknown ordinal" }],
    state,
    new Set(["e3"]),
  );
  assert.deepEqual(receipt.accepted, candidates.slice(0, 3));
  const text = api.reductionText(receipt, ["?"]);
  assert.match(text, /queued 3 item\(s\): #1-3.*protected.*#3.*already queued: #4.*already applied: #5/);
  assert.match(text, /unparsed: \?.*rejected: #99/);
});

test("hide numbers independently from review and restart usage observation on re-enable", () => {
  const render = api.createStepFeedback();
  const a = [start, tools(2, ["a"], 300), result(3, "a", 9000)];
  const b = [...a, tools(4, ["b"], 9500), result(5, "b", 9000)];
  const off = { showTokenHints: false };
  render(request([start], off));
  render(request(a, off));
  const onlyReview = render(request(b, off));
  assert.equal(onlyReview.size, 1);
  assert.match(onlyReview.get("e5"), /review/);
  assert.doesNotMatch(onlyReview.get("e5"), /text |step |tok\]/);
  const c = [...b, tools(6, ["c"], 18700), result(7, "c")];
  const on = render(request(c));
  assert.match(on.get("e3"), /text ~9000/);
  assert.doesNotMatch([...on.values()].join(), /step #/);
  assert.equal(render(request(c, { ...off, remind: false })).size, 0);
});

test("insufficient hint budget drops the optional feedback and breaks the sample chain", () => {
  const render = api.createStepFeedback();
  render(request([start]));
  const b = [start, tools(2, ["a"], 300), result(3, "a", 9000)];
  assert.equal(render(request(b, { maxHintChars: 5 })).size, 0);
  const c = [...b, tools(4, ["b"], 9500), result(5, "b")];
  assert.doesNotMatch([...render(request(c)).values()].join(), /step #/);
});

const append = (entries, size = 1) => {
  const n = entries.at(-1).ordinal + 1;
  return [...entries, tools(n, ["call" + n], 300), result(n + 1, "call" + n, size)];
};

test("same ten reads: timely queuing is quiet; unattended older material returns on a short receipt", () => {
  const tidy = api.createStepFeedback(),
    backlog = api.createStepFeedback();
  let entries = [start];
  const pending = new Set(),
    notices = [];
  for (let i = 1; i <= 10; i++) {
    entries = append(entries, 9000);
    const id = entries.at(-1).entryId;
    const quiet = tidy(request(entries, { pending }));
    assert.match(quiet.get(id), /text ~9000/);
    assert.doesNotMatch([...quiet.values()].join(), /review/);
    pending.add(id);
    const hints = backlog(request(entries));
    assert.deepEqual(backlog(request(entries)), hints);
    const reviews = [...hints.values()].filter((v) => v.includes("[review"));
    assert.ok(reviews.length <= 1);
    if (hints.get(id).includes("[review")) {
      assert.ok(i > 1);
      const text = hints.get(id).split("[review ")[1];
      assert.ok(!text.split(":")[0].includes("#" + entries.at(-1).ordinal));
      notices.push(text);
    }
  }
  assert.ok(notices.length >= 2 && notices.length <= 5, notices);
  assert.ok(notices.filter((t) => t.split(":")[0].includes("#3")).length >= 2, notices);
  assert.ok(
    notices.some((t) => /firm|urgent/.test(t)),
    notices,
  );
});

test("unseen or reintroduced versions need a reading opportunity; empty pressure carriers cannot silence the next tool", () => {
  const render = api.createStepFeedback(),
    big = append([start], 9000);
  const hidden = new Set(["e3"]);
  render(request(big, { hidden }));
  const more = append(big);
  assert.doesNotMatch([...render(request(more)).values()].join(), /review/);
  assert.match(render(request(append(more))).get("e7"), /review #3/);
  const opened = api.createStepFeedback();
  const pressure = {
    target: 8000,
    projected: 9100,
    steps: 0,
    scheduled: 0,
    minimum: 1100,
    recommended: 3767,
  };
  opened(request([start], { pressure, resume: true }));
  assert.match(opened(request(big, { pressure, resume: true })).get("e3"), /pressure.*narrow/);
});

test("maturity needs a successful later step; protection, removal and cancellation re-evaluate old candidates", () => {
  const big = append([start], 9100),
    later = append(big);
  const render = api.createStepFeedback();
  for (const key of ["hidden", "protectedIds", "pending"]) {
    const hints = api.createStepFeedback()(request(later, { [key]: new Set(["e3"]) }));
    assert.doesNotMatch([...hints.values()].join(), /review/);
  }
  const failed = structuredClone(later);
  failed[3].messages[0].stopReason = "error";
  assert.doesNotMatch([...render(request(failed)).values()].join(), /review/);
  const h = render(request(later));
  assert.match(h.get("e5"), /review #3:.*ctx_reduce/);
  assert.doesNotMatch([...render(request(later, { pending: new Set(["e3"]) })).values()].join(), /review/);
  assert.doesNotMatch(
    [...render(request(later, { scope: "fork", protectedIds: new Set(["e3"]) })).values()].join(),
    /review/,
  );
});

const targetReview = { target: 200000, ceiling: 217600, current: 178419, ready: 121724, imminent: true };

test("assess the target once before application, even with no backlog and ample queued savings", () => {
  const render = api.createStepFeedback();
  let entries = append([start]);
  const show = (extra = {}) => [...render(request(entries, { targetReview, ...extra })).values()].join(" ");
  const first = show();
  assert.match(first, /review target:.*pending edits may apply soon.*178419.*200000.*121724.*217600/i);
  assert.match(first, /only if.*work.*suggest.*higher target.*user.*cost/i);
  assert.doesNotMatch(first, /minimum|sweep|ctx_reduce|narrow|save/);
  assert.equal(show(), first);
  for (let i = 1; i <= 6; i++) {
    entries = append(entries);
    assert.doesNotMatch(show({ targetReview: {
      ...targetReview, current: 178419 + i * 500, imminent: i !== 2, ready: 121724 + i,
    } }), /higher target/);
  }
  entries = append(entries);
  show({ targetReview: { ...targetReview, current: 110000, imminent: false } });
  entries = append(entries);
  assert.match(show(), /higher target/);
  assert.doesNotMatch(show({ targetReview: undefined }), /higher target/);
  assert.doesNotMatch(JSON.stringify(entries), /higher target/);
});

test("a single receipt carries both reviews without spending a suppressed preflight", () => {
  const big = append([start], 9000);
  const entries = append(big);
  for (const extra of [{}, { pressure: api.pressureFor(195000, 200000, 1800, 0) }]) {
    const render = api.createStepFeedback();
    const merged = () => render(request(entries, { targetReview, ...extra })).get("e5");
    const line = merged();
    assert.match(line, /review #3:.*ctx_reduce.*higher target/);
    assert.equal(line.match(/\[review /g).length, 1);
    assert.equal(merged(), line);
  }
  const call = (render, rows, opts) => [...render(request(rows, { targetReview, ...opts })).values()].join(" ");
  const short = append([start]);
  for (const opts of [{ remind: false }, { maxHintChars: 40 }, { resume: true },
    { hidden: new Set(["e3"]) }, { pending: new Set(["e3"]) }]) {
    const render = api.createStepFeedback();
    assert.doesNotMatch(call(render, short, opts), /higher target/);
    assert.match(call(render, append(short)), /higher target/);
  }
  const hidden = call(api.createStepFeedback(), short, { showTokenHints: false });
  assert.match(hidden, /higher target/);
  assert.doesNotMatch(hidden, /\d/);
  const managed = append([start]);
  managed[1].messages[0].content[0].name = managed[2].messages[0].toolName = "ctx_reduce";
  const render = api.createStepFeedback();
  assert.doesNotMatch(call(render, managed), /higher target/);
  assert.match(call(render, append(managed)), /higher target/);
});

test("a target preview respects the review switches, capacity budget and fresh receipt boundary", () => {
  const big = append([start], 9000);
  const entries = append(big);
  const ordinary = api.createStepFeedback()(request(entries));
  const chars = [...ordinary.values()].reduce((n, s) => n + s.length + 1, 0);
  const render = api.createStepFeedback();
  const show = (rows, opts = {}) => render(request(rows, { targetReview, ...opts }));
  assert.deepEqual(show(entries, { maxHintChars: chars }), ordinary);
  const next = append(entries);
  const sent = show(next);
  assert.equal([...sent.values()].join().match(/\[review /g)?.length, 1);
  assert.match(sent.get("e7"), /higher target/);
  assert.deepEqual(show(next), sent);
  assert.doesNotMatch([...show(append(next), { remind: false }).values()].join(), /review/);

  for (const tweak of [
    e => e.messages[0].isError = true,
    e => e.messages[0].content.push({ type: "image", data: "" }),
    e => e.messages[0].toolCallId = "unpaired",
  ]) {
    const example = append([start]);
    tweak(example.at(-1));
    assert.equal(api.createStepFeedback()(request(example, { targetReview })).size, 0);
  }
  const resumed = api.createStepFeedback();
  for (let i = 0; i < 3; i++)
    assert.equal(resumed(request(append([start]), { targetReview, resume: true })).size, 0);
  const recent = append(append([start]));
  assert.match(resumed(request(recent, { targetReview, resume: true })).get("e5"), /higher target/);
});

test("a shared preview on parallel calls uses one plain receipt and preserves earlier text", () => {
  const entries = [start, tools(2, ["log", "sibling"], 500), result(3, "sibling"), result(4, "log")];
  const render = api.createStepFeedback();
  const pending = new Set(["e4"]);
  const show = () => render(request(entries, { targetReview, pending }));
  assert.equal(show().size, 1);
  assert.match(show().get("e3"), /higher target/);
  assert.equal(render(request(append(entries), { targetReview, pending })).size, 0);
});

test("pressure shares one suggestion; a covered minimum never triggers by itself", () => {
  const entries = append(append([start], 9000));
  const pressure = {
    target: 150000,
    projected: 162000,
    scheduled: 8000,
    steps: 5,
    minimum: 4000,
    recommended: 54000,
  };
  const hints = api.createStepFeedback()(request(entries, { pressure }));
  const line = hints.get("e5");
  assert.match(line, /review #3:.*5 steps.*162000.*150000.*8000.*4000.*54000/);
  assert.equal((line.match(/\[review/g) ?? []).length, 1);
  const protectedIds = new Set(["e3"]);
  const show = (p) =>
    [
      ...api
        .createStepFeedback()(request(entries, { protectedIds, pressure: p }))
        .values(),
    ].join();
  assert.match(show(pressure), /narrow/);
  assert.doesNotMatch(show({ ...pressure, minimum: 0, scheduled: 48000, recommended: 14000 }), /review/);
});

test("do not keep prompting when the stock stops growing; a new branch or reopen can warm up silently", () => {
  let entries = append(append([start], 9000));
  const render = api.createStepFeedback();
  assert.match(render(request(entries)).get("e5"), /review/);
  for (let i = 0; i < 8; i++) entries = append(entries);
  assert.doesNotMatch([...render(request(entries)).values()].join(), /review/);
  const reopened = api.createStepFeedback();
  assert.doesNotMatch([...reopened(request(entries, { resume: true })).values()].join(), /review/);
});

test("remaining pressure survives an unrelated reduction that changes the prefix", () => {
  const render = api.createStepFeedback();
  const a = append(append([start], 9000));
  render(request(a, { resume: true }));
  const pressure = {
    target: 150000,
    projected: 162000,
    steps: 5,
    scheduled: 8000,
    minimum: 4000,
    recommended: 54000,
  };
  const line = render(request(append(a), { pressure, hidden: new Set(["e3"]), resume: true })).get("e7");
  assert.match(line, /pressure;.*scheduled 8000.*minimum 4000.*narrow/);
});

test("a protected receipt is a carrier, not a target; repeat projections stay stable", () => {
  const render = api.createStepFeedback(),
    entries = append(append([start], 9000));
  const r = request(entries, { protectedIds: new Set(["e5"]) });
  const first = render(r);
  assert.match(first.get("e5"), /review #3:/);
  assert.deepEqual(render(r), first);
});

test("replaying the same pending snapshot cannot buy unlimited grace", () => {
  const render = api.createStepFeedback();
  let entries = [start];
  const pending = new Set();
  for (let i = 0; i < 4; i++) entries = append(entries, 9000);
  const before = render(request(entries));
  assert.match(before.get("e9"), /firm/);
  pending.add("e3");
  for (let i = 0; i < 7; i++)
    assert.doesNotMatch([...render(request(entries, { pending })).values()].join(), /review/);
  for (let i = 0; i < 3; i++) entries = append(entries, 9000);
  const line = render(request(entries, { pending })).get("e15");
  assert.match(line, /review .*firm/);
  assert.doesNotMatch(line, /#3\b/);
});

test("a pressure episode rearms after relief even if the daily backlog persists", () => {
  const render = api.createStepFeedback(),
    entries = append(append([start], 9000));
  const pressure = {
    target: 150000,
    projected: 162000,
    steps: 5,
    scheduled: 0,
    minimum: 12000,
    recommended: 62000,
  };
  assert.match(render(request(entries, { pressure })).get("e5"), /pressure/);
  const b = append(entries);
  const c = append(b);
  assert.doesNotMatch([...render(request(b)).values()].join(), /pressure/);
  assert.match(render(request(c, { pressure })).get("e9"), /pressure/);
});

test("projection forecasting accepts only trusted, adjacent and plausible usage", () => {
  const entries = [start, tools(2, ["a"], 300), result(3, "a", 9000), tools(4, ["b"], 9500), result(5, "b")];
  assert.equal(api.requestEvidence(entries).sample, undefined);
  assert.equal(api.requestEvidence(entries, () => true).sample, 9200);
  assert.equal(api.requestEvidence(entries, () => true).provenInput, 10200);
  entries[3].messages[0].usage.input = 300000;
  assert.equal(api.requestEvidence(entries, () => true).provenInput, undefined);
  entries[3].messages[0].usage.input = 9500;
  entries[3].messages[0].model = "other";
  assert.equal(api.requestEvidence(entries, () => true).sample, undefined);
});

test("sustained large batches do not replace a reminder every request", () => {
  const render = api.createStepFeedback();
  const a = append(append([start], 9000), 9000);
  const previous = render(request(a));
  assert.match(previous.get("e5"), /review/);
  const hints = render(request(append(a, 9000)));
  assert.equal(hints.get("e5"), previous.get("e5"));
  assert.doesNotMatch(hints.get("e7"), /review/);
});
