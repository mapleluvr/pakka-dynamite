import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as api from "../index.ts";

test("a host can budget a source preview while retaining every document association in the index", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const index = api.createContextIndex(db);
    const sources = Array.from({length:300}, (_,i) => "id" + i);
    const doc = { id:"b", version:"a", kind:"p1", text:"large-phase", resident:false, sourceEntryIds:sources };
    const documents = [doc, ...sources.map(id => ({ ...doc, id:"entry:"+id, text:"raw", kind:"raw", sourceEntryIds:[id] }))];
    const data = { scope:"s", revision:"s", documents, complete:true };
    index.update(data);
    const query = {query:"large-phase",mode:"exact"};
    const result = api.createContextReader(index, {...data,sourceRefLimit:2}, []).search({...query,tokenLimit:512});
    const hit = result.hits[0];
    assert.equal(hit.sourceCount, 300);
    assert.deepEqual(hit.sourceEntryIds, ["id0","id299"]);
    assert.deepEqual(hit.sourceRefs.map(r => r.entryId), hit.sourceEntryIds);
    assert.equal(result.sourceGroups.length,2);
    assert(result.tokenCount <= 512);
    assert.equal(api.createContextReader(index,data,[]).search(query).hits[0].sourceRefs.length, 300);
  } finally { db.close(); }
});

test("an addressed read needs only its authorized document, without a search database", () => {
  const lookups = [];
  const source = {
    scope:"s",
    entries:[{entryId:"a",ordinal:1,messages:[]}, {entryId:"b",ordinal:9,messages:[]}],
    document(id) {
      lookups.push(id);
      if (id === "entry:b") return { version:"v9", text:"raw evidence" };
    },
  };
  const page = api.expandContext({tag:9,limit:3}, source);
  assert.deepEqual(lookups, ["entry:b"]);
  assert.equal(page.text, "raw");
  assert.equal(api.expandContext({id:page.id,version:page.version,offset:page.nextOffset},source).text," evidence");
  assert.throws(() => api.expandContext({tag:1},source), /available/);
  assert.throws(() => api.expandContext({tag:5},source), /tag/);
  source.entries[0].messages.push({ role:"assistant", stopReason:"toolUse",
    content:[{type:"toolCall",id:"c",name:"read",arguments:{path:"source.ts"}}] });
  source.entries[1].messages.push({ role:"toolResult", toolCallId:"c", toolName:"read", isError:false, content:"ok" });
  const field = api.expandContext({tag:9,key:"/call/path",limit:6},source);
  assert.equal(field.text,"source");
  const next = {id:field.id,version:field.version,offset:field.nextOffset};
  assert.equal(api.expandContext(next,source).text,".ts");
  source.entries[0].messages[0].content[0].arguments.path = "changed.ts";
  assert.throws(() => api.expandContext(next,source), /Field version/);
});

test("current tag and fixed-version reads page directly before the search index reaches the source", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const index = api.createContextIndex(db);
    const doc = { id:"entry:last", version:"v", kind:"raw", sourceEntryIds:["last"], text:"first🌊last", resident:false };
    const data = { scope:"session", revision:"s", documents:[doc], complete:true };
    const reader = api.createContextReader(index, data, [{entryId:"last", ordinal:3056, messages:[]}]);
    const page = reader.expand({tag:3056,limit:6});
    assert.equal(page.text, "first");
    const target = { id:page.id, version:page.version };
    assert.equal(reader.expand({...target,offset:page.nextOffset}).text, "🌊last");
    assert.throws(() => reader.expand({...target,offset:6}), /Unicode/);
    assert.throws(() => reader.expand({...target,version:"other"}), /version/);
    assert.throws(() => reader.expand({tag:3056,tokenLimit:1}), /budget/);
  } finally { db.close(); }
});

test("disk index resumes partial coverage across connection close and finds an exact middle marker in a large source", () => {
  const dir=mkdtempSync(join(tmpdir(),"dynamite-index-reopen-"));
  let db;
  try {
    const path=join(dir,"index.sqlite");db=new DatabaseSync(path);
    const document={id:"entry:large",version:"v1",kind:"raw",sourceEntryIds:["large"],resident:false,text:"prefix "+"x".repeat(600001)+"中段ExactMarker😀"+"y".repeat(600000)};
    const snapshot={scope:"isolated",revision:"v1",documents:[document],complete:true};
    let index=api.createContextIndex(db),progress=index.synchronize(snapshot,{chunkBudget:1});
    assert.equal(progress.complete,false);db.close();db=new DatabaseSync(path);index=api.createContextIndex(db);
    assert.equal(index.search({scope:"isolated",query:"中段ExactMarker😀",mode:"exact"}).complete,false);
    while(!progress.complete)progress=index.synchronize(snapshot,{chunkBudget:16});
    let cursor,found=[];
    do { const page=index.search({scope:"isolated",query:"中段ExactMarker😀",mode:"exact",cursor});found.push(...page.hits);cursor=page.cursor; } while(cursor);
    assert.equal(found.length,1);
    assert.match(index.expand({scope:"isolated",id:found[0].id,version:found[0].version,offset:found[0].offset,limit:400}).text,/中段ExactMarker😀/);
  } finally { db?.close();rmSync(dir,{recursive:true,force:true}); }
});

