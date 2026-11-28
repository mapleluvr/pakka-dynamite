import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createHistoryBookService } from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";
const check = () => {};
const edit = (requestId, baseRevision, sources = []) => ({
  requestId,
  baseRevision,
  title: "Book",
  changes: [
    {
      kind: "put",
      value: {
        id: "event",
        kind: "chapter",
        title: "event",
        text: "Observed",
        links: [],
        sources,
      },
    },
  ],
});
async function setup() {
  const f = await fixture("history-annotation-isolation"),
    runtime = await createRuntime({
      cwd: f.cwd,
      dataDir: f.dataDir,
      endpoint: f.endpoint,
      model: "main-local",
      apiKey: "local-only",
      limits: {
        maxConversations: 2,
        maxPrimaryAttempts: 4,
        maxAuxiliaryAttempts: 4,
      },
    }),
    source = runtime.view().conversations[0];
  return {
    f,
    open(namespace, extra = {}) {
      return createHistoryBookService({
        records: runtime.records({ namespace: "books" }),
        source: {
          sessionId: source.sessionId,
          conversationId: source.conversationId,
          namespace,
        },
        check,
        ...extra,
      }).connect({ id: "reader", check });
    },
    async close() {
      await runtime.close();
      await f.close();
    },
  };
}
test("annotation request identities remain independent across Books sharing one records namespace", async () => {
  const f = await setup();
  try {
    const a = f.open("a"),
      b = f.open("b");
    await a.edit(edit("create", 0));
    await b.edit(edit("create", 0));
    const input = {
        requestId: "note",
        revision: 1,
        targetId: "event",
        text: "Same local note",
        sources: [],
      },
      first = await a.annotate(input),
      second = await b.annotate(input);
    assert.notEqual(first.bookId, second.bookId);
    assert.deepEqual(await a.annotate(input), first);
    assert.deepEqual(await b.annotate(input), second);
    assert.equal((await a.annotations({ revision: 1 })).items.length, 1);
    assert.equal((await b.annotations({ revision: 1 })).items.length, 1);
  } finally {
    await f.close();
  }
});
test("old and new annotation pages retain their saved references without inheriting target authority", async () => {
  const f = await setup();
  let bAllowed = true;
  try {
    const client = f.open("authority", {
      checkEvidence(_id, ref) {
        if (ref.artifactId === "B" && !bAllowed) throw Error("B revoked");
      },
    });
    await client.edit(edit("first", 0, [{ artifactId: "A", version: 1 }]));
    await client.annotate({
      requestId: "note-a",
      revision: 1,
      targetId: "event",
      text: "Still readable",
      sources: [],
    });
    await client.edit(edit("second", 1, [{ artifactId: "B", version: 1 }]));
    await client.annotate({
      requestId: "note-b",
      revision: 2,
      targetId: "event",
      text: "Later unrelated",
      sources: [],
    });
    bAllowed = false;
    assert.equal(
      (await client.annotations({ revision: 1 })).items[0].text,
      "Still readable",
    );
    assert.equal(
      (await client.annotations({ revision: 2 })).items[0].text,
      "Later unrelated",
    );
    await assert.rejects(
      client.source({ ref: { artifactId: "B", version: 1 } }),
      { code: "denied" },
    );
    assert.equal(f.f.requests.length, 0);
  } finally {
    await f.close();
  }
});
