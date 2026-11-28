import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createHistoryBookService } from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

test("provenance lookup finds relevant entries beyond the first Book page, retains old index roots and removes changed memberships", async () => {
  const f = await fixture("history-related");
  let runtime;
  try {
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
    });
    const store = runtime.records({ namespace: "books" }),
      source = runtime.view().conversations[0];
    let reads = 0;
    const client = createHistoryBookService({
      records: {
        ...store,
        async get(...args) {
          reads++;
          return store.get(...args);
        },
      },
      source: {
        sessionId: source.sessionId,
        conversationId: source.conversationId,
        namespace: "source",
      },
      check() {},
      checkEvidence() {},
      async evidenceKeys(_actor, ref) {
        return ref.artifactId.startsWith("shared-")
          ? ["same-original-entry-version"]
          : [];
      },
    }).connect({ id: "reader", check() {} });
    const make = (id, related) => ({
      id,
      kind: "chapter",
      title: id,
      text: "Evidence for " + id,
      links: [],
      sources: related ? [{ artifactId: "shared-old", version: 1 }] : [],
    });
    let revision = 0;
    for (let start = 0; start < 100; start += 10)
      await client.edit({
        requestId: "history-" + start,
        baseRevision: revision++,
        title: "Long Book",
        changes: Array.from({ length: 10 }, (_, i) => ({
          kind: "put",
          value: make("unrelated-" + (start + i), false),
        })),
      });
    await client.edit({
      requestId: "matches",
      baseRevision: revision++,
      title: "Long Book",
      changes: Array.from({ length: 4 }, (_, i) => ({
        kind: "put",
        value: make("match-" + i, true),
      })),
    });
    assert.equal(
      typeof client.related,
      "function",
      "Provenance index lookup is missing",
    );
    reads = 0;
    const query = {
      revision,
      ref: { artifactId: "shared-new", version: 1 },
      limit: 2,
    };
    let page = await client.related(query),
      found = [...page.items];
    while (page.cursor) {
      page = await client.related({ ...query, cursor: page.cursor });
      found.push(...page.items);
    }
    assert.deepEqual([...new Set(found.map((item) => item.id))].sort(), [
      "match-0",
      "match-1",
      "match-2",
      "match-3",
    ]);
    assert.ok(
      reads < 100,
      "Source lookup must not scan all unrelated entities",
    );
    await client.edit({
      requestId: "remove-relation",
      baseRevision: revision,
      title: "Changed",
      changes: [{ kind: "put", value: make("match-0", false) }],
    });
    const collect = async (rev) => {
      let page = await client.related({ ...query, revision: rev }),
        ids = page.items.map((item) => item.id);
      while (page.cursor) {
        page = await client.related({
          ...query,
          revision: rev,
          cursor: page.cursor,
        });
        ids.push(...page.items.map((item) => item.id));
      }
      return [...new Set(ids)].sort();
    };
    assert.deepEqual(await collect(revision + 1), [
      "match-1",
      "match-2",
      "match-3",
    ]);
    assert.deepEqual(await collect(revision), [
      "match-0",
      "match-1",
      "match-2",
      "match-3",
    ]);
  } finally {
    await runtime?.close();
    await f.close();
  }
});
