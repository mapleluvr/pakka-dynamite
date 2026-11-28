import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createHistoryBookService, HistoryError } from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

for (const loss of ["denied", "unavailable"])
  test(`Saved Book prose, references and index remain usable when cited material becomes ${loss}`, async (t) => {
    const f = await fixture("book-own-object-" + loss);
    let runtime,
      lost = false,
      bookAllowed = true,
      externalCalls = 0;
    try {
      const config = {
        cwd: f.cwd,
        dataDir: f.dataDir,
        endpoint: f.endpoint,
        model: "local-model",
        apiKey: "local-only",
        limits: {
          maxConversations: 4,
          maxPrimaryAttempts: 8,
          maxAuxiliaryAttempts: 8,
        },
      };
      runtime = await createRuntime(config);
      const source = {
        sessionId: runtime.view().sessionId,
        conversationId: runtime.root().view().conversationId,
        namespace: "history",
      };
      const ref = { artifactId: "external", version: 1 },
        child = { artifactId: "child", version: 1 };
      const authority = () => {
        externalCalls++;
        if (lost) throw new HistoryError(loss, "Cited object withdrawn");
      };
      const options = {
        records: runtime.records({ namespace: "books" }),
        source,
        check() {
          if (!bookAllowed) throw Error("Book own authority withdrawn");
        },
        checkEvidence(_actor, value) {
          externalCalls++;
          if (value.artifactId === "child" || (lost && loss === "denied"))
            throw Error("Target read denied");
        },
        async validateEvidence() {
          authority();
        },
        async evidenceKeys() {
          authority();
          return ["original-entry-fixed-version"];
        },
        async readEvidencePage(_actor, value, offset) {
          authority();
          return {
            ref: value,
            text: "ROOT-CONTENT",
            offset,
            nextOffset: null,
            sources: [child],
          };
        },
      };
      const client = createHistoryBookService(options).connect({
        id: "reader",
        check() {},
      });
      await client.edit({
        requestId: "initial",
        baseRevision: 0,
        title: "Book",
        changes: [
          {
            kind: "put",
            value: {
              id: "root",
              kind: "chapter",
              title: "ROOT",
              text: "SAVED-ROOT",
              sources: [ref],
              links: ["leaf"],
            },
          },
          {
            kind: "put",
            value: {
              id: "leaf",
              kind: "chapter",
              title: "LEAF",
              text: "SAVED-LEAF",
              sources: [ref],
              links: [],
            },
          },
        ],
      });
      await client.annotate({
        requestId: "note",
        revision: 1,
        targetId: "root",
        text: "SAVED-NOTE",
        sources: [],
      });
      // A service that published without the optional source-key port remains
      // readable/editable when a later host adds that port after source loss.
      const basicOptions = {
        ...options,
        records: runtime.records({ namespace: "basic-books" }),
      };
      const basic = createHistoryBookService({
        ...basicOptions,
        evidenceKeys: undefined,
      }).connect({ id: "reader", check() {} });
      await basic.edit({
        requestId: "basic",
        baseRevision: 0,
        title: "Basic",
        changes: [
          {
            kind: "put",
            value: {
              id: "basic",
              kind: "chapter",
              title: "Basic",
              text: "SAVED-BASIC",
              sources: [ref],
              links: [],
            },
          },
        ],
      });
      const withKeys = createHistoryBookService(basicOptions).connect({
        id: "reader",
        check() {},
      });
      lost = true;
      externalCalls = 0;
      const body = await client.read({ revision: 1, id: "root" });
      assert.equal(body.text, "SAVED-ROOT");
      assert.deepEqual(body.sources, [ref]);
      client.checkPublication(body);
      const first = await client.list({ revision: 1, limit: 1 });
      assert.ok(first.cursor);
      assert.equal(
        (await client.list({ cursor: first.cursor, limit: 1 })).items.length,
        1,
      );
      assert.equal((await client.search({ query: "SAVED" })).items.length, 2);
      assert.equal(
        (await client.expand({ revision: 1, id: "root" })).items[0].text,
        "SAVED-LEAF",
      );
      assert.equal(
        (await client.related({ revision: 1, ref })).items.length,
        2,
      );
      assert.equal(
        (await client.annotations({ revision: 1 })).items[0].text,
        "SAVED-NOTE",
      );
      assert.equal(
        externalCalls,
        0,
        "Book reads must not resolve or authorize saved citations",
      );
      await t.test(
        "Adding a source-key port does not re-resolve an already saved exact reference",
        async () => {
          externalCalls = 0;
          assert.equal(
            (await withKeys.related({ revision: 1, ref })).items.length,
            1,
          );
          assert.equal(externalCalls, 0);
        },
      );
      await t.test(
        "Removing saved citations uses their persisted index keys, not withdrawn targets",
        async () => {
          externalCalls = 0;
          await withKeys.edit({
            requestId: "remove-basic",
            baseRevision: 1,
            title: "Basic",
            changes: [
              {
                kind: "put",
                value: {
                  id: "basic",
                  kind: "chapter",
                  title: "Basic",
                  text: "SAVED-BASIC",
                  sources: [],
                  links: [],
                },
              },
            ],
          });
          assert.equal((await withKeys.open()).revision, 2);
          assert.deepEqual(
            (await withKeys.read({ revision: 2, id: "basic" })).sources,
            [],
          );
          assert.deepEqual(
            (await withKeys.read({ revision: 1, id: "basic" })).sources,
            [ref],
          );
          assert.equal(externalCalls, 0);
        },
      );
      await assert.rejects(client.source({ ref }), { code: loss });
      bookAllowed = false;
      assert.throws(() => client.checkPublication(body), { code: "denied" });
      await assert.rejects(client.read({ revision: 1, id: "root" }), {
        code: "denied",
      });
      bookAllowed = true;
      lost = false;
      const rootPage = await client.source({ ref, limit: 32 });
      assert.equal(rootPage.text, "ROOT-CONTENT");
      assert.deepEqual(
        rootPage.sources,
        [child],
        "A returned link is metadata, not a fetch of its target",
      );
      client.checkPublication(rootPage);
      await assert.rejects(client.source({ ref: child }), { code: "denied" });
      lost = true;
      externalCalls = 0;
      const sessionFile = runtime.view().sessionFile;
      await runtime.close();
      runtime = await createRuntime({
        ...config,
        reopenSessionFile: sessionFile,
      });
      const reopened = createHistoryBookService({
        ...options,
        records: runtime.records({ namespace: "books" }),
      }).connect({ id: "reader", check() {} });
      assert.equal(
        (await reopened.related({ revision: 1, ref })).items.length,
        2,
      );
      assert.equal(
        (await reopened.annotations({ revision: 1 })).items[0].text,
        "SAVED-NOTE",
      );
      assert.equal(
        (await reopened.read({ revision: 1, id: "root" })).text,
        "SAVED-ROOT",
      );
      assert.equal(
        externalCalls,
        0,
        "Reopening uses the Book's saved index metadata, not the withdrawn source",
      );
      assert.equal(f.requests.length, 0);
    } finally {
      await runtime?.close();
      await f.close();
    }
  });

