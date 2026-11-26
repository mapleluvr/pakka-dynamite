import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import * as agent from "@pakka/agent";
import * as dynamite from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";
import { structuredBlock } from "./helpers/history-fixture.mjs";

function answer(payload) {
  const input = JSON.parse(
    payload.messages.findLast((m) => m.role === "user").content,
  );
  return {
    tool: "submit_history_book",
    args: {
      title: "Conversation history",
      changes: input.batch.map((item) => ({
        kind: "put",
        value: {
          id: input.newIdPrefix + item.artifactId.slice(0, 24),
          kind: "chapter",
          title: "Recorded event",
          text: item.record.text,
          sources: [{ artifactId: item.artifactId, version: item.ref.version }],
          links: [],
        },
      })),
    },
  };
}
test("Historian opt-in keeps passive Book use independent, explicitly catches up pauses and skips disabled intervals only by choice", async () => {
  assert.equal(
    typeof dynamite.createHistorian,
    "function",
    "Dynamite Historian lifecycle is missing",
  );
  const f = await fixture("historian-lifecycle", answer);
  let runtime,
    session,
    service,
    opens = 0,
    executionAllowed = true;
  try {
    runtime = await agent.createRuntime({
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
    });
    const source = runtime.view().conversations[0],
      owner = runtime.root().connect("writer", ["context_artifacts.write"]);
    owner.activateStrategy({
      id: "source",
      hooks: ["context_artifacts.write"],
    });
    const binding = owner.bindStrategy("source");
    let version = 0;
    const append = async (text, structured = true) => {
      const result = await binding.artifacts.append(binding.readFrame().basis, {
        expectedVersion: version++,
        records: [
          structured
            ? structuredBlock(text)
            : { type: "block", verified: true, text },
        ],
      });
      assert.equal(result.status, "committed");
    };
    service = dynamite.createHistorian({
      runtime,
      source,
      strategyId: "source",
      namespace: "history-books",
      batchSize: 1,
      actor: { id: "historian", check() {} },
      check(_id, action) {
        if (action === "execute" && !executionAllowed)
          throw Error("Execute revoked");
      },
      checkEvidence: "source-read",
      modelKey: "history",
      maxCalls: 2,
      maxAttempts: 8,
      openSession: async () => {
        opens++;
        return (session ??= await agent.createHistorianSession({
          storageDir: join(f.dataDir, "historian"),
          toolCallingTolerance: 2,
          unresolvedErrorTolerance: 2,
        }));
      },
    });
    await append("Before opt-in");
    assert.equal((await service.pump()).kind, "disabled");
    assert.equal(opens, 0);
    assert.equal(f.requests.length, 0);
    await service.enable({ from: "future" });
    assert.equal((await service.pump()).kind, "idle");
    assert.equal(opens, 0);
    await append("P1 without sidecars", false);
    assert.equal((await service.pump()).kind, "advanced");
    assert.equal(opens, 0);
    assert.equal(f.requests.length, 0);
    await append("First recorded event");
    assert.equal((await service.pump()).kind, "published");
    assert.equal(f.requests.length, 1);
    assert.equal(
      (await service.book.connect({ id: "reader", check() {} }).open())
        .revision,
      1,
    );
    await service.pause();
    await append("During pause");
    assert.equal((await service.pump()).kind, "paused");
    await service.enable({ from: "catch-up" });
    assert.equal((await service.pump()).kind, "published");
    await service.disable();
    await append("Disabled interval");
    await service.enable({ from: "future" });
    assert.equal((await service.pump()).kind, "idle");
    await append("After explicit re-enable");
    assert.equal((await service.pump()).kind, "published");
    const book = service.book.connect({ id: "reader", check() {} }),
      head = await book.open();
    assert.equal(head.revision, 3);
    assert.equal(head.count, 3);
    const found = await book.search({ query: "Disabled interval" });
    assert.equal(found.items.length, 0);
    assert.equal(f.requests.length, 3);
    await append("First bounded page");
    await append("Second bounded page");
    assert.equal((await service.pump()).kind, "published");
    assert.equal((await service.pump()).kind, "published");
    assert.equal((await book.open()).count, 5);
    assert.equal(f.requests.length, 5);
    await service.enable({ from: "backfill", afterVersion: 0, through: 1 });
    assert.equal((await service.pump()).kind, "published");
    assert.equal(f.requests.length, 6);
    assert.equal(
      (await book.search({ query: "Before opt-in" })).items.length,
      1,
    );
    await append("Outside the fixed backfill interval");
    assert.equal((await service.pump()).kind, "idle");
    assert.equal(f.requests.length, 6);
    executionAllowed = false;
    await assert.rejects(service.pump(), { code: "denied" });
    assert.equal((await book.open()).count, 6);
    assert.equal(f.requests.length, 6);
    executionAllowed = true;
    assert.equal((await session.snapshot()).conversations.length, 0);
  } finally {
    await service?.close();
    await session?.close();
    await runtime?.close();
    await f.close();
  }
});
