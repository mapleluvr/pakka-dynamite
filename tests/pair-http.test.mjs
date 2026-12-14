import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite, createDynamiteTools } from "../index.ts";
import { fixture, activate, smallConfig, raw, wireText } from "./helpers/pakka-fixture.mjs";

test("Pakka: edit the script once, keep the result, then read original fields after restart", async () => {
  const script = "unique-pair-source-" + "中😀abc".repeat(4000);
  const edit = {
    id: "trim-1",
    edits: [{ resultTag: 3, mode: "replace", changes: [{ key: "/result", keep: true }] }],
  };
  const f = await fixture("pair-field", (_, n) => {
    if (n === 1) return { tool: "graph_form", args: { code: script } };
    if (n === 2) return { tool: "ctx_compress", args: edit };
    if (n === 3) return { tool: "ctx_expand", args: { tag: 3, key: "/call/code", tokenLimit: 360 } };
    return { text: "done" };
  });
  let service,
    executions = 0;
  const tools = [
    ...createDynamiteTools(() => service),
    {
      name: "graph_form",
      description: "compile",
      parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
      execute: async (a) => {
        executions++;
        assert.equal(a.code, script);
        return "graph-id";
      },
    },
  ];
  const options = {
    config: { ...smallConfig, threshold: { mode: "tokens", tokens: 1000 }, queueThresholdTokens: 1 },
    feedback: { countText: (t) => [...t].length },
  };
  try {
    const host = await f.start({ tools });
    service = createDynamite(activate(host).binding, options);
    await host.connect("ui", ["input.submit"]).submit({ key: "edit", text: "compile" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    assert.equal(f.requests.length, 4);
    assert.match(wireText(f.requests[2]), /queued/);
    assert.ok(JSON.stringify(f.requests[2]).includes(script));
    const sent = f.requests[3];
    assert.match(wireText(sent), /dynamite-holder/);
    assert.match(wireText(sent), /graph-id/);
    assert.ok(!JSON.stringify(sent).includes(script));
    const receipt = sent.messages.filter((m) => m.role === "tool").at(-1).content;
    const body = receipt.slice(receipt.indexOf("{"));
    const page = JSON.parse(body);
    assert.ok(page.text.startsWith("unique-pair-source"));
    assert.equal(page.tokenCount, [...body].length);
    assert.ok(page.tokenCount <= 360);
    assert.ok((await raw(host)).includes(script));
    const reopenSessionFile = host.view().sessionFile;
    service.dispose();
    await host.dispose();
    const next = await f.start({ reopenSessionFile, tools });
    const fresh = activate(next);
    service = createDynamite(fresh.binding, options);
    await next.connect("ui", ["input.submit"]).submit({ key: "again", text: "continue" });
    await next.waitForIdle();
    assert.match(wireText(f.requests.at(-1)), /dynamite-holder/);
    assert.ok(!JSON.stringify(f.requests.at(-1)).includes(script));
    assert.equal(executions, 1);
    assert.equal((await service.editPairs(edit)).edits[0].state, "applied");
    const more = service.expand({
      id: page.id,
      version: page.version,
      offset: page.nextOffset,
      tokenLimit: 420,
    });
    assert.equal(page.text + more.text, script.slice(0, more.end));
    assert.equal(service.expand({ tag: 3, key: "/result" }).text, "graph-id");
    assert.match(service.expand({ tag: 2, tokenLimit: 480 }).text, /unique-pair-source/);
    const hit = service
      .search({ query: "unique-pair-source", mode: "exact", tokenLimit: 1500 })
      .hits.find((h) => h.role === "assistant");
    assert.equal(hit.resident, false);
    assert.match(
      service.expand({ id: hit.id, version: hit.version, ...hit.readHint }).text,
      /unique-pair-source/,
    );
    await assert.rejects(
      service.submitCompression({ id: edit.id, tags: "#2-3", replacementText: "should never apply" }),
      /reused/,
    );
    const denied = await service.reduce("#3");
    assert.match(JSON.stringify(denied.rejected), /Pair edit/);
    fresh.owner.deactivateStrategy("default-context-strategy");
    assert.throws(
      () => service.expand({ id: page.id, version: page.version, offset: page.nextOffset }),
      /lease|active|revoked|strategy/i,
    );
    await assert.rejects(service.pairReceipt(edit.id), /lease|active|revoked|strategy/i);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("Pakka: parallel calls retain sibling data and search pages survive the search tool's own new messages", async () => {
  const script = "unique-input " + "n".repeat(8000);
  const search = { query: "PROOF", mode: "exact", limit: 1, tokenLimit: 1800 };
  const receipt = (payload) => {
    const result = payload.messages.filter((m) => m.role === "tool").at(-1).content;
    return JSON.parse(result.slice(result.indexOf("{")));
  };
  const f = await fixture("pair-parallel", (payload, n) => {
    const call = (code) => ({ tool: "graph_form", args: { code } });
    if (n === 1) return { tools: [call(script), call("sibling-body")] };
    if (n === 2)
      return {
        tool: "ctx_compress",
        args: {
          id: "save-1",
          edits: [
            { resultTag: 3, mode: "patch", changes: [{ key: "/call/code", value: "saved-script" }] },
            { resultTag: 4, mode: "replace", changes: [{ key: "/missing", value: "ignored" }] },
          ],
        },
      };
    if (n === 3) return { tool: "ctx_search", args: search };
    if (n === 4) return { tool: "ctx_search", args: { ...search, cursor: receipt(payload).cursor } };
    return { text: "done" };
  });
  let service;
  const runs = [];
  const tools = [
    ...createDynamiteTools(() => service),
    {
      name: "graph_form",
      description: "compile",
      parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
      execute: async (a) => {
        runs.push(a.code);
        return a.code === script ? "PROOF A" : "PROOF B";
      },
    },
  ];
  try {
    const host = await f.start({ tools });
    service = createDynamite(activate(host).binding, { config: { ...smallConfig, threshold: { mode: "tokens", tokens: 1000 }, queueThresholdTokens: 1 } });
    await host.connect("ui", ["input.submit"]).submit({ key: "edit", text: "compile" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    assert.equal(f.requests.length, 5);
    assert.deepEqual(runs, [script, "sibling-body"]);
    assert.deepEqual(
      receipt(f.requests[2]).edits.map((e) => e.state),
      ["queued", "rejected"],
    );
    const final = wireText(f.requests[4]);
    assert.match(final, /saved-script/);
    assert.match(final, /sibling-body/);
    assert.match(final, /PROOF A/);
    assert.match(final, /PROOF B/);
    assert.ok(!JSON.stringify(f.requests[4]).includes(script));
    const first = receipt(f.requests[3]);
    assert.ok(first.cursor);
    assert.doesNotMatch(final, /Stale or foreign/);
    const second = receipt(f.requests[4]);
    assert.equal(second.revision, first.revision);
    assert.deepEqual(
      [first, second].map((page) => page.hits[0].role),
      ["toolResult", "toolResult"],
    );
    assert.deepEqual([first, second].map((page) => page.hits[0].excerpt).sort(), [
      "toolResult\nPROOF A",
      "toolResult\nPROOF B",
    ]);
    assert.notEqual(second.hits[0].id, first.hits[0].id);
  } finally {
    service?.dispose();
    await f.close();
  }
});