test("indexed retrieval finds Chinese, identifiers and middle-of-output text, expands exact versions, reopens and removes edited content", () => {
  assert.equal(typeof api.createContextIndex, "function");
  const db = new DatabaseSync(":memory:");
  let index = api.createContextIndex(db);
  const docs = [
    {
      id: "entry:a",
      version: "v1",
      kind: "raw",
      sourceEntryIds: ["a"],
      text:
        "开头\n" +
        "日志 ".repeat(4000) +
        "撤销权限必须关闭旧客户端 SessionWriterClaim" +
        "\n末尾",
      resident: false,
    },
    {
      id: "block:1",
      version: "b1",
      kind: "p1",
      sourceEntryIds: ["a"],
      text: "写入权限恢复线索",
      resident: true,
    },
  ];
  index.update({
    scope: "one",
    revision: "r1",
    documents: docs,
    complete: true,
  });
  let result = index.search({ scope: "one", query: "撤销权限", limit: 5 });
  assert.equal(result.hits[0].id, "entry:a");
  assert.match(result.hits[0].excerpt, /撤销权限/);
  assert.equal(result.complete, true);
  result = index.search({ scope: "one", query: "WriterClaim" });
  assert.equal(result.hits[0].id, "entry:a");
  result = index.search({ scope: "one", query: "关闭旧", mode: "exact" });
  assert.equal(result.hits.length, 1);
  const hit = result.hits[0];
  const expanded = index.expand({
    scope: "one",
    id: hit.id,
    version: hit.version,
    offset: hit.offset,
    limit: 100,
  });
  assert.match(expanded.text, /关闭旧/);
  index = api.createContextIndex(db);
  assert.equal(index.search({ scope: "one", query: "权限" }).hits.length, 2);
  index.update({
    scope: "one",
    revision: "r2",
    documents: [{ ...docs[0], version: "v2", text: "new answer" }],
    complete: true,
  });
  assert.equal(
    index.search({ scope: "one", query: "撤销权限" }).hits.length,
    0,
  );
  assert.throws(
    () => index.expand({ scope: "one", id: "entry:a", version: "v1" }),
    /version/,
  );
  db.close();
});

test("bounded backfill resumes after reopen, withdraws stale sources, and scans exact Unicode across chunk edges", () => {
  const db = new DatabaseSync(":memory:");
  let index = api.createContextIndex(db);
  const body = "😀".repeat(2500) + "MiXeDNeedle跨边界" + "x".repeat(18000);
  const input = {
    scope: "large",
    revision: "r1",
    complete: true,
    documents: [
      {
        id: "a",
        version: "v1",
        kind: "raw",
        sourceEntryIds: ["a"],
        text: body,
        resident: false,
      },
    ],
  };
  let progress = index.synchronize(input, { chunkBudget: 1 });
  assert.equal(progress.complete, false);
  assert.equal(
    index.search({ scope: "large", query: "MiXeDNeedle", mode: "exact" })
      .complete,
    false,
  );
  index = api.createContextIndex(db);
  while (!progress.complete)
    progress = index.synchronize(input, { chunkBudget: 1 });
  const found = index.search({
    scope: "large",
    query: "MiXeDNeedle跨边界",
    mode: "exact",
  });
  assert.equal(found.hits.length, 1);
  assert.equal(found.complete, true);
  const hit = found.hits[0];
  assert.match(
    index.expand({
      scope: "large",
      id: hit.id,
      version: hit.version,
      offset: hit.offset,
      limit: 400,
    }).text,
    /MiXeDNeedle跨边界/,
  );
  index.synchronize(
    {
      ...input,
      revision: "r2",
      documents: [
        { ...input.documents[0], version: "v2", text: "revised ".repeat(2000) },
      ],
    },
    { chunkBudget: 1 },
  );
  assert.throws(
    () => index.expand({ scope: "large", id: "a", version: "v1" }),
    /version/,
  );
  assert.equal(
    index.search({ scope: "large", query: "MiXeDNeedle", mode: "exact" }).hits
      .length,
    0,
  );
  db.close();
});

test("search isolates scope, exposes incomplete coverage, budgets output and validates continuation", () => {
  assert.equal(typeof api.createContextIndex, "function");
  const db = new DatabaseSync(":memory:");
  const index = api.createContextIndex(db);
  const docs = Array.from({ length: 12 }, (_, i) => ({
    id: "e" + i,
    version: "v",
    kind: "raw",
    sourceEntryIds: ["e" + i],
    text: "needle " + "x".repeat(3000),
    resident: i === 0,
  }));
  index.update({
    scope: "a",
    revision: "one",
    documents: docs,
    complete: false,
  });
  index.update({
    scope: "b",
    revision: "one",
    documents: [{ ...docs[0], text: "private other scope" }],
    complete: true,
  });
  const p = index.search({
    scope: "a",
    query: "needle",
    limit: 2,
    maxChars: 200,
  });
  assert.equal(p.complete, false);
  assert.equal(p.hits.length, 2);
  assert.ok(p.hits.reduce((n, h) => n + h.excerpt.length, 0) <= 200);
  assert.ok(p.cursor);
  const next = index.search({
    scope: "a",
    query: "needle",
    limit: 2,
    maxChars: 200,
    cursor: p.cursor,
  });
  assert.ok(next.hits.every((h) => !p.hits.some((a) => a.id === h.id)));
  assert.throws(
    () => index.search({ scope: "b", query: "needle", cursor: p.cursor }),
    /cursor/,
  );
  assert.equal(index.search({ scope: "a", query: "private" }).hits.length, 0);
  index.update({
    scope: "a",
    revision: "two",
    documents: docs,
    complete: true,
  });
  assert.throws(
    () => index.search({ scope: "a", query: "needle", cursor: p.cursor }),
    /cursor/,
  );
  db.close();
});
