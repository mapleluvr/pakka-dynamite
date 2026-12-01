import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRuntime } from "@pakka/agent";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import * as oac from "@earendil-works/pi-ai/api/openai-completions";
import { createPocketPeople } from "@pakka/server/pocket";
import { assembleProduct } from "../src/product.ts";
import { actions, dynamiteWorkbenchService, createDynamiteWorkbench } from "../webui.ts";
import { fixture } from "./helpers/durable-fixture.mjs";

test("plugin authorizes the owning Session for reads, writes, receipts and revocation", async () => {
  const f = await fixture("plugin-session-authority");
  let primary, child;
  try {
    const models = createModels();
    models.setProvider(createProvider({ id: "local", name: "Local", auth: { apiKey: { name: "Local", resolve: async () => ({ auth: { apiKey: "LOCAL-ONLY" } }) } }, api: { "openai-completions": oac }, models: [{ provider: "local", id: "main-local", name: "Local", api: "openai-completions", baseUrl: f.endpoint, input: ["text"], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 16000, maxTokens: 512 }] }));
    const base = { cwd: f.cwd, models, model: "local/main-local", observation: "lazy" };
    primary = await createRuntime({ ...base, dataDir: join(f.root, "authority") });
    const config = assembleProduct({ owner: "Owner", runtime: { ...base, dataDir: f.dataDir } });
    child = await createRuntime(config.runtime);
    const primaryRoot = primary.view().conversations[0];
    const childRoot = child.view().conversations[0];
    assert.equal(primaryRoot.conversationId, childRoot.conversationId, "independent Sessions can reuse native IDs");
    const catalog = child.catalog({ namespace: "plugin-reconfigure", maxDeliveries: 16, maxPending: 4 });
    const [member] = await catalog.enroll([{ key: "nn", profile: "default", data: { phase: "active" } }], () => {});
    let target = member.ref;
    assert.notEqual(target.conversationId, primaryRoot.conversationId);
    const people = await createPocketPeople({ runtime: primary, namespace: "plugin-people", resources: () => [...primary.view().conversations, ...child.view().conversations] });
    const owner = await people.initializeOwner("Owner");
    const admin = await people.authenticate(owner.token);
    const services = await config.extensionServices({ runtime: primary, runtimeFor: ref => {
      assert.equal(ref.sessionId, child.view().sessionId);
      return child;
    }, people });
    const bind = (actor, ref = target) => services.dynamite.bind(actor, ref, () => {});
    let api = bind(admin);
    const initial = await api.read();
    assert.equal(initial.available, true);
    assert.equal(initial.target.sessionId, target.sessionId);
    const saved = await api.save({ requestId: "child-save", expectedVersion: 0, config: { ...initial.config, threshold: { mode: "percentage", percentage: 43 } } });
    assert.equal(saved.version, 1);
    assert.equal((await api.receipt("child-save")).version, 1);
    const wire = await actions.view({ service: () => api }, { modelQuery: "" });
    assert.equal(wire.target.sessionId, target.sessionId);

    async function viewer(ref, requestId) {
      const invite = await people.invite(admin, { requestId, role: "viewer", resources: [people.resourceId(ref)], ttlMs: 60000 });
      const issued = await people.redeem(invite.token, requestId);
      return people.authenticate(issued.token);
    }
    const primaryViewer = await viewer(primaryRoot, "primary-viewer");
    await assert.rejects(async () => bind(primaryViewer, childRoot).read(), /denied/i, "a matching native ID in another Session grants no access");
    const childViewer = await viewer(target, "child-viewer");
    const standalone = dynamiteWorkbenchService({ people, workbench: createDynamiteWorkbench({ runtime: child, resolve: async () => null }) });
    assert.equal((await standalone.bind(childViewer, target, () => {}).read()).target.sessionId, target.sessionId);
    await assert.rejects(async () => standalone.bind(primaryViewer, childRoot, () => {}).read(), /denied/i);
    const reader = bind(childViewer);
    assert.equal((await reader.read()).version, 1);
    await assert.rejects(reader.save({ requestId: "viewer-write", expectedVersion: 1, config: initial.config }), /denied/i);
    await people.revokePerson(admin, childViewer.person.id);
    await assert.rejects(reader.read(), /denied/i);

    const movedCwd = join(f.cwd, "moved");
    await mkdir(movedCwd);
    for (const cwd of [movedCwd, f.cwd]) {
      const previous = target;
      const configured = await catalog.configureAgent(target, { cwd }, () => {});
      target = configured.ref;
      assert.notEqual(target.incarnation, previous.incarnation);
      await assert.rejects(api.read(), /changed|stale|mismatch/i);
      api = bind(admin);
      assert.equal((await api.read()).config.threshold.percentage, 43);
      assert.equal((await api.receipt("child-save")).version, 1);
    }
    const sessionFile = child.view().sessionFile;
    await child.close();
    child = await createRuntime({ ...config.runtime, reopenSessionFile: sessionFile });
    api = bind(admin, child.view().conversations.find(ref => ref.key === target.key));
    const restored = await api.read();
    assert.equal(restored.target.sessionId, target.sessionId);
    assert.equal(restored.config.threshold.percentage, 43);
    assert.equal(restored.version, 1);
    assert.equal((await api.receipt("child-save")).version, 1);
    assert.equal(f.requests.length, 0);
  } finally {
    await child?.close();
    await primary?.close();
    await f.close();
  }
});
