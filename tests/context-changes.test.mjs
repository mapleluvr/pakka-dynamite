import assert from "node:assert/strict";
import { test } from "node:test";
import { DynamiteRuntime } from "../src/runtime.ts";
import { contentFingerprint } from "../src/compressor.ts";
import { decodeRecords } from "../src/store.ts";
import { parseTags } from "../src/tags.ts";
import { compressionWork, readCompressionWork } from "../src/work.ts";

function fixture(config = {}) {
  const entries = Array.from({ length: 24 }, (_, i) => ({
    id: `e${i + 1}`,
    parentId: i ? `e${i}` : null,
    type: "message",
    message: { role: i % 2 ? "assistant" : "user", content: `source-${i + 1}` },
  }));
  const frame = {
    basis: {},
    lifecycle: { generation: 1, navigation: "a", owner: "owner" },
    session: { sessionId: "session", cwd: "/project" },
    leafId: "e24",
    fileEntries: entries,
    rawMessages: entries.map((e) => ({ entryId: e.id, messages: [e.message] })),
    contextEntries: entries.map((e) => ({
      entry: e,
      messages: [e.message],
      contentVersion: "v-" + e.id,
    })),
    usage: { tokens: 100, percent: 1, contextWindow: 10000 },
    artifacts: { key: "test", version: "0", records: [] },
  };
  let calls = 0;
  const ports = {
    append(input) {
      assert.equal(input.expectedVersion, frame.artifacts.version);
      decodeRecords(input.records);
      frame.artifacts = {
        ...frame.artifacts,
        version: String(Number(frame.artifacts.version) + 1),
        records: [
          ...frame.artifacts.records,
          ...structuredClone(input.records),
        ],
      };
      return { status: "committed", version: frame.artifacts.version };
    },
    createJob() {
      return {
        signal: new AbortController().signal,
        check() {},
        async infer() {
          calls++;
          throw Error("Unexpected inference");
        },
      };
    },
  };
  const options = {
    config: { protectedTail: { steps: 2, tokens: 1 }, ...config },
    ports,
  };
  return {
    frame,
    options,
    runtime: new DynamiteRuntime(options),
    view: { readFrame: () => frame },
    get calls() {
      return calls;
    },
    seed(from, to, id) {
      const parts = frame.contextEntries.slice(from - 1, to);
      frame.artifacts.records.push({
        type: "block",
        id: "block-" + id,
        blockId: id,
        runId: "run-" + id,
        timestamp: "2026-12-08",
        atHostEntryId: "e24",
        originalBlockIds: parts.map((p) => p.entry.id),
        text: "background-" + id,
        verified: true,
        sourceFingerprint: contentFingerprint(parts.flatMap((p) => p.messages)),
        sourceContentVersions: parts.map((p) => p.contentVersion),
        contextContentVersions: [],
      });
    },
  };
}

test("merging summaries preserves correction and collaboration through reopen without restoring old work", async () => {
  const f = fixture({ applicationMode:"automatic" });
  Object.assign(f.frame.fileEntries[3].message,{role:"custom",customType:"intercom_message",content:"external contribution"});
  f.seed(1, 2, 1);
  f.seed(6, 8, 2);
  await f.runtime.flush(f.view);
  f.options.config.applicationMode = "only-force-push";
  const receipt = await f.runtime.submitCompression({
    id:"merge", tags:"Compaction:1-2", replacementText:"combined",
  }, f.view);
  assert.deepEqual(receipt.preservedUserIds, ["e3","e5"]);
  assert.deepEqual(receipt.preservedCustomIds, ["e4"]);
  await f.runtime.flush(f.view);
  const reopened = new DynamiteRuntime(f.options);
  const ranges = (await reopened.projection(f.view)).summaryRanges;
  assert.deepEqual(ranges.map(r=>r.sourceEntryIds), [["e1","e2"],["e6","e7","e8"]]);
  const again = await reopened.submitCompression({
    id:"again",tags:"Compaction:3",replacementText:"twice",
  },f.view);
  assert.deepEqual(again.preservedCustomIds, ["e4"]);
  const saved = f.frame.artifacts.records.find(r=>r.id==="merge" && r.type==="block");
  assert(saved);
  const forged = structuredClone(saved);
  forged.change.preservedCustomIds = ["e6"];
  assert.throws(()=>decodeRecords([forged]));
  assert.equal(f.calls, 0);
});

