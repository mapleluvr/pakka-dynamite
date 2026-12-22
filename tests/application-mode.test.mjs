import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG, normalizeConfig } from "../src/config.ts";
import { validateDynamiteConfig } from "../src/settings.ts";
import { DynamiteRuntime } from "../src/runtime.ts";
import { createDynamite, createDynamiteTools } from "../src/pakka-adapter.ts";
import { contentFingerprint } from "../src/compressor.ts";
import { parseTags } from "../src/tags.ts";
import { activate, fixture as durableFixture, turns } from "./helpers/pakka-fixture.mjs";

function runtimeFixture(configPatch = {}) {
  const entries = [];
  const rawMessages = [];
  const contextEntries = [];
  for (let i = 1; i <= 16; i++) {
    const id = `e${i}`;
    const msg =
      i % 2 === 1
        ? { role: "user", content: `Question step ${i} ${"x".repeat(40)}` }
        : {
            role: "assistant",
            content: `Answer step ${i} ${"y".repeat(40)}`,
            usage: { input: 200 * i, output: 40, cacheRead: 0, cacheWrite: 0 },
          };
    const entry = { id, parentId: i === 1 ? null : `e${i - 1}`, type: "message" };
    entries.push(entry);
    rawMessages.push({ entryId: id, messages: [msg] });
    contextEntries.push({ entry, messages: [msg], contentVersion: `v-${i}` });
  }
  const frame = {
    basis: Symbol("basis"),
    lifecycle: { generation: "g1", navigation: "n1", owner: "o1" },
    session: { sessionId: "s-mode", cwd: "/tmp" },
    leafId: "e16",
    fileEntries: entries,
    rawMessages,
    contextEntries,
    usage: { tokens: 3200, percent: 32, contextWindow: 10000 },
    artifacts: { key: "k-mode", version: "1", records: [] },
  };
  let config = {
    ...structuredClone(DEFAULT_CONFIG),
    protectedTail: { steps: 2, tokens: 100 },
    ...configPatch,
  };
  const runtime = new DynamiteRuntime({
    config: () => config,
    now: () => "2026-12-09T00:00:00.000Z",
    ports: {
      async append(commit) {
        if (commit.expectedVersion !== frame.artifacts.version) return { status: "conflict" };
        frame.artifacts.records.push(...structuredClone(commit.records));
        frame.artifacts.version = String(Number(frame.artifacts.version) + 1);
        return { status: "committed", version: frame.artifacts.version };
      },
      async createJob() {
        return {
          signal: new AbortController().signal,
          check() {},
          async infer() {
            throw new Error("unexpected model call");
          },
        };
      },
    },
  });
  const view = { readFrame: () => frame };
  const seedBackgroundBlock = (from, to, blockId = 1) => {
    const slice = contextEntries.slice(from - 1, to);
    frame.artifacts.records.push({
      type: "block",
      id: `bg-${blockId}`,
      timestamp: "2026-12-09T00:00:00.000Z",
      atHostEntryId: frame.leafId,
      blockId,
      runId: `run-${blockId}`,
      originalBlockIds: slice.map((item) => item.entry.id),
      text: "Background P1 summary covering earlier steps with exact identifiers.",
      verified: true,
      sourceFingerprint: contentFingerprint(slice.flatMap((item) => item.messages)),
      sourceContentVersions: slice.map((item) => item.contentVersion),
      contextContentVersions: [],
    });
    frame.artifacts.version = String(Number(frame.artifacts.version) + 1);
  };
  return {
    frame,
    runtime,
    view,
    seedBackgroundBlock,
    setConfig(patch) {
      config = { ...config, ...patch };
    },
  };
}

test("default applicationMode is only-force-push with forceThresholdPercentage 90 and rejects legacy agent", () => {
  assert.equal(DEFAULT_CONFIG.applicationMode, "only-force-push");
  assert.equal(DEFAULT_CONFIG.forceThresholdPercentage, 90);
  const normalized = normalizeConfig({ applicationMode: "agent" });
  assert.equal(normalized.config.applicationMode, "only-force-push");
  assert.ok(normalized.warnings.some((w) => /applicationMode/.test(w)));
  assert.throws(
    () => validateDynamiteConfig({ ...DEFAULT_CONFIG, applicationMode: "agent" }),
    /Invalid Dynamite configuration/,
  );
});

