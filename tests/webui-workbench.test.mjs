import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "@pakka/agent";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import * as oac from "@earendil-works/pi-ai/api/openai-completions";
import { decodeManifest, decodeValue } from "@pakka/protocol/extensions";
import { assembleProduct } from "../src/product.ts";
import { createHistoryBookService } from "../src/history-book.ts";
import { manifest, actions } from "../webui.ts";
import { fixture } from "./helpers/durable-fixture.mjs";

test("manifest declares UI API 2 utility pane, app workbench, resident, entries, and full read-model actions", () => {
  decodeManifest(manifest);
  assert.equal(manifest.facets.webui.api, 2);
  assert.equal(manifest.facets.webui.runtime, "react19-astryx0.7.15");
  assert.ok(manifest.residents?.some((r) => r.id === "indicator" && r.scope === "conversation"));
  assert.ok(manifest.interfaces.some((i) => i.id === "pane" && i.slot === "panel" && i.scope === "conversation"));
  assert.ok(manifest.interfaces.some((i) => i.id === "workbench" && i.slot === "page" && i.scope === "app"));
  assert.ok(manifest.interfaces.some((i) => i.id === "configuration" && i.slot === "settings" && i.scope === "conversation"));
  assert.ok(manifest.entries?.some((e) => e.location === "workbench" && e.scope === "app"));
  assert.ok(manifest.entries?.some((e) => e.location === "conversation" && e.scope === "conversation" && e.interface === "pane"));
  assert.ok(manifest.entries?.some((e) => e.location === "conversation" && e.scope === "conversation" && e.export));
  for (const id of [
    "conversations",
    "view",
    "projection",
    "changes",
    "search",
    "expand",
    "artifacts",
    "book-status",
    "book-list",
    "book-entity",
    "book-source",
    "save",
    "receipt",
    "reconcile",
    "run",
  ]) {
    const decl = manifest.actions.find((a) => a.id === id);
    assert.ok(decl, `missing action declaration: ${id}`);
    assert.equal(typeof actions[id], "function", `missing action handler: ${id}`);
    if (!["save", "reconcile", "run"].includes(id)) {
      assert.equal(decl.effect, "read", `action ${id} must be read-only`);
    }
  }
  assert.equal(manifest.actions.find((a) => a.id === "conversations").scope, "app");
});