test("Saved source index metadata remains bounded for legal heavily escaped source keys", async () => {
  const f = await fixture("book-index-key-bytes");
  let runtime;
  try {
    runtime = await createRuntime({
      cwd: f.cwd,
      dataDir: f.dataDir,
      endpoint: f.endpoint,
      model: "local-model",
      apiKey: "local-only",
      limits: {
        maxConversations: 2,
        maxPrimaryAttempts: 4,
        maxAuxiliaryAttempts: 4,
      },
    });
    const native = runtime.records({ namespace: "books" }),
      source = runtime.view().conversations[0];
    const client = createHistoryBookService({
      records: {
        ...native,
        async commit(input, check) {
          for (const write of input.writes)
            if (Array.isArray(write.data?.keys))
              assert.ok(
                Buffer.byteLength(JSON.stringify(write.data)) <= 128 * 1024,
                "Saved index metadata must not retain large raw key material",
              );
          return native.commit(input, check);
        },
      },
      source: {
        sessionId: source.sessionId,
        conversationId: source.conversationId,
        namespace: "history",
      },
      check() {},
      checkEvidence() {},
      async evidenceKeys() {
        return Array.from({ length: 300 }, (_, i) => "\ud800".repeat(500) + i);
      },
    }).connect({ id: "owner", check() {} });
    const ref = { artifactId: "source", version: 1 };
    await client.edit({
      requestId: "index",
      baseRevision: 0,
      title: "Book",
      changes: [
        {
          kind: "put",
          value: {
            id: "a",
            kind: "chapter",
            title: "A",
            text: "Body",
            sources: [ref],
            links: [],
          },
        },
      ],
    });
    assert.equal((await client.related({ revision: 1, ref })).items[0].id, "a");
    assert.equal(f.requests.length, 0);
  } finally {
    await runtime?.close();
    await f.close();
  }
});
