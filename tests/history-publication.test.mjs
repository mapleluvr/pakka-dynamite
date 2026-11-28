import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createHistoryBookService } from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

test("Book source ranges expose only the public DTO and reject authority lost during provider reads", async () => {
  const f = await fixture("history-source-publication");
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
    let allowed = true,
      revoke = false,
      capturePublication = false;
    const publishedRefs = [];
    const ref = { artifactId: "source", version: 1 },
      source = runtime.view().conversations[0];
    const client = createHistoryBookService({
      records: runtime.records({ namespace: "books" }),
      source: {
        sessionId: source.sessionId,
        conversationId: source.conversationId,
        namespace: "source",
      },
      check() {
        if (!allowed) throw Error("revoked");
      },
      checkEvidence(_actor, source) {
        if (!allowed) throw Error("revoked");
        if (capturePublication) publishedRefs.push(source);
      },
      async readEvidencePage(_actor, input, offset) {
        if (revoke) allowed = false;
        return {
          ref: input,
          offset,
          text: "payload",
          nextOffset: null,
          sources: [
            {
              ...ref,
              locator: "child",
              privateAddress: "internal child address",
            },
          ],
          privateAddress: "internal provider address",
        };
      },
    }).connect({ id: "reader", check() {} });
    const page = await client.source({ ref });
    assert.deepEqual(page, {
      ref,
      offset: 0,
      text: "payload",
      nextOffset: null,
      sources: [{ ...ref, locator: "child" }],
    });
    capturePublication = true;
    client.checkPublication(page);
    capturePublication = false;
    assert.deepEqual(
      publishedRefs,
      [{ artifactId: "source", version: 1 }],
      "The guard checks the fetched object; returned child references are unchanged metadata",
    );
    revoke = true;
    await assert.rejects(client.source({ ref }), { code: "denied" });
    assert.equal(f.requests.length, 0);
  } finally {
    await runtime?.close();
    await f.close();
  }
});

test("Exact same-client Book results retain current synchronous publication checks", async () => {
  const f = await fixture("history-result-publication");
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
    const source = runtime.view().conversations[0];
    let evidenceAllowed = true,
      readAllowed = true,
      editAllowed = true,
      receiptAllowed = true;
    const book = createHistoryBookService({
      records: runtime.records({ namespace: "books" }),
      source: {
        sessionId: source.sessionId,
        conversationId: source.conversationId,
        namespace: "source",
      },
      check(_actor, action) {
        if (
          (action === "read" && !readAllowed) ||
          (action === "edit" && !editAllowed) ||
          (action === "receipt" && !receiptAllowed)
        )
          throw new Error("role revoked");
      },
      checkEvidence() {
        if (!evidenceAllowed) throw new Error("source revoked");
      },
    });
    const client = book.connect({ id: "reader", check() {} });
    const edit = await client.edit({
      requestId: "create",
      baseRevision: 0,
      title: "Book",
      changes: [
        {
          kind: "put",
          value: {
            id: "chapter",
            kind: "chapter",
            title: "Chapter",
            text: "published-body",
            sources: [{ artifactId: "root", version: 1 }],
            links: [],
          },
        },
      ],
    });
    const entity = await client.read({ revision: 1, id: "chapter" });
    assert.equal(
      typeof client.checkPublication,
      "function",
      "A consumer needs the exact Book result verifier, not a reconstructed ACL guess",
    );
    client.checkPublication(entity);
    const foreignClient = book.connect({ id: "reader", check() {} });
    const foreign = await foreignClient.read({ revision: 1, id: "chapter" });
    for (const value of [{}, structuredClone(entity), foreign, null])
      assert.throws(
        () => client.checkPublication(value),
        (error) => error.code === "invalid",
      );
    evidenceAllowed = false;
    client.checkPublication(entity);
    readAllowed = false;
    assert.throws(
      () => client.checkPublication(entity),
      (error) => error.code === "denied",
    );
    readAllowed = true;
    evidenceAllowed = true;
    editAllowed = false;
    assert.throws(
      () => client.checkPublication(edit),
      (error) => error.code === "unknown",
      "Committed edits retain original-request reconciliation after publication loss",
    );
    const original = await client.receipt("create");
    assert.equal(original.revision, 1);
    client.checkPublication(original);
    const absent = await client.receipt("absent");
    assert.equal(absent, null);
    client.checkPublication(absent);
    receiptAllowed = false;
    assert.throws(
      () => client.checkPublication(absent),
      (error) => error.code === "denied",
    );
    receiptAllowed = true;
    assert.equal(
      (await client.open()).revision,
      1,
      "Invalid publication values never poison Book storage",
    );
    assert.equal(f.requests.length, 0);
  } finally {
    await runtime?.close();
    await f.close();
  }
});
