import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import * as agent from "@pakka/agent";
import * as dynamite from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";
import { structuredBlock } from "./helpers/history-fixture.mjs";
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function answer(payload) {
  const input = JSON.parse(
    payload.messages.findLast((m) => m.role === "user").content,
  );
  return {
    tool: "submit_history_book",
    args: {
      title: "Recorded history",
      changes: input.batch.map((item) => ({
        kind: "put",
        value: {
          id: input.newIdPrefix + item.artifactId.slice(0, 16),
          kind: "chapter",
          title: "Event",
          text: item.record.text,
          sources: [{ artifactId: item.artifactId, version: item.ref.version }],
          links: [],
        },
      })),
    },
  };
}
async function setup(reply, configure = () => ({})) {
  const f = await fixture("historian-recovery", reply);
  const config = {
    cwd: f.cwd,
    dataDir: f.dataDir,
    endpoint: f.endpoint,
    model: "main-local",
    apiKey: "local-only",
    limits: {
      maxConversations: 4,
      maxPrimaryAttempts: 8,
      maxAuxiliaryAttempts: 8,
    },
    inference: {
      models: [
        {
          key: "history",
          model: "history-local",
          endpoint: f.endpoint,
          apiKey: "local-only",
          maxTokens: 4096,
          contextWindow: 32000,
        },
      ],
      policies: [
        {
          strategyId: "source",
          modelKeys: ["history"],
          maxCalls: 8,
          maxJobCalls: 2,
          maxOutputTokens: 2048,
          timeoutMs: 10000,
        },
      ],
    },
  };
  let runtime = await agent.createRuntime(config),
    session,
    service,
    version = 0;
  const create = () => {
    const source = runtime.view().conversations[0];
    service = dynamite.createHistorian({
      runtime,
      source,
      strategyId: "source",
      namespace: "history-books",
      actor: { id: "historian", check() {} },
      check() {},
      checkEvidence: "source-read",
      ...configure(runtime),
      modelKey: "history",
      maxCalls: 2,
      maxAttempts: 8,
      openSession: async () =>
        (session ??= await agent.createHistorianSession({
          storageDir: join(f.dataDir, "history-native"),
          toolCallingTolerance: 2,
          unresolvedErrorTolerance: 2,
        })),
    });
  };
  create();
  let binding;
  const bind = () => {
    const owner = runtime.root().connect("writer", ["context_artifacts.write"]);
    owner.activateStrategy({
      id: "source",
      hooks: ["context_artifacts.write"],
    });
    binding = owner.bindStrategy("source");
  };
  bind();
  return {
    f,
    get runtime() {
      return runtime;
    },
    get service() {
      return service;
    },
    async append(text) {
      const result = await binding.artifacts.append(binding.readFrame().basis, {
        expectedVersion: version++,
        records: [structuredBlock(text)],
      });
      assert.equal(result.status, "committed");
    },
    async reopen() {
      const file = runtime.view().sessionFile;
      await service.close();
      await runtime.close();
      await session?.close();
      session = undefined;
      runtime = await agent.createRuntime({
        ...config,
        reopenSessionFile: file,
      });
      create();
      bind();
    },
    async close() {
      await service.close();
      await session?.close();
      await runtime.close();
      await f.close();
    },
  };
}
test("an Agent edit wins against an in-flight Historian candidate; explicit rebase preserves that edit and uses a new finite job", async () => {
  const entered = deferred(),
    release = deferred();
  let calls = 0;
  const f = await setup(async (payload) => {
    if (++calls === 1) {
      entered.resolve();
      await release.promise;
    }
    return answer(payload);
  });
  try {
    await f.service.enable({ from: "future" });
    await f.append("Observed event");
    const pending = f.service.pump();
    await entered.promise;
    const client = f.service.book.connect({ id: "author", check() {} });
    await client.edit({
      requestId: "human-first",
      baseRevision: 0,
      title: "Agent edit",
      changes: [
        {
          kind: "put",
          value: {
            id: "agent-note",
            kind: "note",
            title: "Verified note",
            text: "Keep this confirmed edit",
            sources: [],
            links: [],
          },
        },
      ],
    });
    release.resolve();
    assert.equal((await pending).kind, "blocked");
    const status = await f.service.status();
    assert.ok(status.active);
    assert.equal(
      typeof f.service.resolve,
      "function",
      "Explicit Historian disposition is missing",
    );
    await f.service.resolve({
      requestId: "rebase-original",
      workId: status.active,
      action: "rebase",
      reason: "Use the confirmed Agent edit",
      acknowledgeUnknown: false,
    });
    assert.equal((await f.service.pump()).kind, "published");
    assert.equal(
      (await client.read({ revision: 2, id: "agent-note" })).text,
      "Keep this confirmed edit",
    );
    assert.equal(calls, 2);
    await f.reopen();
    assert.equal((await f.service.status()).running, false);
    assert.equal((await f.service.pump()).kind, "idle");
    assert.equal(calls, 2);
  } finally {
    release.resolve();
    await f.close();
  }
});

