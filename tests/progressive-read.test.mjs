import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createContextIndex } from "../index.ts";

function setup(t, text, n = 1, budget) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const index = createContextIndex(db);
  const documents = Array.from({ length: n }, (_, i) => ({
    id: "a" + i,
    kind: "raw",
    version: "v",
    text,
    sourceEntryIds: ["s" + i],
    resident: true,
  }));
  index.synchronize({ scope: "s", revision: "rev", documents, complete: true }, { chunkBudget: budget });
  return index;
}
const source = { scope: "s", id: "a0", version: "v" };
const countText = (text) => [...text].length;
function bounded(out, limit) {
  assert.equal(out.estimated, false);
  assert.equal(out.tokenCount, countText(JSON.stringify(out)));
  assert.ok(out.tokenCount <= limit);
}
test("exact and lexical hints cover a late Unicode anchor even with just 40 units of preview", (t) => {
  const text = "İ".repeat(800) + "🎼" + "中".repeat(4000) + "WriterClaim-权限" + "尾".repeat(4096);
  const i = setup(t, text);
  for (const mode of ["exact", "lexical"]) {
    const page = i.search(
      { scope: "s", mode, query: "WriterClaim", limit: 1, maxChars: 40, tokenLimit: 1024 },
      { countText },
    );
    const hit = page.hits[0];
    assert.match(hit.excerpt, /WriterClaim/);
    assert.equal(hit.matchOffset, text.indexOf("WriterClaim"));
    assert.equal(hit.matchEnd, hit.matchOffset + 11);
    assert.equal(hit.excerpt, text.slice(hit.offset, hit.end));
    bounded(page, 1024);
    const { offset, tokenLimit, estimatedEnd } = hit.readHint;
    const first = i.expand({ ...source, offset, tokenLimit }, { countText });
    bounded(first, tokenLimit);
    assert.match(first.text, /WriterClaim/);
    assert.equal(first.end, estimatedEnd);
  }
});
test("charge escaped JSON, respect both limits and reconstruct across surrogate and chunk boundaries", (t) => {
  const text = "x".repeat(2047) + "😀" + "中".repeat(2046) + "🎼" + '中文\n\t"\\😀'.repeat(200);
  const i = setup(t, text);
  let offset = 0,
    joined = "";
  do {
    const page = i.expand({ ...source, offset, tokenLimit: 333, limit: 109 }, { countText });
    bounded(page, 333);
    assert.equal(page.text, text.slice(offset, page.end));
    assert.ok(page.text.length <= 109 && page.text.length > 0 && page.text.isWellFormed());
    assert.ok(page.complete);
    joined += page.text;
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(joined, text);
  assert.throws(() => i.expand({ ...source, offset: 2048 }), /surrogate|code point/i);
  assert.throws(() => i.expand({ ...source, tokenLimit: 12 }), /budget/i);
  assert.equal(i.expand({ ...source, tokenLimit: 256 }).estimated, true);
});
test("budgeted search includes continuation and enrichment, never skips a hit to meet a limit", (t) => {
  const i = setup(t, "first hit " + "🔥".repeat(400), 6);
  const enrich = () => ({ sourceRefs: [{ id: "r".repeat(100), entryId: "s", version: "v" }] });
  const args = { scope: "s", query: "hit", mode: "exact", limit: 5, tokenLimit: 950 };
  const out = [];
  let cursor;
  do {
    const p = i.search({ ...args, cursor }, { countText, enrich });
    bounded(p, 950);
    assert.ok(p.hits.length > 0);
    assert.equal(p.hits[0].sourceRefs.length, 1);
    out.push(...p.hits.map((h) => h.id));
    cursor = p.cursor;
  } while (cursor);
  assert.equal(new Set(out).size, 6);
  assert.equal(out.length, 6);
  assert.throws(() => i.search({ ...args, tokenLimit: 100 }, { countText }), /budget/i);
});
test("partial coverage is distinct from EOF; a long exact match marks the preview truncated", (t) => {
  const i = setup(t, "abcdef".repeat(3000), 1, 1);
  const p = i.search({ scope: "s", query: "abcdef".repeat(50), mode: "exact", limit: 1, maxChars: 40 });
  assert.equal(p.hits[0].truncated, true);
  assert.deepEqual(p.indexing, {remainingDocuments:1, action:"repeat-query-without-cursor"});
  const next = i.expand({ ...source, offset: 11000, tokenLimit: 256 });
  assert.equal(next.complete, false);
  assert.equal(next.nextOffset, 11000);
  assert.equal(next.text, "");
});

test("a 40 unit budget prioritizes a whole anchor; the recommended first read covers even an escaped long match", (t) => {
  const query = "\\".repeat(960) + "中😀";
  const i = setup(t, "x".repeat(4000) + " FirstAnchor " + query + "😀");
  const p = i.search({ scope: "s", query: "FirstAnchor", mode: "exact", maxChars: 40 });
  assert.equal(p.hits[0].excerpt.includes("FirstAnchor"), true);
  const hit = i.search({ scope: "s", query, mode: "exact", maxChars: 40 }, { countText }).hits[0];
  assert.equal(hit.truncated, true);
  const first = i.expand(
    { ...source, offset: hit.readHint.offset, tokenLimit: hit.readHint.tokenLimit },
    { countText },
  );
  bounded(first, hit.readHint.tokenLimit);
  assert.equal(first.end, hit.readHint.estimatedEnd);
  assert.ok(first.text.includes(query));
});
test("page boundaries respect supplementary characters when trimming the left context", (t) => {
  const i = setup(t, "y".repeat(6) + "🎼" + "needle");
  assert.equal(
    i.search({ scope: "s", query: "needle", mode: "exact", limit: 1, maxChars: 7 }).hits[0].excerpt,
    "needle",
  );
  assert.throws(() => i.search({ scope: "s", query: "🎼", mode: "exact", maxChars: 1 }), /budget/);
});

test("binary delimiters in tool text cannot hide the rest of a fully covered source", (t) => {
  const text = "x".repeat(70) + "\0last\0mark";
  const i = setup(t, text);
  assert.equal(i.expand(source).text, text);
  for (const mode of ["lexical", "exact"]) {
    const p = i.search({ scope: "s", query: "mark", mode });
    assert.equal(p.hits[0].matchOffset, text.indexOf("mark"));
  }
});
test("immutable search ranking can continue on append, but not after withdrawal or changed eligibility", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const i = createContextIndex(db);
  const doc = (id) => ({
    id,
    version: "1",
    kind: "raw",
    text: "match",
    sourceEntryIds: [id],
    resident: false,
  });
  const data = { scope: "s", revision: "one", documents: [doc("a"), doc("b")], complete: true };
  i.update(data);
  const page = i.search({ scope: "s", query: "match", limit: 1, includeResident: false });
  const next = { ...data, revision: "two", documents: [...data.documents, doc("c")] };
  const options = { continuation: true, filterResident: true };
  i.synchronize(next, options);
  const second = i.search({ scope: "s", query: "match", cursor: page.cursor, includeResident: false });
  assert.equal(second.revision, "one");
  assert.equal(second.hits.length, 1);
  for (const docs of [
    [doc("a")],
    [doc("a"), { ...doc("b"), version: "2" }],
    [doc("a"), { ...doc("b"), resident: true }],
  ]) {
    assert.throws(() => i.synchronize({ ...next, documents: docs }, options), /cursor/);
  }
  i.synchronize(next);
  assert.equal(i.search({ scope: "s", query: "match" }).hits.length, 3);
});
