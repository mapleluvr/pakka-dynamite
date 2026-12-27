import { test } from "node:test";
import assert from "node:assert/strict";
import { pairView, decodePairRecord, originalField } from "../src/tool-pairs.ts";

const call = { a: "long", b: "keep", c: "see", items: [true, 32, null, { "a/b~": "leaf" }] };
const entry = (ordinal, m) => ({ entryId: "e" + ordinal, ordinal, messages: [m] });
function setup() {
  const visible = [
    entry(1, {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "text", text: "Explanation" },
        ...["foo", "bar"].map((id) => ({
          type: "toolCall",
          id,
          name: "plugin",
          arguments: structuredClone(call),
        })),
      ],
    }),
    ...["bar", "foo"].map((id, i) =>
      entry(i + 2, {
        role: "toolResult",
        toolCallId: id,
        toolName: "plugin",
        isError: false,
        content: [{ type: "text", text: id + "-id" }],
      }),
    ),
  ];
  const s = {
    visible,
    alignmentEntries: visible,
    visibleIds: new Set(["e1", "e2", "e3"]),
    protectedIds: new Set(),
    leafId: "e3",
    state: {
      pairRecords: [],
      appliedPairIds: new Set(),
      pending: [],
      applied: [],
      blocks: new Map(),
      committedBlockIds: new Set(),
    },
  };
  const view = () => pairView(s);
  function queue(edits, id = "op") {
    const { receipt, record } = view().submit({ id, edits }, "now");
    if (record) s.state.pairRecords.push(decodePairRecord(JSON.parse(JSON.stringify(record))));
    return receipt.edits.map((e) => e.state);
  }
  function apply() {
    for (const key of view().ready) s.state.appliedPairIds.add(key);
  }
  return { s, view, queue, apply };
}
test("recheck the native source separately from carrier permissions, including stale hooks", async () => {
  const {projectToolHistory}=await import("../src/core/index.ts");
  const {s,view,queue,apply}=setup();
  queue([patch]); apply();
  const edited=view().ranges;
  const messages=s.visible.flatMap(e=>e.messages);
  const run=(allowArguments,actual=messages)=>projectToolHistory({
    entries:s.visible,messages:actual,edited,visible:s.visibleIds,protectedIds:s.protectedIds,
    covered:new Map(),reduced:new Set(),allowArguments:()=>allowArguments
  });
  const immutable=run(false);
  assert.equal(immutable.fallback.get("e1"),"fixed-call");
  assert.equal(immutable.spent.size,3);
  assert(!("evidence" in immutable.spent.get("e1")));
  assert.equal(run(true).patchesById.get("e1").content[1].arguments.a,"notes");
  const changed=structuredClone(messages);
  changed[2].content[0].text="corrected after planning";
  for (const allow of [true,false]) {
    const checked=run(allow,changed);
    assert.equal(checked.fallback.size,0);
    assert.equal(checked.patchesById.size,0);
    assert.equal(checked.spent.size,0);
  }
  assert.equal(run(false,messages.concat(messages[1])).spent.size,0);
});

test("opt-in result overlays: parallel editing preserves explicit pending and applied reductions", () => {
  const { s, view, queue, apply } = setup();
  const first = { kind: "message", entryId: "e2" };
  s.state.applied.push(first);
  assert.deepEqual(queue([patch], "old"), ["rejected"]);
  s.composeResults = true;
  s.state.pending.push({ kind: "message", entryId: "e3" });
  for (const resultTag of [2, 3]) {
    const change = { key: "/result", value: "bring back" };
    assert.deepEqual(queue([{ ...patch, resultTag, changes: [change] }], "blocked" + resultTag), ["rejected"]);
  }
  assert.deepEqual(queue([patch]), ["queued"]);
  apply();
  const payload = () => JSON.parse(view().ranges[0].summary.split("\n")[1]);
  assert.deepEqual(payload().pairs.map((p) => p.result), ["<dynamite-holder>", "foo-id"]);
  s.state.applied.push(s.state.pending.pop());
  assert.deepEqual(queue([{ ...patch, changes: [{ key: "/call/b", value: "later" }] }], "later"), ["queued"]);
  apply();
  const { pairs } = payload();
  assert.deepEqual(pairs.map((p) => p.result), ["<dynamite-holder>", "<dynamite-holder>"]);
  assert.deepEqual(pairs.map((p) => p.call.a), ["long", "notes"]);
  assert.equal(pairs[1].call.b, "later");
  assert.equal(originalField(s.visible, 3, "/result").text, "foo-id");
  s.state.pending.push({ kind: "message", entryId: "e1" });
  assert.equal(view().ranges.length, 0);
  s.state.pending = [];
  s.state.blocks.set(7, { originalBlockIds: ["e2"], change: { id: "reserved" } });
  assert.equal(view().ranges.length, 1);
  assert.deepEqual(queue([replace], "reserved-edit"), ["rejected"]);
});

test("a queued full replacement reserves edits without exposing raw arguments before adoption", () => {
  const { s, view, queue, apply } = setup();
  queue([patch]);
  assert.equal(view().pendingIds.size, 3);
  apply();
  const old = view().ranges;
  assert.equal(old.length, 1);
  s.state.blocks.set(7, { originalBlockIds: ["e1","e2","e3"], change: { id: "next" } });
  assert.deepEqual(view().ranges, old);
  assert.equal(view().pendingIds.size, 0);
  assert.deepEqual(queue([replace], "new"), ["rejected"]);
  s.state.committedBlockIds.add(7);
  assert.equal(view().ranges.length, 0);
  assert.equal(view().receipt("op").edits[0].state, "superseded");
});

