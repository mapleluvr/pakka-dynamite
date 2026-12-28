import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, install, next, seed, wireText } from "./helpers/durable-fixture.mjs";

for (const mode of ["pair", "reduce", "native"]) {
  test("host orders an early " + mode + " interaction before a later phase", async () => {
    const key = mode === "reduce" ? "A".repeat(2048) : "A";
    let effects = 0;
    const f = await fixture("mixed-" + mode, (_, n) => n === 1
      ? { tools: [{ id: "call-1", name: "stamp", arguments: { key } }] }
      : { text: "REPLY-" + n });
    try {
      const host = await f.start({ tools: [{
        name: "stamp", description: "One local effect",
        parameters: { type: "object", properties: {key: {type: "string"}}, required: ["key"] },
        async execute(args) { assert.equal(args.key, key); ++effects; return "LOCAL-ONLY:" + "x".repeat(5200); }
      }] });
      const user = await seed(host);
      const { service } = install(f, { applicationMode: "only-force-push", autoCompress: false });
      await assert.rejects(service.submitCompression({id:"partial",tags:"#2",replacementText:"bad"}),/incomplete-tool-pair/);
      if (mode === "pair")
        await service.editPairs({ id:"edit", edits:[{resultTag:3, mode:"patch", changes:[{key:"/result", value:"shortened"}]}] });
      else
        assert.equal((await service.reduce(mode === "native" ? "#3" : "#2-3")).accepted.length, mode === "native" ? 1 : 2);
      await service.submitCompression({id:"phase", tags:"#6", replacementText:"NEW-SUMMARY"});
      const preview = (await service.status({application:true})).application;
      const flushed = await service.flush();
      assert.equal(preview.eligible.reduceCount,flushed.applied.reduceCount);
      assert.equal(preview.eligible.pairCount,flushed.applied.pairCount);
      assert.equal(preview.eligible.blockCount,flushed.applied.blockCount);
      const before = f.requests.length;
      await next(host, user, "after");
      const wire = wireText(f.requests.at(-1));
      assert.equal(effects, 1);
      assert.equal(f.requests.length, before + 1);
      assert.doesNotMatch(wire, /LOCAL-ONLY|REPLY-3/);
      assert.equal(wire.match(/NEW-SUMMARY/g)?.length, 1);
      if (mode==="pair") {
        const shortened=f.requests.at(-1).messages.filter(m=>JSON.stringify(m).includes("shortened"));
        assert.deepEqual(shortened.map(m=>m.role),["tool"]);
      }
      const carrier = mode === "pair" ? "shortened" : mode === "reduce" ? "completed tools" : "omitted";
      assert.ok(wire.includes(carrier) && wire.indexOf(carrier) < wire.indexOf("NEW-SUMMARY"));
      if (mode === "native") {
        const native = f.requests.at(-1).messages.find(m => m.tool_calls)?.tool_calls[0];
        assert.equal(native.id, "call-1");
        assert.deepEqual(JSON.parse(native.function.arguments), {key});
      }
      assert.equal(flushed.ok, true);
      assert.equal(flushed.applied.blockCount, 1);
      assert.equal(flushed.applied.pairCount, mode === "pair" ? 1 : 0);
      assert.equal(flushed.applied.reduceCount, mode === "pair" ? 0 : mode === "native" ? 1 : 2);
    } finally { await f.close(); }
  });
}

test("a phase crossing a user correction preserves it on the wire and after reopening", async () => {
  const f = await fixture("correction", (_, n) => ({text:"REPLY-"+n}));
  const check = () => {
    const wire = wireText(f.requests.at(-1));
    assert.equal(wire.match(/SOURCE-2/g)?.length, 1);
    assert.equal(wire.match(/NEW-SUMMARY/g)?.length, 1);
    assert.doesNotMatch(wire, /REPLY-[12]/);
    assert.ok(wire.indexOf("NEW-SUMMARY") < wire.indexOf("SOURCE-2"));
    assert.ok(wire.indexOf("SOURCE-2") < wire.indexOf("SOURCE-3"));
  };
  try {
    const host = await f.start();
    const user = await seed(host);
    const config = { applicationMode:"only-force-push", autoCompress:false };
    const { service } = install(f, config);
    await service.submitCompression({id:"phase",tags:"#2-4",replacementText:"NEW-SUMMARY"});
    await service.flush();
    await next(host, user, "continued");
    check();
    const file = host.view().sessionFile;
    service.dispose();
    await host.dispose();
    const reopened = await f.start({reopenSessionFile:file});
    const fresh = install(f, config).service;
    const client = reopened.connect("user",["input.submit"]);
    await next(reopened, client, "again");
    check();
    const raw = fresh.search({query:"SOURCE-2",mode:"exact"}).hits.find(h=>h.kind==="raw");
    assert.equal(raw.resident,true);
    assert.equal((await fresh.changes())[0].preservedUserIds.length,1);
    await fresh.reduce("Compaction:1");
    await fresh.flush();
    await next(reopened, client, "release summary");
    const wire = wireText(f.requests.at(-1));
    assert.match(wire,/SOURCE-2/);
    assert.doesNotMatch(wire,/NEW-SUMMARY|REPLY-[12]/);
  } finally { await f.close(); }
});
