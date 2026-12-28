import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import {
  createRuntime,
  createCompresserSession,
  createHistorianSession,
} from "@pakka/agent";
import {
  createDynamite,
  createHistorian,
  DEFAULT_STRATEGY_ID,
} from "../index.ts";
import {
  fixture,
  activate,
  turns,
  SUMMARY,
  smallConfig,
} from "./helpers/pakka-fixture.mjs";

function sidecars(payload) {
  const ids = [
    ...payload.messages.flatMap((m) =>
      [
        ...String(m.content).matchAll(/\\"sourceEntryId\\":\\"([^"\\]+)\\"/g),
      ].map((m) => m[1]),
    ),
  ];
  assert.ok(ids.length);
  return {
    summary: SUMMARY,
    graphs: [
      {
        id: "g",
        title: "Observed sequence",
        nodes: [
          { id: "a", label: "Observation", sourceEntryIds: [ids[0]] },
          { id: "b", label: "Unverified result", sourceEntryIds: [ids.at(-1)] },
        ],
        edges: [
          {
            from: "a",
            to: "b",
            label: "precedes, no causality established",
            sourceEntryIds: [ids[0], ids.at(-1)],
          },
        ],
        annotations: [
          {
            nodeIds: ["b"],
            text: "Outcome remains unverified",
            sourceEntryIds: [ids.at(-1)],
          },
        ],
      },
    ],
    clues: [{ text: "Review the unverified result", sourceEntryIds: [ids[0]] }],
    unresolved: [],
  };
}
for (const race of [false, true]) test("real Compresser sidecars feed Historian, source expansion and old Book reads survive passive reopen without either producer" +
  (race ? " after an intervening commit and a lost adoption reply" : ""), async () => {
  let historianInput;
  const f = await fixture("historian-production", (payload) => {
    if (payload.model === "summary-local")
      return { tool: "submit_compaction", args: sidecars(payload) };
    if (payload.model === "history-local") {
      const input = JSON.parse(
        payload.messages.findLast((m) => m.role === "user").content,
      );
      historianInput = input;
      const item = input.batch[0],
        prefix = input.newIdPrefix;
      return {
        tool: "submit_history_book",
        args: {
          title: "Observed sequence",
          changes: [
            {
              kind: "put",
              value: {
                id: prefix + "chapter",
                kind: "chapter",
                title: "Observed sequence",
                text: item.record.text,
                sources: [
                  { artifactId: item.artifactId, version: item.ref.version },
                ],
                links: [prefix + "graph"],
              },
            },
            {
              kind: "put",
              value: {
                id: prefix + "graph",
                kind: "node",
                title: item.record.artifacts.graphs[0].title,
                text: item.record.artifacts.graphs[0].annotations[0].text,
                sources: [
                  {
                    artifactId: item.artifactId,
                    version: item.ref.version,
                    locator: "/artifacts/graphs/0",
                  },
                ],
                links: [],
              },
            },
          ],
        },
      };
    }
    return { text: "MAIN-ANSWER" };
  });
  let runtime, compresser, historian, compression, service;
  const config = {
    cwd: f.cwd,
    dataDir: f.dataDir,
    endpoint: f.endpoint,
    model: "main-local",
    apiKey: "local-only",
    limits: {
      maxConversations: 4,
      maxPrimaryAttempts: 16,
      maxAuxiliaryAttempts: 16,
    },
  };
  try {
    compresser = await createCompresserSession({
      storageDir: join(f.dataDir, "compresser"),
      toolCallingTolerance: 2,
      unresolvedErrorTolerance: 2,
    });
    config.inference = {
      compresserSession: compresser,
      models: [
        {
          key: "primary",
          model: "summary-local",
          endpoint: f.endpoint,
          apiKey: "local-only",
          maxTokens: 4096,
          contextWindow: 32000,
        },
        {
          key: "history",
          model: "history-local",
          endpoint: f.endpoint,
          apiKey: "local-only",
          maxTokens: 4096,
          contextWindow: 32000,
        },
      ],
      policies: [
        {
          strategyId: DEFAULT_STRATEGY_ID,
          modelKeys: ["primary", "history"],
          maxCalls: 16,
          maxJobCalls: 2,
          maxOutputTokens: 2048,
          timeoutMs: 10000,
        },
      ],
    };
    runtime = await createRuntime(config);
    const source = runtime.view().conversations[0],
      { binding } = activate(runtime.root());
    // Advance the real artifact journal after inference has sealed. The same
    // attempt must reach Historian exactly once even if the next reply is lost.
    const adoption = [];
    const port = race ? {
      ...binding,
      artifacts: {
        ...binding.artifacts,
        async append(scope, batch) {
          if (!batch.attemptIds?.length) return binding.artifacts.append(scope, batch);
          const frame = binding.readFrame();
          if (!adoption.length) {
            assert.equal(binding.pendingWork()[0].hasSealedResult, true);
            const parallel = await binding.artifacts.append(frame.basis, {
              expectedVersion: frame.artifacts.version,
              records: [{
                type: "reduce", id: "unrelated", timestamp: new Date().toISOString(),
                atHostEntryId: frame.leafId, op: "queue", source: "user",
                targets: [{ kind: "message", entryId: frame.projection.at(-1).sourceEntryId }],
              }],
            });
            assert.equal(parallel.status, "committed");
          }
          const result = await binding.artifacts.append(scope, batch);
          adoption.push({ batch, result });
          if (result.status === "committed") throw Error("reply lost after native commit");
          return result;
        },
      },
    } : binding;
    compression = createDynamite(port, {
      config: {
        ...smallConfig,
        compressionFormat: "tool",
        autoCompress: false,
        compressionMaxOutputTokens: 2048,
      },
      compressionSession: { maxCalls: 2 },
    });
    const checked = [];
    const targetPolicy = (actorId, target) => {
      checked.push({ actorId, target });
      if (actorId === "catalog-reader" && target.kind === "archive-entry")
        throw Error(
          "This reader can inspect artifacts but not archived messages",
        );
    };
    service = createHistorian({
      runtime,
      source,
      strategyId: DEFAULT_STRATEGY_ID,
      namespace: "books",
      actor: { id: "historian", check() {} },
      check() {},
      checkEvidence: targetPolicy,
      modelKey: "history",
      maxCalls: 2,
      maxAttempts: 8,
      openSession: async () =>
        (historian ??= await createHistorianSession({
          storageDir: join(f.dataDir, "historian"),
          toolCallingTolerance: 2,
          unresolvedErrorTolerance: 2,
        })),
    });
    await service.enable({ from: "future" });
    await turns(runtime.root());
    compression.configure({ autoCompress: true });
    await compression.compress();
    await compression.waitForCompression();
    if (race) {
      assert.deepEqual(adoption.map(a => a.result.status), ["conflict", "committed"]);
      const [first, second] = adoption;
      assert.deepEqual(first.batch.attemptIds, second.batch.attemptIds);
      assert.equal(second.batch.expectedVersion, first.batch.expectedVersion + 1);
      assert.equal(second.batch.transactionId, second.result.transactionId);
      assert.equal(binding.pendingWork().length, 0);
      assert.equal((await compression.artifacts()).length, 1);
      assert.equal(binding.readFrame().artifacts.records.filter(r => r.type === "block").length, 1);
    }
    assert.equal(
      f.requests.filter((p) => p.model === "summary-local").length,
      1,
    );
    for (let i = 0; i < 8; i++) {
      const step = await service.pump();
      if (step.kind === "published") break;
      assert.equal(step.kind, "advanced");
    }
    assert.ok(historianInput?.batch[0].record.artifacts);
    if (race) {
      assert.equal(historianInput.batch.length, 1);
      assert.equal(f.requests.filter(p => p.model === "history-local").length, 1);
      assert.equal(f.requests.filter(p => p.model === "summary-local").length, 1);
    }
    assert.equal(
      historianInput.batch[0].record.artifacts.clues[0].text,
      "Review the unverified result",
    );
    const client = service.book.connect({ id: "reader", check() {} }),
      head = await client.open();
    assert.equal(head.revision, 1);
    const graph = await client.read({
      revision: 1,
      id: historianInput.newIdPrefix + "graph",
    });
    assert.equal(graph.text, "Outcome remains unverified");
    const actual = await client.source({ ref: graph.sources[0], limit: 16384 });
    assert.equal(JSON.parse(actual.text).title, "Observed sequence");
    assert.ok(
      actual.sources?.length,
      "Graph source must expose the fixed original entry references",
    );
    const original = await client.source({
      ref: actual.sources[0],
      limit: 16384,
    });
    assert.match(original.text, /SOURCE-|MAIN-ANSWER/);
    const slot = historianInput.batch[0].record;
    assert.ok(
      checked.some(
        ({ actorId, target }) =>
          actorId === "reader" &&
          target.kind === "archive-entry" &&
          target.entryId === slot.originalBlockIds[0] &&
          target.contentVersion === slot.sourceContentVersions[0],
      ),
    );
    const restricted = service.book.connect({
      id: "catalog-reader",
      check() {},
    });
    assert.deepEqual(
      await restricted.read({ revision: 1, id: graph.id }),
      graph,
    );
    assert.deepEqual(
      await restricted.source({ ref: graph.sources[0], limit: 16384 }),
      actual,
    );
    await assert.rejects(restricted.source({ ref: actual.sources[0] }), {
      code: "denied",
    });
    checked.length = 0;
    client.checkPublication(original);
    assert.ok(
      checked.some(
        ({ target }) =>
          target.kind === "archive-entry" &&
          target.entryId === slot.originalBlockIds[0] &&
          target.contentVersion === slot.sourceContentVersions[0],
      ),
    );
    const priorGraphId = graph.id,
      priorMaterial = historianInput.batch[0].record;
    const artifactHead = await runtime
      .artifactHistory(source, DEFAULT_STRATEGY_ID, () => {})
      .head();
    await binding.artifacts.append(binding.readFrame().basis, {
      expectedVersion: artifactHead,
      records: [
        {
          ...priorMaterial,
          id: "later-local-material",
          text: "Later local observation over the same fixed sources",
        },
      ],
    });
    for (let i = 0; i < 8; i++) {
      if ((await service.pump()).kind === "published") break;
    }
    assert.ok(historianInput.existing.some((item) => item.id === priorGraphId));
    assert.ok(
      historianInput.retrieval?.some(
        (item) => item.id === priorGraphId && item.reason === "source-overlap",
      ),
      "Historian must know which prior entries share original evidence",
    );
    const callsBeforeDuplicate = f.requests.length;
    await binding.artifacts.append(binding.readFrame().basis, {
      expectedVersion: await runtime
        .artifactHistory(source, DEFAULT_STRATEGY_ID, () => {})
        .head(),
      records: [historianInput.batch[0].record],
    });
    assert.equal((await service.pump()).kind, "advanced");
    assert.equal(
      f.requests.length,
      callsBeforeDuplicate,
      "An identical committed bundle cannot spend another request",
    );
    assert.equal((await client.open()).revision, 2);
    const file = runtime.view().sessionFile,
      count = f.requests.length;
    compression.dispose();
    await service.close();
    await compresser.close();
    await historian.close();
    await runtime.close();
    runtime = await createRuntime({
      ...config,
      inference: { ...config.inference, compresserSession: undefined },
      reopenSessionFile: file,
      observation: "lazy",
    });
    const passiveOptions = {
      runtime,
      source: runtime.view().conversations[0],
      strategyId: DEFAULT_STRATEGY_ID,
      namespace: "books",
      actor: { id: "historian", check() {} },
      check() {},
      checkEvidence: targetPolicy,
      modelKey: "history",
      maxCalls: 2,
      maxAttempts: 8,
      openSession: async () => {
        throw Error("Passive Book must not open a producer");
      },
    };
    service = createHistorian(passiveOptions);
    const reopened = service.book.connect({ id: "reader", check() {} });
    assert.deepEqual(await reopened.read({ revision: 1, id: graph.id }), graph);
    assert.equal(
      JSON.parse((await reopened.source({ ref: graph.sources[0] })).text).title,
      "Observed sequence",
    );
    assert.deepEqual(
      await reopened.source({ ref: actual.sources[0], limit: 16384 }),
      original,
    );
    await service.close();
    service = createHistorian({
      ...passiveOptions,
      checkEvidence: "source-read",
    });
    const uniformReader = service.book.connect({ id: "reader", check() {} });
    const legacy = (await uniformReader.source({ ref: graph.sources[0] }))
      .sources[0];
    assert.equal(legacy.locator, "@original:target:0");
    assert.equal(
      (await uniformReader.source({ ref: legacy, limit: 16384 })).text,
      original.text,
    );
    assert.throws(() => reopened.checkEvidence([legacy]), { code: "denied" });
    assert.equal(f.requests.length, count);
  } finally {
    compression?.dispose();
    await service?.close();
    await historian?.close();
    await compresser?.close();
    await runtime?.close();
    await f.close();
  }
});
