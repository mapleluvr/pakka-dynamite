import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createRuntime } from "@pakka/agent";
import { createHistoryBookService } from "@pakka/dynamite";

// A standalone, disposable example. No Memo, Historian Session or model request.
const root = await mkdtemp(join(tmpdir(), "dynamite-book-example-"));
const cwd = join(root, "workspace");
await mkdir(cwd);
const options = {
  cwd,
  dataDir: join(root, "storage"),
  endpoint: "http://127.0.0.1:9/v1",
  model: "unused-local-model",
  apiKey: "unused-local-key",
  limits: {
    maxConversations: 2,
    maxPrimaryAttempts: 1,
    maxAuxiliaryAttempts: 1,
  },
};
let runtime;
try {
  runtime = await createRuntime(options);
  const open = () => {
    const ref = runtime.view().conversations[0];
    return createHistoryBookService({
      records: runtime.records({ namespace: "books" }),
      source: {
        sessionId: ref.sessionId,
        conversationId: ref.conversationId,
        namespace: "research",
      },
      check(actor, action) {
        if (
          actor !== "operator" ||
          !["read", "edit", "annotate", "receipt"].includes(action)
        )
          throw Error("Denied");
      },
    }).connect({ id: "operator", check() {} });
  };
  let client = open();
  assert.deepEqual(await client.list({ limit: 16 }), {
    revision: 0,
    items: [],
    cursor: null,
  });
  const entry = {
    id: "observation",
    kind: "note",
    title: "Recorded observation",
    text: "An editable note, independent of automatic history generation.",
    sources: [],
    links: [],
  };
  const first = await client.edit({
    requestId: "first-edit",
    baseRevision: 0,
    title: "Independent Book",
    changes: [{ kind: "put", value: entry }],
  });
  await client.annotate({
    requestId: "later-note",
    revision: 1,
    targetId: entry.id,
    text: "Later interpretation remains separate from the original revision.",
    sources: [],
  });
  await client.edit({
    requestId: "second-edit",
    baseRevision: 1,
    title: "Independent Book",
    changes: [{ kind: "put", value: { ...entry, text: "Revised wording." } }],
  });
  const original = await client.read({ revision: 1, id: entry.id }),
    file = runtime.view().sessionFile;
  await runtime.close();
  runtime = await createRuntime({
    ...options,
    reopenSessionFile: file,
    observation: "lazy",
  });
  client = open();
  assert.deepEqual(await client.read({ revision: 1, id: entry.id }), original);
  assert.deepEqual(await client.receipt("first-edit"), first);
  console.log(
    JSON.stringify(
      {
        head: await client.open(),
        oldVersion: original,
        annotations: await client.annotations({ revision: 1 }),
      },
      null,
      2,
    ),
  );
} finally {
  await runtime?.close();
  await rm(root, { recursive: true, force: true });
}