test("only-force-push keeps background P1 queued on flush and applies it only on Force-Compact", async () => {
  const f = runtimeFixture();
  f.seedBackgroundBlock(1, 10, 1);

  const flushed = await f.runtime.flush(f.view);
  assert.equal(flushed.ok, false);
  assert.equal((await f.runtime.projection(f.view)).summaryRanges.length, 0);

  // Explicit Agent ctx_reduce and ctx_compress still apply on flush in only-force-push mode.
  await f.runtime.submitCompression(
    { id: "c-1", tags: "#11-12", replacementText: "Manual agent replacement summary for steps 11-12." },
    f.view,
  );
  await f.runtime.reduce(parseTags("#13").targets, "model", f.view, "spent");
  const applied = await f.runtime.flush(f.view);
  assert.equal(applied.ok, true);
  const afterFlush = await f.runtime.projection(f.view);
  assert.equal(afterFlush.summaryRanges.length, 1);
  // User text (e11) stays in the request, only the assistant entry is replaced.
  assert.deepEqual(afterFlush.summaryRanges[0].sourceEntryIds, ["e12"]);

  // Crossing default 90% Force-Compact line applies ready background P1.
  f.frame.requestTokens = 9400;
  const forced = await f.runtime.projection(f.view);
  assert.equal(forced.summaryRanges.length, 2);
  assert.equal(f.frame.artifacts.records.at(-1).lastTrigger.cause, "force");
});

test("switching to automatic enables ordinary background P1 and disables ctx_compress mutations while keeping receipt lookup", async () => {
  const f = runtimeFixture();
  await f.runtime.submitCompression(
    { id: "prior-op", tags: "#3-4", replacementText: "Submitted before switching to automatic mode." },
    f.view,
  );

  // Switch to automatic.
  f.setConfig({ applicationMode: "automatic" });
  await assert.rejects(
    f.runtime.submitCompression(
      { id: "blocked-op", tags: "#5-6", replacementText: "Should be blocked in automatic mode." },
      f.view,
    ),
    /ctx_compress.*automatic/i,
  );
  await assert.rejects(
    f.runtime.delegateCompression(
      { id: "blocked-del", tags: "#5-6", instructions: "summarize" },
      f.view,
      { model: { provider: "local", id: "m" }, attemptsPerModel: 1 },
    ),
    /ctx_compress.*automatic/i,
  );
  await assert.rejects(
    f.runtime.prepareCompilation({ id: "blocked-prep", tags: "#5-6" }, f.view),
    /ctx_compress.*automatic/i,
  );
  await assert.rejects(
    f.runtime.editPairs({ id: "blocked-pair", edits: [{ resultTag: 3, changes: [] }] }, f.view),
    /ctx_compress.*automatic/i,
  );
  // Existing receipts stay readable.
  const receipts = await f.runtime.changes(f.view);
  assert.equal(receipts.find((item) => item.id === "prior-op")?.state, "queued");

  // Background P1 applies on flush in automatic mode.
  f.seedBackgroundBlock(7, 10, 9);
  const flushed = await f.runtime.flush(f.view);
  assert.equal(flushed.ok, true);
  const proj = await f.runtime.projection(f.view);
  assert.ok(proj.summaryRanges.some((r) => r.sourceEntryIds.includes("e7")));

  // Switching back to only-force-push re-enables ctx_compress.
  f.setConfig({ applicationMode: "only-force-push" });
  const resumed = await f.runtime.submitCompression(
    { id: "resumed-op", tags: "#11-12", replacementText: "Allowed again after switching back." },
    f.view,
  );
  assert.equal(resumed.state, "queued");
});

test("native ctx_compress tool rejects submissions in automatic mode and still reads existing receipts by id", async () => {
  let step = 0;
  const f = await durableFixture("mode-tool", () => {
    step++;
    if (step === 5) {
      return {
        tool: "ctx_compress",
        args: { id: "keep-id", tags: "#3-4", replacementText: "Saved in only-force-push mode " + "z".repeat(40) },
      };
    }
    if (step === 7) {
      return {
        tool: "ctx_compress",
        args: { id: "new-in-auto", tags: "#5-6", replacementText: "Must be rejected in automatic mode" },
      };
    }
    if (step === 9) {
      return { tool: "ctx_compress", args: { id: "keep-id" } };
    }
    return { text: "OK" };
  });
  let service;
  try {
    const tools = createDynamiteTools(() => service);
    const host = await f.start({ tools });
    const user = await turns(host);
    const { binding } = activate(host);
    service = createDynamite(binding, {
      config: {
        autoCompress: false,
        protectedTail: { steps: 2, tokens: 100 },
        forceThresholdPercentage: 90,
      },
    });
    assert.equal(service.config().applicationMode, "only-force-push");
    await user.submit({ key: "t1", text: "compress one" });
    await host.waitForIdle();
    assert.equal((await service.changes()).some((c) => c.id === "keep-id"), true);

    service.configure({ applicationMode: "automatic" });
    await user.submit({ key: "t2", text: "try compress in auto" });
    await host.waitForIdle();
    assert.equal((await service.changes()).some((c) => c.id === "new-in-auto"), false);

    // Reading the earlier receipt by id succeeds even while in automatic mode.
    await user.submit({ key: "t3", text: "check receipt" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    const lastPayload = JSON.stringify(f.requests.at(-1));
    assert.match(lastPayload, /keep-id/);
    assert.match(lastPayload, /queued/);
  } finally {
    service?.dispose();
    await f.close();
  }
});
