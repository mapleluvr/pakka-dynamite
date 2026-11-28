import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import * as dynamite from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

async function setup(name) {
  assert.equal(
    typeof dynamite.createHistoryBookService,
    "function",
    "Dynamite standalone Book service is missing",
  );
  const f = await fixture(name);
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
  };
  let runtime = await createRuntime(config);
  let allowed = true;
  const open = (extra = {}) =>
    dynamite.createHistoryBookService({
      records: runtime.records({ namespace: "history-books" }),
      source: {
        sessionId: runtime.view().sessionId,
        conversationId: runtime.root().view().conversationId,
        namespace: "dynamite",
      },
      check: (_actor, action) => {
        if (!allowed && action !== "receipt") throw Error("revoked");
      },
      ...extra,
    });
  return {
    f,
    get runtime() {
      return runtime;
    },
    open,
    revoke() {
      allowed = false;
    },
    async reopen() {
      const file = runtime.view().sessionFile;
      await runtime.close();
      runtime = await createRuntime({ ...config, reopenSessionFile: file });
    },
    async close() {
      await runtime.close();
      await f.close();
    },
  };
}
const chapter = (id, text) => ({
  id,
  kind: "chapter",
  title: id,
  text,
  sources: [],
  links: [],
});
const edit = (requestId, baseRevision, items) => ({
  requestId,
  baseRevision,
  title: "Work history",
  changes: items.map((value) => ({ kind: "put", value })),
});

