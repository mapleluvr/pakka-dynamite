import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamiteSidekick } from "../src/sidekick.ts";

function fixture() {
  const rows = new Map();
  const records = {
    async get(key, check) {
      check();
      return structuredClone(rows.get(key) ?? { key, version: 0, data: null });
    },
    async commit(input, check) {
      check();
      for (const r of input.reads)
        if ((rows.get(r.key)?.version ?? 0) !== r.version)
          throw Error("conflict");
      for (const w of input.writes)
        rows.set(w.key, {
          key: w.key,
          version: (rows.get(w.key)?.version ?? 0) + 1,
          data: structuredClone(w.data),
        });
    },
  };
  return { records };
}
test("sidekick persists one notice per condition, rearms after clearance and distinguishes settled from task completion", async () => {
  const f = fixture(),
    options = { ...f, key: "conversation", check() {} };
  let s = createDynamiteSidekick(options);
  const event = {
    kind: "settled",
    revision: "material-v1",
    needsAttention: true,
    description: "Unresolved decision in source material",
    taskComplete: false,
  };
  const first = await s.observe(event);
  assert.equal(first.taskComplete, false);
  assert.match(first.text, /settled/);
  assert.equal((await s.observe(event)).id, first.id);
  s = createDynamiteSidekick(options);
  assert.equal((await s.current()).id, first.id);
  await s.observe({ ...event, needsAttention: false });
  assert.equal(await s.current(), null);
  assert.notEqual((await s.observe(event)).id, first.id);
});
test("unknown active delivery is reconciled by original identity without replay, including after reopen", async () => {
  const f = fixture();
  let calls = 0,
    status = "unknown",
    allowed = true;
  const options = {
    ...f,
    key: "conversation",
    check() {
      if (!allowed) throw Error("revoked");
    },
    delivery: {
      async submit() {
        calls++;
        throw Error("connection lost");
      },
      async receipt() {
        return status;
      },
    },
  };
  let s = createDynamiteSidekick(options);
  await s.observe({
    kind: "threshold",
    revision: "band",
    needsAttention: true,
    description: "Near watermark",
  });
  await s.deliver();
  assert.equal(calls, 1);
  s = createDynamiteSidekick(options);
  await s.deliver();
  assert.equal(calls, 1);
  status = "delivered";
  await s.deliver();
  assert.equal((await s.current()).delivery, "delivered");
  allowed = false;
  await assert.rejects(s.current(), /revoked/);
});