test("preserved corrections are not owned or retired by the enclosing phase", async () => {
  const f = fixture({ applicationMode:"automatic" });
  Object.assign(f.frame.fileEntries[3].message,{role:"custom",customType:"intercom_message"});
  f.seed(1,2,1); f.seed(6,8,2);
  await f.runtime.flush(f.view);
  f.options.config.applicationMode = "only-force-push";
  const submit = (id,tags)=>f.runtime.submitCompression({id,tags,replacementText:id}, f.view);
  await submit("parent","Compaction:1-2"); await f.runtime.flush(f.view);
  const before = await f.runtime.inspectProjection(f.view);
  await submit("separate","#4"); await f.runtime.flush(f.view);
  const reopen = new DynamiteRuntime(f.options);
  const ranges = (await reopen.projection(f.view)).summaryRanges;
  assert.deepEqual(ranges.map(r=>r.sourceEntryIds), [["e1","e2"],["e4"],["e6","e7","e8"]]);
  assert.deepEqual(before.spans.filter(s=>s.kind==="p1").map(s=>[s.fromOrdinal,s.toOrdinal]), [[1,2],[6,8]]);
  await assert.rejects(submit("skip","Compaction:3"), /Compaction:4/);
  assert.equal((await submit("both","Compaction:3-4")).state,"queued");
});

for (const adopted of [false,true]) test("parent context change invalidates descendants on reopen, applied="+adopted, async () => {
  const f=fixture({applicationMode:"automatic"});
  f.seed(2,3,1); f.seed(5,6,2);
  Object.assign(f.frame.artifacts.records[0], {contextEntryIds:["e1"],contextContentVersions:["v-e1"],
    contextFingerprint:contentFingerprint([f.frame.fileEntries[0].message])});
  await f.runtime.flush(f.view);
  f.options.config.applicationMode="only-force-push";
  await f.runtime.submitCompression({id:"combined",tags:"Compaction:1-2,#4",replacementText:"outdated"},f.view);
  if(adopted) await f.runtime.flush(f.view);
  f.frame.contextEntries[0].contentVersion="edited";
  const runtime=new DynamiteRuntime(f.options);
  await runtime.flush(f.view);
  assert.equal((await runtime.changes(f.view))[0].state,"conflict");
  assert(!(await runtime.projection(f.view)).summaryRanges.some(r=>r.sourceEntryIds.includes("e3")));
  assert.equal((await runtime.submitCompression({id:"fresh",tags:"#2-6",replacementText:"new"},f.view)).state,"queued");
});

test("a stale manual candidate cannot reserve edited source entries forever", async()=>{
  const f=fixture({applicationMode:"only-force-push"});
  const submit=id=>f.runtime.submitCompression({id,tags:"#2",replacementText:id},f.view);
  await submit("old");
  f.frame.contextEntries[1].contentVersion="v2";
  assert.equal((await submit("new")).state,"queued");
});

