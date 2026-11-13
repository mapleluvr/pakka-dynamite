import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import * as dynamite from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

test("ordinary Agent edits, searches and reads History Book directly, while stale and forged invocations are denied", async () => {
  assert.equal(
    typeof dynamite.createHistoryTools,
    "function",
    "Dynamite History Agent tools are missing",
  );
  let resolve, captured;
  const tools = dynamite.createHistoryTools({
    resolve(scope) {
      captured = scope;
      return resolve(scope);
    },
  });
  const f = await fixture("history-agent", (payload) => {
    const results = payload.messages.filter((x) => x.role === "tool");
    if (!results.length)
      return {
        tool: "history_edit",
        args: {
          requestId: "native-edit",
          baseRevision: 0,
          title: "Session history",
          changes: [
            {
              kind: "put",
              value: {
                id: "observation",
                kind: "chapter",
                title: "Direct Book",
                text: "Stored without Memo",
                sources: [],
                links: [],
              },
            },
          ],
        },
      };
    if (results.length === 1)
      return { tool: "history_search", args: { query: "Direct" } };
    if (results.length === 2) {
      const page = JSON.parse(results[1].content).value;
      return {
        tool: "history_read",
        args: { revision: page.revision, id: page.items[0].id },
      };
    }
    if (results.length === 3)
      return {
        tool: "history_annotate",
        args: {
          requestId: "native-note",
          revision: 1,
          targetId: "observation",
          text: "Independent later note",
          sources: [],
        },
      };
    if (results.length === 4)
      return { tool: "history_annotations", args: { revision: 1 } };
    return { text: "Read the original Book" };
  });
  let runtime;
  try {
    runtime = await createRuntime({
      cwd: f.cwd,
      dataDir: f.dataDir,
      endpoint: f.endpoint,
      model: "main-local",
      apiKey: "local-only",
      tools: tools.tools,
      systemPrompt: tools.instructions,
      limits: {
        maxConversations: 2,
        maxPrimaryAttempts: 8,
        maxAuxiliaryAttempts: 4,
      },
    });
    const source = runtime.view().conversations[0];
    const service = dynamite.createHistoryBookService({
      records: runtime.records({ namespace: "books" }),
      source: {
        sessionId: source.sessionId,
        conversationId: source.conversationId,
        namespace: "dynamite",
      },
      check() {},
    });
    resolve = (scope) =>
      dynamite.bindHistoryInvocation(
        { runtime, source, service, actor: { id: "reader", check() {} } },
        scope,
      );
    await runtime
      .root()
      .connect("operator", ["input.submit"])
      .submit({ key: "go", text: "Edit the history" });
    await runtime.waitForIdle();
    assert.equal(f.requests.length, 6);
    assert.ok(JSON.stringify(f.requests[5]).includes("Independent later note"));
    assert.ok(JSON.stringify(f.requests[3]).includes("Stored without Memo"));
    assert.equal(
      (await service.connect({ id: "reader", check() {} }).open()).revision,
      1,
    );
    assert.deepEqual(
      (
        await service
          .connect({ id: "reader", check() {} })
          .annotations({ revision: 1 })
      ).items.map((note) => note.text),
      ["Independent later note"],
    );
    await assert.rejects(resolve(captured).open(), { code: "denied" });
    await assert.rejects(resolve({ ...captured }).open(), { code: "denied" });
    const read = tools.tools.find((x) => x.name === "history_read");
    assert.equal(
      JSON.parse(
        await read.execute({ id: "observation", revision: 1 }, undefined, {
          ...captured,
        }),
      ).status,
      "denied",
    );
  } finally {
    tools.revoke();
    await runtime?.close();
    await f.close();
  }
});
