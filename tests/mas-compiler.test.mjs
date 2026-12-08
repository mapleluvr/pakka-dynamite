import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createMas } from "@pakka/mas";
import { createDynamite, compileContext } from "../index.ts";
import {
  fixture,
  turns,
  activate,
  smallConfig,
} from "./helpers/pakka-fixture.mjs";

test("a consumer composes a finite MAS compiler using only public sources and result adoption", async () => {
  const f = await fixture("mas-compiler", () => ({
    text: "An independently programmed MAS worker preserved the selected identifiers and their decisions.",
  }));
  let service, runtime;
  try {
    const host = await f.start();
    await turns(host);
    service = createDynamite(activate(host).binding, { config: smallConfig });
    runtime = await createRuntime({
      cwd: f.cwd,
      dataDir: f.root + "/compiler-runtime",
      endpoint: f.endpoint,
      model: "main-local",
      apiKey: "local-only",
      limits: {
        maxConversations: 3,
        maxPrimaryAttempts: 1,
        maxAuxiliaryAttempts: 1,
      },
    });
    const mas = await createMas({
      runtime,
      namespace: "compiler",
      maxPending: 1,
    });
    await mas.bootstrap([{ key: "worker", owner: "compiler" }]);
    await mas.activate();
    const worker = (await mas.view()).members[0].ref;
    const client = mas.connect({
      principal: "compiler",
      source: null,
      grants: ["send", "observe"],
    });
    const target = await service.prepareCompilation({
      id: "mas-external",
      tags: "#3-4",
    });
    const before = f.requests.length;
    const compiler = {
      async run(source, instructions, signal) {
        const input = {
          requestId: source.operationId,
          text: JSON.stringify({ instructions, source }),
        };
        const accepted =
          (await client.lookup(worker, input)) ??
          (await client.send(worker, input));
        assert.equal((await client.wait(accepted.id, signal)).status, "done");
        const page = await runtime.readConversation(worker, () =>
          client.authorize("observe"),
        );
        const message = page.entries
          .flatMap((e) => e.messages)
          .filter((m) => m.role === "assistant")
          .at(-1);
        return typeof message.content === "string"
          ? message.content
          : message.content
              .filter((p) => p.type === "text")
              .map((p) => p.text)
              .join("\n");
      },
    };
    assert.equal(
      (await compileContext(target, compiler, "Preserve exact identifiers"))
        .state,
      "queued",
    );
    await compileContext(target, compiler, "Preserve exact identifiers");
    assert.equal(f.requests.length, before + 1);
    await service.flush();
    assert.equal((await service.changes())[0].state, "applied");
  } finally {
    service?.dispose();
    await runtime?.close();
    await f.close();
  }
});