test("phase consolidation crosses only confirmed successful context housekeeping", async () => {
  for (const [name, error, prose, pass, receipt] of [
    ["ctx_reduce",false,"",false,"nothing queued; rejected: #1 (missing)"],
    ["ctx_compress",false,"",false,JSON.stringify({id:"b",state:"not-found"})],
    ["ctx_reduce", false, "", true], ["ctx_compress", false, "", true],
    ["ctx_reduce", true, "", false], ["ctx_compress", false, "decision", false],
    ["ctx_expand", false, "", false], ["read", false, "", false],
  ]) {
    const f = fixture({applicationMode:"automatic"});
    Object.assign(f.frame.fileEntries[3].message, { role:"assistant", stopReason:"toolUse",
      content:[{type:"text", text:prose}, {type:"toolCall",name,id:"c4",arguments:{id:"b"}}] });
    Object.assign(f.frame.fileEntries[4].message, {
      role:"toolResult",toolName:name,toolCallId:"c4",isError:error,content:receipt ?? (name==="ctx_reduce"?"queued 1 item(s): #2":JSON.stringify({id:"b",state:"applied",blockId:1})),
    });
    f.seed(1,2,1); f.seed(6,8,2);
    await f.runtime.flush(f.view);
    f.options.config.applicationMode = "only-force-push";
    const submit = f.runtime.submitCompression({id:"merged",tags:"Compaction:1-2",replacementText:"done"},f.view);
    if (!pass) await assert.rejects(submit,/contiguous.*#4-5/);
    else {
      assert.deepEqual((await submit).preservedUserIds, ["e3"]);
      assert((await f.runtime.flush(f.view)).ok);
      assert.deepEqual((await f.runtime.projection(f.view)).summaryRanges.map(r=>r.sourceEntryIds),
        [["e1","e2"],["e4","e5","e6","e7","e8"]]);
    }
    assert.equal(f.calls,0);
  }
});

test("merging summaries identifies untouched work and refuses the same hole until settled", async () => {
  const f = fixture({ applicationMode:"automatic" });
  f.seed(1,2,1); f.seed(6,8,2);
  await f.runtime.flush(f.view);
  f.options.config.applicationMode = "only-force-push";
  const input = {id:"phase",tags:"Compaction:1-2",replacementText:"summary"};
  await assert.rejects(f.runtime.submitCompression(input,f.view), /contiguous.*#4 \(assistant\).*#1-8/);
  await f.runtime.reduce(parseTags("#4").targets,"model",f.view);
  await assert.rejects(f.runtime.submitCompression(input,f.view), /contiguous.*#4/);
  await f.runtime.flush(f.view);
  const result = await f.runtime.submitCompression(input,f.view);
  assert.deepEqual(result.preservedUserIds,["e3","e5"]);
  assert.equal(f.calls, 0);
});

test("an authorized replacement stays pending below target and earns net credit only under pressure",async()=>{
  for (const size of [1000,35000]) {
    const f=fixture({applicationMode:"only-force-push"});
    f.frame.usage={tokens:120000,contextWindow:204000};
    f.frame.fileEntries[3].message.content="data".repeat(size);
    await f.runtime.submitCompression({id:"change",tags:"#3-6",replacementText:"keep the conclusion"},f.view);
    const plan=await f.runtime.projection(f.view);
    assert.equal(plan.summaryRanges.length,0);
    assert.equal(plan.pressure,undefined);
    f.frame.usage.tokens = 140000;
    const applied = await f.runtime.projection(f.view);
    assert.deepEqual(applied.summaryRanges.map(r=>r.sourceEntryIds),[["e4"],["e6"]]);
    assert.ok(Math.abs(applied.pressure.scheduled - size) < 100);
    assert.equal(f.calls,0);
  }
});

test("ready work can cover a minimum without hiding optional headroom; only-force-push mode excludes P1",async()=>{
  const f=fixture({applicationMode:"only-force-push",threshold:{mode:"tokens",tokens:150000}});
  f.frame.usage={tokens:162000,contextWindow:204000};
  f.frame.fileEntries[3].message.content="data".repeat(48000);
  f.seed(7,10,1);
  await f.runtime.submitCompression({id:"change",tags:"#3-6",replacementText:"keep the conclusion"},f.view);
  const plan=await f.runtime.projection(f.view);
  assert.deepEqual(plan.summaryRanges.map(r=>r.sourceEntryIds),[["e4"],["e6"]]);
  assert.equal(plan.pressure.minimum,0);
  assert.ok(Math.abs(plan.pressure.scheduled-48000)<100);
  assert.ok(Math.abs(plan.pressure.recommended-14000)<100);
  // A second render sees the committed replacement and the same old prompt usage.
  const retry=await f.runtime.projection(f.view);
  assert.equal(retry.pressure?.minimum ?? 0,0);
  assert.equal(retry.residentTokens,plan.residentTokens);
  assert.equal(f.calls,0);
});

test("direct replacement is queued, idempotent, persists without invented inference, and survives reopen", async () => {
  const f = fixture();
  const input = {
    id: "change-1",
    tags: "#3-6",
    replacementText: "Keep the revised conclusion.",
  };
  const a = await f.runtime.submitCompression(input, f.view);
  assert.equal(a.state, "queued");
  assert.deepEqual(a.sourceEntryIds, ["e3", "e4", "e5", "e6"]);
  assert.equal((await f.runtime.projection(f.view)).summaryRanges.length, 0);
  assert.deepEqual(await f.runtime.submitCompression(input, f.view), a);
  assert.equal(f.frame.artifacts.records.length, 1);
  await assert.rejects(
    f.runtime.submitCompression(
      { ...input, replacementText: "different" },
      f.view,
    ),
    /identity|different/,
  );
  await f.runtime.flush(f.view);
  const reopened = new DynamiteRuntime(f.options);
  const projection = await reopened.projection(f.view);
  assert.deepEqual(projection.summaryRanges.map(r=>r.sourceEntryIds), [["e4"],["e6"]]);
  assert.deepEqual(a.preservedUserIds, ["e3","e5"]);
  for (const r of projection.summaryRanges) assert.deepEqual(r.sourceEntryIds, r.scope.targetEntryIds);
  assert.equal(projection.summaryRanges[1].text, undefined);
  assert.match(projection.summaryRanges[0].text, /revised conclusion/);
  assert.equal(f.calls, 0);
  assert.equal(
    f.frame.artifacts.records.filter((r) => r.type === "run").length,
    0,
  );
});

test("partial rewrite reports only restored sources, never user turns that were already visible", async () => {
  const f = fixture({ applicationMode: "only-force-push" });
  await f.runtime.submitCompression({id:"first",tags:"#2-6",replacementText:"first"},f.view);
  await f.runtime.flush(f.view);
  const before = await f.runtime.projection(f.view);
  const receipt = await f.runtime.submitCompression({id:"last",tags:"#6",replacementText:"last"},f.view);
  await f.runtime.flush(f.view);
  const after = await f.runtime.projection(f.view);
  const visible = new Set(before.entryPatches.map(p=>p.entryId));
  const restored = after.entryPatches.map(p=>p.entryId).filter(id=>!visible.has(id));
  assert.deepEqual(restored, ["e2","e4"]);
  assert.deepEqual(receipt.residualEntryIds, restored);
  assert.deepEqual((await new DynamiteRuntime(f.options).changes(f.view)).find(r=>r.id==="last"), {
    ...receipt, state:"applied",
  });
});

test("partial overlap across two applied blocks restores only residual raw sources and never revives retired candidates", async () => {
  const f = fixture({ applicationMode: "automatic" });
  f.seed(1, 6, 1);
  f.seed(7, 12, 2);
  await f.runtime.flush(f.view);
  f.options.config.applicationMode = "only-force-push";
  const receipt = await f.runtime.submitCompression(
    {
      id: "cross",
      tags: "#3-10",
      replacementText: "New cross-block understanding.",
    },
    f.view,
  );
  assert.deepEqual(receipt.residualEntryIds, ["e1", "e2", "e11", "e12"]);
  await f.runtime.flush(f.view);
  const p = await f.runtime.projection(f.view);
  assert.equal(p.summaryRanges.length, 1);
  assert.deepEqual(
    p.summaryRanges[0].sourceEntryIds,
    Array.from({ length: 8 }, (_, i) => "e" + (i + 3)),
  );
  assert.ok(p.entryPatches.some((e) => e.entryId === "e1"));
  f.seed(1, 6, 4);
  await f.runtime.flush(f.view);
  const reopened = new DynamiteRuntime(f.options);
  assert.equal((await reopened.projection(f.view)).summaryRanges.length, 1);
  assert.equal(
    f.frame.artifacts.records.filter((r) => r.type === "block").length,
    4,
  );
});

test("direct replacement preserves target boundaries and rejects version ABA before adoption", async () => {
  const f = fixture();
  await assert.rejects(
    f.runtime.submitCompression(
      { id: "hole", tags: "#2,#4", replacementText: "bad gap" },
      f.view,
    ),
    /contiguous/,
  );
  await f.runtime.submitCompression(
    { id: "aba", tags: "#3-6", replacementText: "stable proof" },
    f.view,
  );
  f.frame.contextEntries[3].contentVersion = "edited-back";
  await f.runtime.flush(f.view);
  assert.equal((await f.runtime.projection(f.view)).summaryRanges.length, 0);
});

test("external compiler detects a source version ABA across its asynchronous processing", async () => {
  const f = fixture();
  const target = await f.runtime.prepareCompilation(
    { id: "compiler", tags: "#3-6" },
    f.view,
  );
  f.frame.contextEntries[3].contentVersion = "v-edited-back";
  await assert.rejects(
    target.submit("An old draft must not be adopted"),
    /version changed/,
  );
  assert.equal(f.frame.artifacts.records.length, 0);
});

test("preserved user text is not credited toward ordinary savings", async () => {
  const f=fixture({applicationMode:"only-force-push"});
  f.frame.fileEntries[2].message.content="data".repeat(15000);
  await f.runtime.submitCompression({id:"correct",tags:"#3-4",replacementText:"Long ".repeat(100)},f.view);
  assert.ok((await f.runtime.status(f.view,{application:true})).application.estimatedNetTokens < 0);
});

test("ordinary preview and receipt share a version and distinguish retained background and protected work", async () => {
  const f = fixture({applicationMode:"only-force-push"});
  f.seed(1, 4, 1);
  await f.runtime.submitCompression({id:"active", tags:"#5-8", replacementText:"revise"},f.view);
  await f.runtime.reduce(parseTags("#10,24").targets,"model",f.view);
  const version = f.frame.artifacts.version;
  assert.equal("application" in await f.runtime.status(f.view), false);
  const {application:preview} = await f.runtime.status(f.view,{application:true});
  assert.equal(preview.artifactVersion,version);
  assert.deepEqual(preview.candidates,{backgroundCount:1,activeCount:1,pairCount:0,reduceCount:2});
  assert.deepEqual(preview.eligible,{blockCount:1,reduceCount:1,pairCount:0});
  assert.ok(Number.isFinite(preview.estimatedNetTokens));
  assert.equal(f.frame.artifacts.version,version);
  const r = await f.runtime.flush(f.view);
  assert.equal(r.ok,true);
  assert.equal(r.artifactVersion, f.frame.artifacts.version);
  assert.notEqual(r.artifactVersion,version);
  assert.deepEqual(r.applied,{...preview.eligible,blockIds:[2]});
  assert.deepEqual(r.remaining,{backgroundCount:1,activeCount:0,pairCount:0,reduceCount:1});
  const again = await f.runtime.flush(f.view);
  assert.equal(again.ok,false);
  assert.deepEqual(again.remaining,r.remaining);
  assert.deepEqual(again.applied,{blockCount:0,blockIds:[],reduceCount:0,pairCount:0});
  assert.equal(again.artifactVersion,r.artifactVersion);
});

test("a stage proof binds surviving user ids and cannot authorize a legacy whole-span replacement", async () => {
  const f = fixture();
  await f.runtime.submitCompression({id:"split",tags:"#2-6",replacementText:"split"}, f.view);
  const [stored] = f.frame.artifacts.records;
  const legacyProof = contentFingerprint(f.frame.contextEntries.slice(1,6).flatMap(e=>e.messages));
  assert.notEqual(stored.sourceFingerprint, legacyProof);
  assert.equal(decodeRecords([stored])[0].sourceFingerprint, legacyProof);
  for (const ids of [undefined, [], ["e3"], ["e5","e3"]]) {
    const changed = structuredClone(stored);
    changed.change.preservedUserIds = ids;
    assert.throws(() => decodeRecords([changed]), /invalid|storage/);
  }
  await f.runtime.flush(f.view);
  const reopen = new DynamiteRuntime(f.options);
  assert.deepEqual((await reopen.projection(f.view)).summaryRanges.map(r=>r.sourceEntryIds),[["e2"],["e4"],["e6"]]);

  const legacy = fixture();
  await legacy.runtime.submitCompression({id:"plain",tags:"#2",replacementText:"one"}, legacy.view);
  assert.equal(legacy.frame.artifacts.records[0].sourceFingerprint, contentFingerprint(legacy.frame.contextEntries[1].messages));
});

test("replacing a stale summary keeps corrected user text currently on the desk", async () => {
  const f = fixture();
  f.seed(1,4,1);
  await f.runtime.flush(f.view);
  f.frame.fileEntries[2].message.content = "a NEW user correction";
  f.frame.contextEntries[2].contentVersion += "-edited";
  const change = await f.runtime.submitCompression({id:"updated",tags:"#2-4",replacementText:"revised"},f.view);
  assert.deepEqual(change.preservedUserIds, ["e3"]);
  await f.runtime.flush(f.view);
  const plan = await f.runtime.projection(f.view);
  assert.deepEqual(plan.summaryRanges.map(r=>r.sourceEntryIds), [["e2"],["e4"]]);
  assert.match(JSON.stringify(plan.entryPatches), /NEW user correction/);
});

test("a stage checks all evidence and every exact subrange before writing a cursor", async () => {
  const f = fixture();
  await assert.rejects(f.runtime.submitCompression({id:"empty",tags:"#3",replacementText:"gone"},f.view),/user/i);
  await f.runtime.submitCompression({id:"phase",tags:"#2-4",replacementText:"combined"},f.view);
  const original = f.options.ports.createJob;
  f.options.ports.createJob = scope => {
    if (scope.targetEntryIds.join() === "e4") throw Error("segment grant refused");
    return original();
  };
  await assert.rejects(f.runtime.flush(f.view),/segment grant refused/);
  assert.equal(f.frame.artifacts.records.length,1);
  f.frame.contextEntries[2].contentVersion = "changed-correction";
  assert.equal((await f.runtime.flush(f.view)).ok,false);
  assert.equal((await f.runtime.changes(f.view))[0].state,"conflict");
});

test("Force cannot relabel a storage failure, revocation, or changed post-write version as capacity", async () => {
  for (const mode of ["storage","revoked","version"]) {
    const f = fixture({applicationMode:"only-force-push",forceThresholdPercentage:90});
    f.seed(1,4,1);
    f.frame.requestTokens = 50000;
    const append = f.options.ports.append;
    let writes = 0;
    f.options.ports.append = input => {
      ++writes;
      if (mode === "storage") return {status:"unknown",error:"unconfirmed"};
      const receipt = append(input);
      if (mode === "version") f.frame.artifacts.version += "-foreign";
      return receipt;
    };
    if (mode === "revoked") f.options.ports.createJob = () => { throw Error("revoked"); };
    await assert.rejects(f.runtime.preflight(f.view), mode === "revoked" ? /revoked/ : mode === "version" ? /version mismatch/ : /unconfirmed/);
    assert.equal(writes, mode === "revoked" ? 0 : 1);
  }
});

test("unknown occupancy preserves the rest of status and valid zero usage", async () => {
  const f = fixture();
  for (const invalid of [
    {contextWindow:0}, {contextWindow:-2}, {contextWindow:Infinity}, {contextWindow:0.5},
    {percent:NaN}, {percent:Infinity}, {percent:-1}, {tokens:Infinity}, {tokens:-1},
  ]) {
    f.frame.usage = {tokens:140, contextWindow:10000, percent:1.4, ...invalid};
    const status = await f.runtime.status(f.view,{application:true});
    assert.ok(!("occupancy" in status));
    assert.equal(status.blocks.count,0);
    assert.equal(status.application.artifactVersion, "0");
    assert.deepEqual(JSON.parse(JSON.stringify(status)),status);
  }
  for (const percent of [0,101]) {
    const usage = {tokens:percent*100, contextWindow:10000, percent};
    f.frame.usage = usage;
    assert.deepEqual((await f.runtime.status(f.view)).occupancy,usage);
  }
});

test("A missing window disables the percentage comparison, not the request", async () => {
  const f=fixture({forceThresholdPercentage:90});delete f.frame.usage.contextWindow;
  const result = await f.runtime.preflight(f.view);
  assert.equal(result.status,"ready");
  assert.equal(result.basis,f.frame.basis);
  assert.equal(result.maxHintChars, undefined);
});

test("Force applies one background round in only-force-push mode and never decides hard admission", async () => {
  const f = fixture({ applicationMode: "only-force-push", forceThresholdPercentage: 90 });
  f.seed(1, 16, 1);
  f.frame.requestTokens = 9500;
  const p = await f.runtime.projection(f.view);
  assert.equal(p.summaryRanges.length, 1);
  assert.equal(f.frame.artifacts.records.at(-1).lastTrigger.cause, "force");
  const noMaterials = fixture({applicationMode:"only-force-push", forceThresholdPercentage:90});
  noMaterials.frame.requestTokens = 9500;
  assert.equal((await noMaterials.runtime.projection(noMaterials.view)).status,"ready");
});

test("P1 is editable by its reader, never a delegated compression source", async () => {
  const f = fixture({applicationMode:"only-force-push"});
  f.seed(1, 6, 1);
  let jobs = 0;
  f.options.ports.createJob = () => { jobs++; throw Error("unnecessary generation"); };
  await assert.rejects(f.runtime.delegateCompression({
    id:"nested", tags:"Compaction:1", instructions:"summarize again",
  }, f.view, { model:{provider:"local",id:"summary"} }), /replacementText/);
  assert.equal(jobs, 0);
});

test("delegated compression works with background generation disabled and records real usage", async () => {
  const f = fixture({ applicationMode: "only-force-push" });
  let calls = 0;
  let saved;
  const originalJob = f.options.ports.createJob;
  f.options.ports.createJob = scope => {
    if (!scope.models.length) return originalJob();
    saved = compressionWork(scope, f.options.config, false);
    return {
      signal: new AbortController().signal,
      check() {},
      async infer(request) {
        calls++;
        assert.match(request.instructions, /preserve identifiers/);
        return {
          text: "Keep exact identifiers and the corrected implementation facts. This is the fixed delegated summary for the selected source range.",
          model: request.model,
          attemptId: "attempt-1",
          usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0 },
        };
      },
    };
  };
  const request = {
    id: "delegate",
    tags: "#3-6",
    instructions: "preserve identifiers",
  };
  const receipt = await f.runtime.delegateCompression(request, f.view, {
    model: { provider: "local", id: "summary" },
    attemptsPerModel: 1,
  });
  assert.equal(receipt.state, "queued");
  assert.equal(calls, 1);
  assert.equal(saved.schema, "dynamite.compression-work.v2");
  const restored = readCompressionWork(saved);
  assert.deepEqual(restored.scope.change.preservedUserIds, ["e3","e5"]);
  assert.throws(() => readCompressionWork({...saved, schema:"dynamite.compression-work.v1"}), /Invalid/);
  const damaged = structuredClone(saved);
  damaged.scope.change.preservedUserIds.pop();
  assert.throws(() => readCompressionWork(damaged), /Invalid/);
  const block = f.frame.artifacts.records.find(r=>r.type==="block");
  assert.notEqual(block.sourceFingerprint, restored.scope.targetFingerprint);
  assert.equal(decodeRecords([block])[0].sourceFingerprint, restored.scope.targetFingerprint);
  await f.runtime.flush(f.view);
  assert.deepEqual((await f.runtime.projection(f.view)).summaryRanges.map(r=>r.sourceEntryIds), [["e4"],["e6"]]);
  assert.equal(
    f.frame.artifacts.records.find((r) => r.type === "run").usage.input,
    50,
  );
  await f.runtime.delegateCompression(request, f.view, {
    model: { provider: "local", id: "summary" },
    attemptsPerModel: 1,
  });
  assert.equal(calls, 1);
});

test("only-force-push application mode applies active work while leaving background candidates queued", async () => {
  const f = fixture({ applicationMode: "only-force-push" });
  f.seed(1, 4, 1);
  await f.runtime.submitCompression(
    { id: "active", tags: "#5-8", replacementText: "active summary" },
    f.view,
  );
  await f.runtime.reduce(
    parseTags("#9").targets,
    "model",
    f.view,
    "obsolete result",
  );
  await f.runtime.flush(f.view);
  const p = await f.runtime.projection(f.view);
  assert.deepEqual(p.summaryRanges.map(r=>r.sourceEntryIds), [["e6"],["e8"]]);
  assert.ok(
    p.entryPatches.some(
      (e) => e.entryId === "e9" && JSON.stringify(e).includes("omitted"),
    ),
  );
  assert.equal(
    f.frame.artifacts.records.find(
      (r) => r.type === "reduce" && r.op === "queue",
    ).reason,
    "obsolete result",
  );
});
