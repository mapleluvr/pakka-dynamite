import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import * as oac from "@earendil-works/pi-ai/api/openai-completions";
import { assembleProduct } from "../src/product.ts";
import { manifest, actions } from "../webui.ts";
import { decodeManifest } from "@pakka/protocol/extensions";
test("plugin manifest consumes the public bounded extension contract", () => {
  decodeManifest(manifest);
});
import { fixture } from "./helpers/durable-fixture.mjs";

test("plugin restores saved per-Conversation settings before input, keeps page reads side-effect-free, and closes cleanly", async () => {
  const f = await fixture("plugin");
  let runtime;
  try {
    const models = createModels();
    models.setProvider(
      createProvider({
        id: "local",
        name: "Local",
        auth: {
          apiKey: {
            name: "Local",
            resolve: async () => ({ auth: { apiKey: "LOCAL-ONLY" } }),
          },
        },
        api: { "openai-completions": oac },
        models: [
          {
            provider: "local",
            id: "main-local",
            name: "Local model",
            api: "openai-completions",
            baseUrl: f.endpoint,
            input: ["text"],
            reasoning: false,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 16000,
            maxTokens: 512,
          },
        ],
      }),
    );
    const config = assembleProduct({
      owner: "Owner",
      runtime: {
        cwd: f.cwd,
        dataDir: f.dataDir,
        models,
        model: "local/main-local",
        observation: "lazy",
      },
    });
    runtime = await createRuntime(config.runtime);
    const actor = { id: "owner" },
      people = { current: () => ({ id: "owner" }), resourceId: ref => ref.conversationId, check: () => {} };
    async function client(ref) {
      const services = await config.extensionServices({
        runtime,
        people,
        runtimeFor: () => runtime,
      });
      return services.dynamite.bind(actor, ref, () => {});
    }
    const target = runtime.view().conversations[0];
    let api = await client(target),
      initial = await api.read();
    assert.equal(initial.available, true);
    assert.equal(initial.config.autoCompress, false);
    assert.equal(
      initial.models.some((row) => row.key === "local/main-local"),
      true,
    );
    const config1 = {
      ...initial.config,
      threshold: { mode: "percentage", percentage: 42 },
      compressionModel: "local/main-local",
    };
    const receipt = await api.save({
      requestId: "save-one",
      expectedVersion: initial.version,
      config: config1,
    });
    assert.equal(receipt.version, 1);
    await api.save({
      requestId: "save-two",
      expectedVersion: 1,
      config: { ...config1, threshold: { mode: "percentage", percentage: 51 } },
    });
    assert.equal(
      (
        await api.save({
          requestId: "save-one",
          expectedVersion: 0,
          config: config1,
        })
      ).version,
      1,
    );
    assert.equal((await api.read()).config.threshold.percentage, 51);
    const second = await runtime.createConversation({
      key: "second",
      profile: "default",
    });
    assert.equal((await (await client(second)).read()).version, 0);
    const context={requestId:"stale-wire",service:()=>api};
    const denied=await actions.save(context,{expectedVersion:0,config:config1,history:null});
    assert.equal(denied.kind,"rejected");assert.equal(denied.code,"conflict");
    await api.save({requestId:"history-settings",expectedVersion:2,config:{...config1,threshold:{mode:"percentage",percentage:51}},history:{modelKey:"local/main-local",maxCalls:4,maxAttempts:100}});
    assert.equal((await api.read()).historian.mode,"disabled");
    const sessionFile = runtime.view().sessionFile;
    await runtime.close();
    runtime = await createRuntime({
      ...config.runtime,
      reopenSessionFile: sessionFile,
    });
    api = await client(
      runtime.view().conversations.find((row) => row.key === target.key),
    );
    const restored = await api.read();
    assert.equal(restored.config.threshold.percentage, 51);
    assert.equal(restored.version, 3);
    assert.equal(restored.history.modelKey,"local/main-local");assert.equal(restored.historian.mode,"disabled");
    assert.equal(f.requests.length, 0);
  } finally {
    await runtime?.close();
    await f.close();
  }
});
