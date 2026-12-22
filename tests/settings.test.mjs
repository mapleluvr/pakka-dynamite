import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamiteSettings } from "../src/settings.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { createDynamiteWorkbench } from "../src/workbench.ts";

// An atomic records port isolates settings semantics; SQLite/reopen is also exercised by the installed consumer.
function fixture() {
  const values = new Map(),
    receipts = new Map();
  let lost = false;
  const records = {
    async get(key, check) {
      check();
      return structuredClone(
        values.get(key) ?? { key, version: 0, data: null },
      );
    },
    async receipt(id, check) {
      check();
      return receipts.get(id) ?? null;
    },
    async commit(input, check) {
      check();
      if (receipts.has(input.requestId)) return receipts.get(input.requestId);
      for (const r of input.reads)
        if ((values.get(r.key)?.version ?? 0) !== r.version)
          throw Object.assign(new Error("conflict"), {
            name: "RecordsRequestRefusedError",
            code: "conflict",
          });
      for (const w of input.writes)
        values.set(w.key, {
          key: w.key,
          version: (values.get(w.key)?.version ?? 0) + 1,
          data: structuredClone(w.data),
        });
      const receipt = {
        requestId: input.requestId,
        sequence: receipts.size + 1,
        fingerprint: "port",
      };
      receipts.set(input.requestId, receipt);
      if (lost) {
        lost = false;
        throw new Error("response lost after commit");
      }
      check();
      return receipt;
    },
  };
  return {
    records,
    lose() {
      lost = true;
    },
  };
}
const target = { sessionId: "session", conversationId: "one" };
const request = (requestId, version, percentage) => ({
  requestId,
  expectedVersion: version,
  config: {
    ...structuredClone(DEFAULT_CONFIG),
    threshold: { mode: "percentage", percentage },
  },
});

test("read the original agent policy and receipt without modifying the stored version or accepting legacy writes", async () => {
  const { records } = fixture();
  const bound = createDynamiteSettings({ records }).bind(target, "owner", () => {});
  await bound.save(request("first", 0, 40));
  const get = records.get;
  records.get = async (...args) => {
    const record = await get(...args);
    const config = record.data?.config ?? record.data?.receipt?.config;
    if (config) Object.assign(config, { applicationMode: "agent", forceThresholdPercentage: null });
    return record;
  };
  for (const snapshot of [await bound.read(), await bound.receipt("first")]) {
    assert.equal(snapshot.version, 1);
    assert.equal(snapshot.config.applicationMode, "only-force-push");
    assert.equal(snapshot.config.forceThresholdPercentage, null);
  }
  const legacy = request("legacy", 1, 40);
  legacy.config.applicationMode = "agent";
  await assert.rejects(bound.save(legacy), /Invalid/);
});

test("settings isolate Conversations and preserve exact original receipts across reopen and lost publication", async () => {
  const f = fixture();
  const open = () => createDynamiteSettings({ records: f.records });
  const a = open().bind(target, "owner", () => {});
  f.lose();
  await assert.rejects(a.save(request("first", 0, 40)), /unknown/i);
  const reopened = open().bind(target, "owner", () => {});
  assert.equal((await reopened.read()).config.threshold.percentage, 40);
  assert.equal((await reopened.receipt("first")).version, 1);
  await reopened.save(request("second", 1, 50));
  assert.equal((await reopened.save(request("first", 0, 40))).version, 1);
  assert.equal((await reopened.read()).config.threshold.percentage, 50);
  await assert.rejects(reopened.save(request("first", 0, 60)), /identity/i);
  assert.equal(
    (
      await open()
        .bind({ ...target, conversationId: "two" }, "owner", () => {})
        .read()
    ).version,
    0,
  );
  assert.equal(
    await open()
      .bind(target, "another-person", () => {})
      .receipt("first"),
    null,
  );
});

test("workbench serializes runtime application, keeps receipt reads inert and reconciles saved settings", async () => {
  const f = fixture();
  let current = structuredClone(DEFAULT_CONFIG),
    historyCalls = 0,
    fail = false,
    release,
    entered;
  const waiting = new Promise((resolve) => (entered = resolve)),
    gate = new Promise((resolve) => (release = resolve));
  const service = {
    config: () => current,
    configure: (value) => {
      current = value;
    },
    status: async () => null,
  };
  const binding = {
    service,
    models: [],
    execution: { mode: "independent" },
    configureHistory: async () => {
      historyCalls++;
      if (historyCalls === 1) {
        entered();
        await gate;
      }
      if (fail) throw Error("initialization unavailable");
    },
  };
  const workbench = createDynamiteWorkbench({
    runtime: {
      records: () => f.records,
      view: () => ({ conversations: [target] }),
    },
    resolve: async () => binding,
  });
  const api = workbench.bind(target, "owner", () => {});
  const first = api.save(request("apply-one", 0, 40));
  await waiting;
  const second = api.save(request("apply-two", 1, 50));
  release();
  await Promise.all([first, second]);
  assert.equal(current.threshold.percentage, 50);
  await api.save(request("apply-one", 0, 40));
  assert.equal(current.threshold.percentage, 50);
  fail = true;
  await assert.rejects(
    api.save(request("apply-three", 2, 60)),
    /reconciliation/,
  );
  const before = historyCalls;
  assert.equal((await api.receipt("apply-three")).version, 3);
  await api.read();
  assert.equal(historyCalls, before);
  fail = false;
  await api.reconcile("apply-three");
  assert.equal(current.threshold.percentage, 60);
});

test("settings reject stale writes, invalid configurations and authority lost during an awaited read", async () => {
  const f = fixture();
  let allowed = true;
  const bound = createDynamiteSettings({ records: f.records }).bind(
    target,
    "owner",
    () => {
      if (!allowed) throw Error("revoked");
    },
  );
  await bound.save(request("one", 0, 40));
  await assert.rejects(bound.save(request("stale", 0, 50)), /conflict/i);
  await assert.rejects(
    bound.save({
      ...request("bad", 1, 50),
      config: { ...DEFAULT_CONFIG, compressionAttemptsPerModel: 0 },
    }),
    /invalid/i,
  );
  const port = {
    ...f.records,
    async get(...args) {
      const result = await f.records.get(...args);
      allowed = false;
      return result;
    },
  };
  const revoked = createDynamiteSettings({ records: port }).bind(
    target,
    "owner",
    () => {
      if (!allowed) throw Error("revoked");
    },
  );
  await assert.rejects(revoked.read(), /revoked/);
  allowed = true;
  assert.equal((await bound.read()).version, 1);
});