test("Historian pause during initial state read prevents dispatch", async () => {
  const f = await setup(answer);
  try {
    await f.service.enable({ from: "future" });
    await f.append("Do not dispatch after pause");
    const pending = f.service.pump(),
      stopping = f.service.pause();
    const [outcome] = await Promise.allSettled([pending, stopping]);
    assert.equal(f.f.requests.length, 0);
    assert.equal(outcome.status, "rejected");
    assert.equal(
      (await f.service.book.connect({ id: "reader", check() {} }).open())
        .revision,
      0,
    );
    assert.equal((await f.service.status()).mode, "paused");
    await f.service.enable({ from: "catch-up" });
    assert.equal((await f.service.pump()).kind, "published");
    assert.equal(f.f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test("paused uncertain native work is never resent on reopen; an acknowledged skip persists its gap before later work proceeds", async () => {
  const entered = deferred(),
    release = deferred();
  let calls = 0;
  const f = await setup(async (payload) => {
    if (++calls === 1) {
      entered.resolve();
      await release.promise;
    }
    return answer(payload);
  });
  try {
    await f.service.enable({ from: "future" });
    await f.append("Uncertain old job");
    const pending = f.service.pump().catch((error) => error);
    await entered.promise;
    const stopping = f.service.pause();
    release.resolve();
    await stopping;
    await pending;
    const before = await f.service.status();
    assert.ok(before.active);
    await f.reopen();
    assert.equal(calls, 1);
    assert.equal((await f.service.pump()).kind, "paused");
    await f.service.enable({ from: "catch-up" });
    await assert.rejects(
      f.service.pump(),
      /unconfirmed|result|complete|Conversation sealed/i,
    );
    assert.equal(calls, 1);
    await assert.rejects(
      f.service.resolve({
        requestId: "skip",
        workId: before.active,
        action: "skip",
        reason: "Operator acknowledges the gap",
        acknowledgeUnknown: false,
      }),
      /acknowledge/i,
    );
    const decision = {
      requestId: "skip",
      workId: before.active,
      action: "skip",
      reason: "Operator acknowledges the gap",
      acknowledgeUnknown: true,
    };
    const receipt = await f.service.resolve(decision);
    await f.reopen();
    assert.deepEqual(await f.service.resolve(decision), receipt);
    assert.equal(calls, 1);
    await f.append("Next confirmed event");
    assert.equal((await f.service.pump()).kind, "published");
    assert.equal(calls, 2);
    const page = await f.service.book
      .connect({ id: "reader", check() {} })
      .search({ query: "Uncertain old job" });
    assert.equal(page.items.length, 0);
  } finally {
    release.resolve();
    await f.close();
  }
});

test("reopened planned work checks execute, Book and only the actual batch at each request sink", async () => {
  let probe = false,
    original,
    refuse,
    checked;
  const sink = [];
  const f = await setup(answer, (runtime) => ({
    check(_actorId, action) {
      if (refuse === action) throw Error("policy refused");
      checked?.add(action);
    },
    checkEvidence(_actorId, target) {
      if (refuse === target.artifactId) throw Error("policy refused");
      checked?.add(target.artifactId);
    },
    runtime: {
      ...runtime,
      historicalWork(options) {
        const work = runtime.historicalWork(options);
        if (!probe) return work;
        return {
          async prepare(plan, guard) {
            if (!original) {
              original = plan;
              throw Error("Test stops after the business plan is durable");
            }
            assert.deepEqual(
              plan,
              original,
              "reopen must use the original request and work identity",
            );
            return work.prepare(plan, guard);
          },
          async run(id, guard) {
            assert.equal(id, original.id);
            const { batch, existing } = JSON.parse(original.request.prompt);
            const artifact = batch[0].artifactId,
              citation = existing[0].sources[0].artifactId;
            assert.notEqual(citation, artifact);
            assert.equal(original.artifacts.length, 2);
            const dispatch = () => {
              guard();
              sink.push(id);
            };
            for (const decision of ["execute", "read", artifact]) {
              refuse = decision;
              assert.throws(dispatch, { code: "denied" });
            }
            refuse = citation;
            for (let round = 0; round < 2; round++) {
              checked = new Set();
              dispatch();
              assert.deepEqual(checked, new Set(["execute", "read", artifact]));
            }
            checked = refuse = undefined;
            return { status: "planned", result: null };
          },
        };
      },
    },
  }));
  try {
    await f.service.enable({ from: "future" });
    await f.append("First chapter with a saved citation");
    assert.equal((await f.service.pump()).kind, "published");
    probe = true;
    await f.append("New batch and prior chapter");
    await assert.rejects(f.service.pump(), /business plan is durable/);
    await f.reopen();
    assert.deepEqual(sink, []);
    assert.equal((await f.service.pump()).kind, "blocked");
    assert.deepEqual(sink, [original.id, original.id]);
    assert.equal(
      f.f.requests.length,
      1,
      "only the first real work calls the local provider",
    );
  } finally {
    await f.close();
  }
});
