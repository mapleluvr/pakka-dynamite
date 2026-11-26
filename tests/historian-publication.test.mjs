import assert from "node:assert/strict";
import { test } from "node:test";
import * as agent from "@pakka/agent";
import { createHistorian } from "../index.ts";
import { fixture } from "./helpers/pakka-fixture.mjs";

test("Historian passive status rechecks own authority after its records helper returns", async () => {
  const f = await fixture("historian-status-publication");
  let runtime,
    service,
    revoked = false,
    armed = false,
    checks = 0,
    opens = 0;
  try {
    runtime = await agent.createRuntime({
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
    });
    service = createHistorian({
      runtime,
      source: runtime.view().conversations[0],
      strategyId: "source",
      namespace: "status-publication",
      actor: { id: "historian", check() {} },
      check(_id, action) {
        if (action !== "read") return;
        if (revoked) throw Error("Read authority withdrawn");
        if (armed && ++checks === 2)
          queueMicrotask(() => {
            revoked = true;
          });
      },
      modelKey: "summary",
      maxCalls: 2,
      maxAttempts: 8,
      openSession: async () => {
        opens++;
        throw Error("Passive status must not open execution resources");
      },
    });
    const passive = service.book.connect({ id: "reader", check() {} });
    passive.checkEvidence([]);
    assert.throws(
      () => passive.checkEvidence([{ artifactId: "fixed", version: 1 }]),
      { code: "denied" },
    );
    await service.enable({ from: "future" });
    assert.equal((await service.status()).mode, "enabled");
    revoked = true;
    await assert.rejects(service.status());
    revoked = false;
    armed = true;
    const late = await service.status().then(
      (value) => ({ code: "ok", value }),
      () => ({ code: "denied" }),
    );
    assert.equal(revoked, true);
    assert.equal(late.code, "denied");
    assert.equal(opens, 0);
    assert.equal(f.requests.length, 0);
  } finally {
    revoked = false;
    armed = false;
    await service?.close();
    await runtime?.close();
    await f.close();
  }
});