test("app conversations list, batch-1 read models, and batch-2 split-auth History Book perform zero model calls", async () => {
  const f = await fixture("workbench-readmodel");
  let runtime;
  let allowEvidence = true;
  let evidenceMode = "ok";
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
    const config = assembleProduct(
      {
        owner: "Owner",
        runtime: {
          cwd: f.cwd,
          dataDir: f.dataDir,
          models,
          model: "local/main-local",
          observation: "lazy",
        },
      },
      {
        checkEvidence() {
          if (!allowEvidence) throw new Error("evidence forbidden");
        },
      },
    );
    runtime = await createRuntime(config.runtime);
    const first = runtime.view().conversations[0];
    const second = await runtime.createConversation({ key: "secret-conv", profile: "default" });

    // Seed one real turn on first conversation so raw archive & search have content.
    const host = runtime.root();
    const user = host.connect("ui", ["input.submit"]);
    await user.submit({ key: "seed-1", text: "Investigate UNIQUE_TOKEN_ALPHA indexing latency" });
    await host.waitForIdle();
    const requestsBeforeReads = f.requests.length;

    // Seed a published History Book record while Historian remains disabled (history: null).
    const source = {
      sessionId: first.sessionId,
      conversationId: first.conversationId,
      namespace: "default-context-strategy",
    };
    const evidenceRef = { artifactId: "art-1", version: 1, locator: "/summary" };
    const bookService = createHistoryBookService({
      records: runtime.records({ namespace: "dynamite.books" }),
      source,
      check() {},
      checkEvidence() {},
      async validateEvidence() {},
      async readEvidencePage(_actorId, ref, offset, limit) {
        if (evidenceMode === "unloaded") throw Object.assign(new Error("unloaded"), { code: "unloaded" });
        const text = "FIXED-PROVENANCE-BODY-0123456789";
        const slice = text.slice(offset, offset + limit);
        return { ref, text: slice, offset, nextOffset: offset + slice.length < text.length ? offset + slice.length : null };
      },
    });
    const writer = bookService.connect({ id: "owner", check() {} });
    await writer.edit({
      requestId: "seed-book-1",
      baseRevision: 0,
      title: "Architecture Book",
      changes: [
        {
          kind: "put",
          value: {
            id: "ch-1",
            kind: "chapter",
            title: "Chapter 1: Retrieval",
            text: "Published narrative surviving Historian disable.",
            sources: [evidenceRef],
            links: [],
          },
        },
      ],
    });

    const deniedSet = new Set([second.conversationId]);
    const people = {
      current: (actor) => ({ id: actor.id }),
      resourceId: (ref) => ref.conversationId,
      check: (actor, _perm, resourceId) => {
        if (actor.id === "reader" && resourceId && deniedSet.has(resourceId)) {
          throw new Error("forbidden");
        }
      },
    };
    const workspace = {
      bind: (actor) => ({
        navigation: async () =>
          runtime
            .view()
            .conversations.filter((ref) => actor.id === "owner" || !deniedSet.has(ref.conversationId))
            .map((ref) => ({
              ref,
              name: ref.key === "secret-conv" ? "Secret Thread" : "Primary Thread",
              version: 1,
              archived: false,
            })),
      }),
    };
    const services = await config.extensionServices({
      runtime,
      people,
      workspace,
      runtimeFor: () => runtime,
    });
    const callAction = async (actor, ref, actionId, input = {}) => {
      const bound = services.dynamite.bind(actor, ref, () => {});
      const decl = manifest.actions.find((a) => a.id === actionId);
      const out = await actions[actionId](
        { requestId: `req-${actionId}`, service: () => bound, target: ref },
        input,
      );
      return decodeValue(decl.output, out);
    };

    // App-scoped conversations list enforces per-actor filtering.
    const ownerConvs = await callAction({ id: "owner" }, undefined, "conversations", {});
    assert.equal(ownerConvs.items.length, 2);
    const readerConvs = await callAction({ id: "reader" }, undefined, "conversations", {});
    assert.equal(readerConvs.items.length, 1);
    assert.equal(readerConvs.items[0].name, "Primary Thread");
    assert.equal(readerConvs.items[0].ref.conversationId, first.conversationId);

    // Batch 1 read models: projection, changes, search, expand, artifacts.
    const proj = await callAction({ id: "owner" }, first, "projection", { offset: 0, limit: 32 });
    assert.ok(proj.spans.length >= 1);
    assert.equal(proj.applicationMode, "only-force-push");
    assert.equal(proj.forceThresholdPercentage, 90);

    const chg = await callAction({ id: "owner" }, first, "changes", {});
    assert.deepEqual(chg.compressions, []);
    assert.deepEqual(chg.reduces, []);

    const found = await callAction({ id: "owner" }, first, "search", {
      query: "UNIQUE_TOKEN_ALPHA",
      includeResident: true,
    });
    assert.equal(typeof found.indexComplete, "boolean");
    assert.equal(typeof found.scanComplete, "boolean");
    assert.ok(found.sourceGroups.length >= 1);
    const firstGroup = found.sourceGroups[0];
    const expanded = await callAction({ id: "owner" }, first, "expand", {
      id: firstGroup.docId,
      version: firstGroup.version,
      offset: 0,
      limit: 64,
    });
    assert.match(expanded.text, /UNIQUE_TOKEN_ALPHA/);

    const arts = await callAction({ id: "owner" }, first, "artifacts", { offset: 0, limit: 16 });
    assert.equal(Array.isArray(arts.items), true);

    // Batch 2 History Book read models work even while Historian is disabled (history: null).
    const bStatus = await callAction({ id: "owner" }, first, "book-status", {});
    assert.equal(bStatus.hasPublishedBook, true);
    assert.equal(bStatus.head.revision, 1);
    assert.equal(bStatus.head.title, "Architecture Book");

    const bList = await callAction({ id: "owner" }, first, "book-list", { revision: 1, limit: 16 });
    assert.equal(bList.items.length, 1);
    assert.equal(bList.items[0].id, "ch-1");

    // Split auth: Book entity succeeds even when raw source evidence is forbidden!
    allowEvidence = false;
    const bEntity = await callAction({ id: "owner" }, first, "book-entity", { revision: 1, id: "ch-1" });
    assert.equal(bEntity.entity.title, "Chapter 1: Retrieval");
    assert.equal(bEntity.entity.sources.length, 1);
    const bSourceDenied = await callAction({ id: "owner" }, first, "book-source", {
      ref: evidenceRef,
      offset: 0,
      limit: 128,
    });
    assert.equal(bSourceDenied.status, "forbidden");

    // Zero new model calls happened during ALL read actions!
    assert.equal(f.requests.length, requestsBeforeReads);
  } finally {
    await runtime?.close();
    await f.close();
  }
});
