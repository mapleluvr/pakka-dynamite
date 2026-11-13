import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import {
  createHistoryBookService,
  createHistoryTools,
  bindHistoryInvocation,
} from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

for (const { mode, method, name, args, want } of [
  {
    mode: "read-read-role",
    method: "read",
    name: "history_read",
    args: { revision: 1, id: "private" },
    want: "denied",
  },
  {
    mode: "search-read-role",
    method: "search",
    name: "history_search",
    args: { query: "metadata", limit: 1 },
    want: "denied",
  },
  {
    mode: "open-read-role",
    method: "open",
    name: "history_open",
    args: { revision: 1 },
    want: "denied",
  },
  {
    mode: "edit-write-role",
    method: "edit",
    name: "history_edit",
    args: {
      requestId: "native-write",
      baseRevision: 1,
      title: "Edited Book",
      changes: [
        {
          kind: "put",
          value: {
            id: "written",
            kind: "chapter",
            title: "Written",
            text: "committed-once",
            sources: [],
            links: [],
          },
        },
      ],
    },
    want: "unknown",
  },
]) {
  test("Native final publication: " + mode, async () => {
    let resolve,
      captured,
      armed = false,
      readAllowed = true,
      editAllowed = true,
      validAtRevocation = false;
    const tools = createHistoryTools({
      resolve(scope) {
        captured = scope;
        return resolve(scope);
      },
    });
    const f = await fixture("review3-native-" + mode, (payload) =>
      payload.messages.some((message) => message.role === "tool")
        ? { text: "Finished" }
        : { tool: name, args },
    );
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
          maxPrimaryAttempts: 4,
          maxAuxiliaryAttempts: 4,
        },
      });
      const source = runtime.view().conversations[0];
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
            (action === "edit" && !editAllowed)
          )
            throw new Error("role revoked");
        },
        checkEvidence() {},
      });
      await book.connect({ id: "reader", check() {} }).edit({
        requestId: "seed",
        baseRevision: 0,
        title: "private-book-title",
        changes: [
          {
            kind: "put",
            value: {
              id: "private",
              kind: "chapter",
              title: "metadata chapter",
              text: "metadata-private-excerpt",
              sources: [{ artifactId: "root", version: 1 }],
              links: [],
            },
          },
        ],
      });
      const instrument = (client) =>
        Object.freeze({
          ...client,
          withAuthority(extra) {
            return instrument(client.withAuthority(extra));
          },
          async [method](...parameters) {
            const result = await client[method](...parameters);
            if (armed) {
              armed = false;
              queueMicrotask(() => {
                if (mode === "edit-write-role") editAllowed = false;
                else readAllowed = false;
                try {
                  runtime
                    .catalog({
                      namespace: "history.invocations",
                      maxPending: 1,
                    })
                    .checkInvocation(source, captured);
                  validAtRevocation = true;
                } catch {}
              });
            }
            return result;
          },
        });
      resolve = (scope) =>
        instrument(
          bindHistoryInvocation(
            {
              runtime,
              source,
              service: book,
              actor: { id: "reader", check() {} },
            },
            scope,
          ),
        );
      armed = true;
      await runtime
        .root()
        .connect("operator", ["input.submit"])
        .submit({ key: "go", text: "Use the Book service" });
      await runtime.waitForIdle();
      const next = f.requests.find((payload) =>
        payload.messages.some((message) => message.role === "tool"),
      );
      assert.ok(next, "A real native invocation returned the tool result");
      const content = next.messages.find(
          (message) => message.role === "tool",
        ).content,
        output = JSON.parse(content);
      assert.equal(
        validAtRevocation,
        true,
        "The native invocation remains valid while the Book policy is revoked",
      );
      if (mode === "edit-write-role") {
        const receipt = await book
          .connect({ id: "reader", check() {} })
          .receipt("native-write");
        assert.ok(
          receipt,
          "The edit was actually committed and can be reconciled by its original request",
        );
        assert.equal(receipt.revision, 2);
      }
      console.log(
        JSON.stringify({
          probe: mode,
          status: output.status,
          privateMetadataPublished:
            content.includes("metadata-private-excerpt") ||
            content.includes("private-book-title"),
          validAtRevocation,
          requests: f.requests.length,
        }),
      );
      assert.equal(
        output.status,
        want,
        "The outer native wrapper must preserve the operation-specific final authority outcome",
      );
      if (mode !== "edit-write-role")
        assert.equal(
          content.includes("metadata-private-excerpt") ||
            content.includes("private-book-title"),
          false,
        );
    } finally {
      tools.revoke();
      await runtime?.close();
      await f.close();
    }
  });
}
