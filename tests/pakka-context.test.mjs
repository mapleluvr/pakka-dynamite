import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite, createDynamiteTools } from "../index.ts";
import {
  fixture,
  turns,
  activate,
  smallConfig,
  raw,
  wireText,
} from "./helpers/pakka-fixture.mjs";

test("public host applies direct text, preserves archive and exposes search/expand without auxiliary calls", async () => {
  const f = await fixture("context-direct");
  let service;
  try {
    const host = await f.start(),
      user = await turns(host),
      { binding } = activate(host);
    service = createDynamite(binding, { config: smallConfig });
    const before = await raw(host),
      requests = f.requests.length;
    const a = await service.submitCompression({
      id: "direct",
      tags: "#3-4",
      replacementText: "Verified direct replacement",
    });
    assert.equal(a.state, "queued");
    await service.flush();
    await user.submit({ key: "after", text: "after" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    assert.match(wireText(f.requests.at(-1)), /Verified direct replacement/);
    assert.match(wireText(f.requests.at(-1)), /SOURCE-2/);
    assert.ok((await raw(host)).startsWith(before));
    assert.equal(f.requests.length, requests + 1);
    const hit = service
      .search({ query: "SOURCE-2", mode: "exact" })
      .hits.find((h) => h.kind === "raw");
    assert.ok(hit);
    assert.equal(hit.resident, true);
    assert.match(
      service.expand({ id: hit.id, version: hit.version }).text,
      /SOURCE-2/,
    );
    const sessionFile=host.view().sessionFile;
    const derived=service.search({query:"Verified direct replacement"}).hits.find(hit=>hit.kind==="p1");
    assert.equal(derived.sourceStatus,"current");assert.equal(derived.sourceRefs.length,2);
    assert.match(service.expand({...derived.sourceRefs[0]}).text,/SOURCE-2/);
    service.dispose();
    await host.dispose();
    const reopened=await f.start({reopenSessionFile:sessionFile});
    const fresh=activate(reopened);
    service = createDynamite(fresh.binding, { config: smallConfig });
    assert.equal((await service.changes())[0].state, "applied");
    // A saved workbench link must work on a cold reopen before the first search.
    const saved = { id: hit.id, version: hit.version };
    const resume = service.workingHistory({view:"resume",tokenLimit:2048});
    assert.match(resume.users[0].text,/after$/);
    assert.match(resume.phases[0].text,/Verified direct/);
    assert.equal(resume.phases[0].version,derived.version);
    const one=service.workingHistory({view:"users",limit:1});
    assert.equal(one.nextBefore,one.users[0].tag);
    const older=service.workingHistory({view:"users",limit:1,before:one.nextBefore});
    assert(older.users[0].tag<one.users[0].tag);
    assert.equal(service.workingHistory({view:"users",tokenLimit:1}).reason,"insufficient_budget");
    assert.throws(()=>service.workingHistory({view:"resume",tag:1}),/history/i);
    assert.match(service.expandDetailed(saved).text, /SOURCE-2/);
    assert.match(service.expandDetailed({ id: derived.id, version: derived.version }).text, /Verified direct/);
    assert.throws(() => service.expandDetailed({ ...saved, version: "stale" }), /version|unavailable/i);
    assert.equal(service.search({query:"SOURCE-2",mode:"exact"}).hits.length,1);
    fresh.owner.deactivateStrategy("default-context-strategy");
    assert.throws(() => service.workingHistory({view:"users"}),/lease|active|revoked|strategy/i);
    assert.throws(() => service.expandDetailed(saved), /lease|active|revoked|strategy/i);
    assert.throws(()=>service.expand({id:hit.id,version:hit.version}),/lease|active|revoked|strategy/i);
    assert.equal(f.requests.length, requests + 1);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("external compiler captures fixed sources and stops publishing after disposal", async () => {
  const f = await fixture("compiler-public", () => ({ text: "MAIN-ANSWER" }));
  let service;
  try {
    const host = await f.start();
    await turns(host);
    const { binding } = activate(host);
    service = createDynamite(binding, { config: smallConfig });
    const target = await service.prepareCompilation({
      id: "external-plan",
      tags: "#3-4",
    });
    assert.equal(target.source.entryIds.length, 2);
    assert.ok(JSON.stringify(target.source.messages).includes("SOURCE-2"));
    const receipt = await target.submit(
      "An external finite compiler preserved the original source and decisions.",
    );
    assert.equal(receipt.state, "queued");
    service.dispose();
    await assert.rejects(target.submit("Changed text"), /disposed|shutdown/);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("public delegated compression uses a fixed finite job when background generation is disabled", async () => {
  const f = await fixture("delegate-public", (payload) => ({
    text:
      payload.model === "primary-summary"
        ? "A sufficiently detailed delegated replacement preserves the exact source identifiers and observations for this target."
        : "MAIN-ANSWER",
  }));
  let service;
  try {
    const host = await f.start();
    await turns(host);
    const { binding } = activate(host);
    service = createDynamite(binding, {
      config: { ...smallConfig, autoCompress: false },
    });
    const receipt = await service.delegateCompression({
      id: "delegate-public",
      tags: "#3-4",
      instructions: "Keep source identifiers",
    });
    assert.equal(receipt.state, "queued");
    assert.equal(
      f.requests.filter((p) => p.model === "primary-summary").length,
      1,
    );
    await service.delegateCompression({
      id: "delegate-public",
      tags: "#3-4",
      instructions: "Keep source identifiers",
    });
    assert.equal(
      f.requests.filter((p) => p.model === "primary-summary").length,
      1,
    );
    await service.flush();
    assert.equal((await service.changes())[0].state, "applied");
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("actual ctx_compress invocation preserves raw arguments and retires the completed duplicate after adoption", async () => {
  let requested = false;
  const summary =
    "UNIQUE-DIRECT-TEXT " + "Preserve the revised source decision. ".repeat(10);
  const f = await fixture("context-call", (_payload, n) =>
    requested && n === 5
      ? {
          tool: "ctx_compress",
          args: { id: "call-direct", tags: "#3-4", replacementText: summary },
        }
      : { text: "MAIN-ANSWER" },
  );
  let service;
  try {
    const host = await f.start({ tools: createDynamiteTools(() => service) });
    const user = await turns(host);
    const { binding } = activate(host);
    service = createDynamite(binding, { config: smallConfig });
    requested = true;
    await user.submit({ key: "compress-call", text: "compress now" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    assert.equal((await service.changes())[0].state, "queued");
    await service.flush();
    for (let i = 0; i < 3; i++) {
      await user.submit({ key: "age-" + i, text: "next" });
      await host.waitForIdle();
      assert.equal(host.view().phase, "ready", host.view().lastError);
    }
    const payload = JSON.stringify(f.requests.at(-1));
    assert.equal(payload.split("UNIQUE-DIRECT-TEXT").length - 1, 1);
    assert.match(await raw(host), /UNIQUE-DIRECT-TEXT/);
    assert.match(payload, /replacementRef/);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("all context tools require an original scoped invocation", async () => {
  const f = await fixture("context-tools");
  let service;
  try {
    const tools = createDynamiteTools(() => service);
    const host = await f.start({ tools });
    await turns(host);
    const { binding } = activate(host);
    service = createDynamite(binding, { config: smallConfig });
    assert.deepEqual(
      tools.map((t) => t.name),
      ["ctx_reduce", "ctx_search", "ctx_expand", "ctx_compress"],
    );
    for (const tool of tools)
      await assert.rejects(
        tool.execute({
          query: "source",
          id: "a",
          version: "v",
          tags: "#3",
          replacementText: "text",
        }),
        /invocation scope/,
      );
  } finally {
    service?.dispose();
    await f.close();
  }
});