test("Book edits preserve exact old versions and original receipts after real SQLite reopen, without Memo or inference", async () => {
  const f = await setup("history-reopen");
  try {
    const service = f.open(),
      client = service.connect({ id: "author", check() {} });
    const first = await client.edit(
      edit("first", 0, [chapter("start", "Original observation")]),
    );
    assert.equal(first.revision, 1);
    await client.edit(
      edit("second", 1, [chapter("start", "Later correction")]),
    );
    assert.equal(
      (await client.read({ revision: 1, id: "start" })).text,
      "Original observation",
    );
    assert.equal(
      (await client.read({ revision: 2, id: "start" })).text,
      "Later correction",
    );
    await f.reopen();
    const reopened = f.open().connect({ id: "author", check() {} });
    assert.deepEqual(
      await reopened.edit(
        edit("first", 0, [chapter("start", "Original observation")]),
      ),
      first,
    );
    assert.deepEqual(await reopened.receipt("first"), first);
    assert.equal((await reopened.open()).revision, 2);
    assert.equal(f.f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test("Book CAS allows one conflicting editor and rejects reused request payloads without losing either version", async () => {
  const f = await setup("history-cas");
  try {
    const a = f.open().connect({ id: "author", check() {} }),
      b = f.open().connect({ id: "other", check() {} });
    await a.edit(edit("create", 0, [chapter("start", "Original")]));
    const results = await Promise.allSettled([
      a.edit(edit("edit-a", 1, [chapter("start", "A")])),
      b.edit(edit("edit-b", 1, [chapter("start", "B")])),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      results.find((r) => r.status === "rejected").reason.code,
      "conflict",
    );
    assert.equal((await a.open()).revision, 2);
    assert.equal((await a.read({ revision: 1, id: "start" })).text, "Original");
    await assert.rejects(
      a.edit(edit("create", 0, [chapter("start", "forged")])),
      { code: "conflict" },
    );
    f.revoke();
    await assert.rejects(
      a.edit(edit("denied", 2, [chapter("start", "denied")])),
      { code: "denied" },
    );
    assert.equal(await a.receipt("denied"), null);
  } finally {
    await f.close();
  }
});

test("Book pages bind an old revision while later writes grow beyond one page", async () => {
  const f = await setup("history-pages");
  try {
    const a = f.open().connect({ id: "author", check() {} });
    for (let i = 0; i < 20; i++)
      await a.edit(
        edit(
          `add-${i}`,
          i,
          Array.from({ length: 8 }, (_, j) =>
            chapter(`entry-${i * 8 + j}`, `Fact ${i * 8 + j}`),
          ),
        ),
      );
    let page = await a.list({ revision: 20, limit: 9 });
    assert.equal(page.items.length, 9);
    assert.ok(page.cursor);
    await a.edit(
      edit("late", 20, [chapter("late", "Not in original page snapshot")]),
    );
    const found = [...page.items];
    while (page.cursor) {
      page = await a.list({ revision: 20, cursor: page.cursor, limit: 9 });
      found.push(...page.items);
    }
    assert.equal(found.length, 160);
    assert.equal(new Set(found.map((x) => x.id)).size, 160);
    assert.equal(
      found.some((x) => x.id === "late"),
      false,
    );
    assert.equal((await a.read({ revision: 1, id: "entry-0" })).text, "Fact 0");
    assert.equal(f.f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test("Book publication lost after a real commit is unknown and preserves the original edit receipt", async () => {
  const f = await setup("history-publication-revoked");
  try {
    const store = f.runtime.records({ namespace: "history-books" });
    const records = {
      ...store,
      async commit(input, check) {
        const receipt = await store.commit(input, check);
        if (input.requestId.startsWith("publish-")) f.revoke();
        return receipt;
      },
    };
    const client = f.open({ records }).connect({ id: "author", check() {} });
    await assert.rejects(
      client.edit(edit("lost", 0, [chapter("start", "Committed")])),
      { code: "unknown" },
    );
    assert.equal((await client.receipt("lost")).revision, 1);
  } finally {
    await f.close();
  }
});

test("Book search rechecks its own authority after collecting a multi-entry page", async () => {
  const f = await setup("history-search-revoked");
  try {
    const store = f.runtime.records({ namespace: "history-books" });
    let reading = false,
      seen = 0;
    const records = {
      ...store,
      async get(key, check) {
        const result = await store.get(key, check);
        if (reading && result.data?.kind === "chapter") {
          seen++;
          if (seen === 2) f.revoke();
        }
        return result;
      },
    };
    const client = f
      .open({
        records,
        checkEvidence() {},
      })
      .connect({ id: "author", check() {} });
    const one = {
      ...chapter("a", "Evidence A"),
      sources: [{ artifactId: "source-a", version: 1 }],
    };
    const two = {
      ...chapter("b", "Evidence B"),
      sources: [{ artifactId: "source-b", version: 1 }],
    };
    await client.edit(edit("initial", 0, [one, two]));
    reading = true;
    await assert.rejects(client.search({ query: "Evidence" }), {
      code: "denied",
    });
  } finally {
    await f.close();
  }
});

test("Book annotations retain their exact target revision with independent fixed-watermark pages and original receipts", async () => {
  const f = await setup("history-annotations");
  try {
    let client = f.open().connect({ id: "author", check() {} });
    await client.edit(
      edit("initial", 0, [chapter("event", "Original observation")]),
    );
    assert.equal(
      typeof client.annotate,
      "function",
      "Dynamite annotation service missing",
    );
    const original = {
      requestId: "note-one",
      revision: 1,
      targetId: "event",
      text: "Later analysis",
      sources: [],
    };
    const receipt = await client.annotate(original);
    await client.annotate({
      requestId: "note-two",
      revision: 1,
      targetId: "event",
      text: "Another note",
      sources: [],
    });
    const first = await client.annotations({ revision: 1, limit: 1 });
    assert.ok(first.cursor);
    await client.edit(edit("edited", 1, [chapter("event", "Revised event")]));
    await client.annotate({
      requestId: "note-late",
      revision: 1,
      targetId: "event",
      text: "Not in the page snapshot",
      sources: [],
    });
    const last = await client.annotations({
      revision: 1,
      limit: 1,
      cursor: first.cursor,
    });
    assert.equal(last.cursor, null);
    assert.equal(last.items[0].text, "Later analysis");
    assert.equal((await client.annotations({ revision: 2 })).items.length, 0);
    assert.equal(
      (await client.read({ revision: 1, id: "event" })).text,
      "Original observation",
    );
    await f.reopen();
    client = f.open().connect({ id: "author", check() {} });
    assert.deepEqual(await client.annotate(original), receipt);
    assert.equal((await client.open()).revision, 2);
    assert.equal((await client.annotations({ revision: 1 })).items.length, 3);
    const history = await client.history({ limit: 1 });
    assert.equal(history.items[0].revision, 2);
    assert.ok(history.cursor);
    assert.equal(
      (await client.history({ limit: 1, cursor: history.cursor })).items[0]
        .revision,
      1,
    );
    assert.equal(f.f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test("Book validates new evidence at admission but saved annotations do not inherit source authority", async () => {
  const f = await setup("history-source-resolution");
  try {
    let allowed = true,
      resolves = 0;
    const client = f
      .open({
        checkEvidence() {
          if (!allowed) throw Error("Source revoked");
        },
        async validateEvidence(_actor, ref) {
          resolves++;
          if (ref.artifactId !== "real")
            throw new dynamite.HistoryError(
              "unavailable",
              "Exact source missing",
            );
        },
      })
      .connect({ id: "writer", check() {} });
    await assert.rejects(
      client.edit(
        edit("fake", 0, [
          {
            ...chapter("e", "Fake event"),
            sources: [{ artifactId: "fabricated", version: 1 }],
          },
        ]),
      ),
      { code: "unavailable" },
    );
    assert.equal((await client.open()).revision, 0);
    await client.edit(
      edit("real", 0, [
        {
          ...chapter("e", "Real event"),
          sources: [{ artifactId: "real", version: 1 }],
        },
      ]),
    );
    await client.annotate({
      requestId: "note",
      revision: 1,
      targetId: "e",
      text: "Derived analysis",
      sources: [],
    });
    allowed = false;
    const resolvedAtPublication = resolves;
    assert.equal(
      (await client.annotations({ revision: 1 })).items[0].text,
      "Derived analysis",
    );
    assert.equal(resolves, resolvedAtPublication);
    await assert.rejects(
      client.source({ ref: { artifactId: "real", version: 1 } }),
      { code: "denied" },
    );
    assert.ok(resolves > 0);
  } finally {
    await f.close();
  }
});

test("graph expansion pages and source reads keep their exact Book version and enforce current authority", async () => {
  const f = await setup("history-expand");
  try {
    let allowed = true;
    const service = f.open({
      checkEvidence() {
        if (!allowed) throw Error("revoked");
      },
      async readEvidence() {
        return { text: "Original source 🔬", contentVersion: "fixed-v1" };
      },
    });
    const client = service.connect({ id: "reader", check() {} }),
      source = { artifactId: "fixed", version: 1 };
    const node = (id) => ({
      ...chapter(id, id),
      kind: "node",
      sources: [source],
    });
    await client.edit(
      edit("graph", 0, [
        node("a"),
        node("b"),
        {
          ...chapter("graph", "Independent subgraph"),
          links: ["a", "b"],
          sources: [source],
        },
      ]),
    );
    assert.equal(
      typeof client.expand,
      "function",
      "Bounded graph expansion is missing",
    );
    const first = await client.expand({ revision: 1, id: "graph", limit: 1 });
    assert.equal(first.items[0].id, "a");
    assert.ok(first.cursor);
    await client.edit(edit("change", 1, [{ ...node("a"), text: "Edited" }]));
    const last = await client.expand({
      revision: 1,
      id: "graph",
      limit: 1,
      cursor: first.cursor,
    });
    assert.equal(last.items[0].id, "b");
    assert.equal(last.cursor, null);
    await assert.rejects(
      client.expand({ revision: 2, id: "graph", cursor: first.cursor }),
      {
        code: "invalid",
      },
    );
    let page = await client.source({ ref: source, limit: 7 }),
      content = page.text;
    while (page.nextOffset !== null) {
      page = await client.source({
        ref: source,
        offset: page.nextOffset,
        limit: 7,
      });
      content += page.text;
    }
    assert.deepEqual(JSON.parse(content), {
      text: "Original source 🔬",
      contentVersion: "fixed-v1",
    });
    const observed = await client.observe();
    await client.annotate({
      requestId: "independent",
      revision: 1,
      targetId: "a",
      text: "New annotation",
      sources: [],
    });
    const changed = await client.observe();
    assert.equal(changed.revision, observed.revision);
    assert.equal(changed.annotations, observed.annotations + 1);
    allowed = false;
    assert.equal(
      (await client.expand({ revision: 1, id: "graph" })).items.length,
      2,
    );
    await assert.rejects(client.source({ ref: source }), { code: "denied" });
    assert.equal(f.f.requests.length, 0);
  } finally {
    await f.close();
  }
});