const patch = {
  resultTag: 3,
  mode: "patch",
  changes: [
    { key: "/call/a", value: "notes" },
    { key: "/call/items/3/a~1b~0", value: "summary" },
  ],
};
const replace = {
  resultTag: 2,
  mode: "replace",
  changes: [
    { key: "/call/b", keep: true },
    { key: "/result", keep: true },
  ],
};
test("same-name reversed calls: invalid sibling cannot swallow or split a valid pair; compose on the applied view", () => {
  const { s, view, queue, apply } = setup();
  s.protectedIds.add("e2");
  const bad = {
    ...replace,
    changes: [
      { key: "/call/b", value: "lost" },
      { key: "/call/items/0", value: "false" },
    ],
  };
  assert.deepEqual(queue([patch, bad]), ["queued", "rejected"]);
  assert.equal(view().ready.length, 0);
  s.protectedIds.clear();
  assert.equal(view().ready.length, 1);
  apply();
  assert.deepEqual(queue([patch, bad]), ["applied", "rejected"]);
  assert.throws(() => queue([replace]), /identity/i);
  assert.equal(view().ranges.length, 1);
  const parsed = () => JSON.parse(view().ranges[0].summary.split("\n").slice(1).join("\n"));
  assert.equal(parsed().assistantText[0], "Explanation");
  const pair = (n) => parsed().pairs.find((p) => p.resultTag === n);
  assert.equal(pair(3).id, "foo");
  assert.equal(pair(3).call.a, "notes");
  assert.equal(pair(3).call.items[3]["a/b~"], "summary");
  assert.deepEqual(pair(2).call, call);
  assert.equal(pair(2).result, "bar-id");
  assert.deepEqual(
    queue([replace, { ...patch, mode: "replace", changes: [{ key: "/call/a", keep: true }] }], "second"),
    ["queued", "queued"],
  );
  apply();
  assert.equal(pair(3).call.a, "notes");
  assert.equal(pair(3).result, "<dynamite-holder>");
  assert.deepEqual(pair(2).call.items, [true, 32, null, { "a/b~": "<dynamite-holder>" }]);
  assert.equal(pair(2).call.b, "keep");
  assert.equal(pair(2).result, "bar-id");
  assert.equal(originalField(s.visible, 3, "/call/a").text, "long");
  assert.deepEqual(s.visible[0].messages[0].content[1].arguments, call);
  s.visible[0].messages[0].content[1].arguments.a = "changed";
  assert.equal(view().ranges.length, 0);
  assert.equal(view().receipt("second").edits[0].state, "conflict");
});
test("fail closed on malformed pointers, overlapping changes, stale groups, object traversal, duplicate tags and failed results", () => {
  for (const changes of [
    [{ key: "/call/items/01", value: "x" }],
    [{ key: "/call/b", value: "", keep: true }],
    [{ key: "/result/fake", value: "x" }],
    [{ key: "/call/__proto__", keep: true }],
    [{ key: "/call/items", keep: true }, patch.changes[1]],
    [patch.changes[0], patch.changes[0]],
    [{ key: "/call/non~2", value: "x" }],
    [{ key: "/call/items/0", value: "x" }],
    [{ key: "/call/b", value: "x".repeat(70000) }],
  ])
    assert.deepEqual(setup().queue([{ ...patch, changes }]), ["rejected"]);
  assert.deepEqual(setup().queue([patch, patch]), ["rejected", "rejected"]);
  const { s, queue, view } = setup();
  assert.deepEqual(queue([patch]), ["queued"]);
  assert.deepEqual(queue([patch], "again"), ["rejected"]);
  s.visible[2].messages[0].isError = true;
  assert.equal(view().ready.length, 0);
  assert.deepEqual(queue([replace], "bad"), ["rejected"]);
  assert.equal(decodePairRecord({ type: "pair-edit", id: "x", edits: [] }), undefined);
});

test("reordered properties are the same submission; reject ambiguous ordinals, not third-party names", () => {
  const { s, queue, view } = setup();
  for (const r of s.visible[0].messages[0].content.slice(1)) r.name = "ctx_external";
  for (const e of s.visible.slice(1)) e.messages[0].toolName = "ctx_external";
  assert.deepEqual(queue([patch]), ["queued"]);
  const reordered = {
    changes: patch.changes.map(({ key, value }) => ({ value, key })),
    mode: "patch",
    resultTag: 3,
  };
  assert.deepEqual(queue([reordered]), ["queued"]);
  s.visible[1].ordinal = 3;
  assert.deepEqual(queue([replace], "mismatch"), ["rejected"]);
  assert.deepEqual(queue([patch], "ambiguous"), ["rejected"]);
  assert.equal(view().ready.length, 0);
});

test("a non-JSON argument in a retained sibling cannot turn into a different value in edited history", () => {
  for (const value of [new Date(0), Number.NaN, undefined, new Array(2)]) {
    const { s, queue } = setup();
    s.visible[0].messages[0].content[2].arguments.unsafe = [value];
    assert.deepEqual(queue([patch]), ["rejected"]);
    assert.throws(() => originalField(s.visible, 2, "/call/unsafe"), /unavailable/);
  }
});

test("several text parts form one logical result; hidden details cannot become field targets", () => {
  const { s, queue, view, apply } = setup();
  const r = s.visible[1].messages[0];
  r.content = [
    { type: "text", text: "part1" },
    { type: "text", text: "part2" },
  ];
  r.details = { secret: "private-only" };
  assert.deepEqual(queue([replace]), ["queued"]);
  apply();
  assert.equal(originalField(s.visible, 2, "/result").text, "part1\npart2");
  assert.throws(() => originalField(s.visible, 2, "/result/secret"), /unknown/);
  assert.doesNotMatch(view().ranges[0].summary, /private-only/);
});
