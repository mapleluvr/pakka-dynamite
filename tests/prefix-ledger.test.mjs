import {test} from "node:test";
import assert from "node:assert/strict";
import {stableHints} from "../src/step-feedback.ts";
import {decodeRecords,foldRecords} from "../src/store.ts";
test("persisted prefix decisions are versioned, branch anchored and reject malformed input", () => {
 const receipt = {type:"prefix", id:"a", timestamp:"2026-12-14", atHostEntryId:"leaf",
   additions:[{entryId:"1",version:"a".repeat(64),hint:""}], remove:[]};
 const records=decodeRecords([receipt]);
 const planned={...receipt,addresses:[["reply","target"]]};
 assert.deepEqual([...foldRecords(decodeRecords([planned]),new Set(["leaf"])).addresses],[["reply","target"]]);
 assert.equal(foldRecords(decodeRecords([planned]),new Set(["sibling"])).addresses.size,0);
 for (const addresses of [null,["not a pair"],[["a"]],[["b","b"]],[["a","c"],["a","d"]]]) {
  assert.throws(()=>decodeRecords([{...receipt,addresses}]),/invalid record/);
 }
 assert.equal(foldRecords(records,new Set(["leaf"])).prefix.get("1").hint,"");
 assert.equal(foldRecords(records,new Set(["sibling"])).prefix.size,0);
 const clear={...receipt,id:"b",remove:["1"],additions:[]};
 assert.equal(foldRecords(decodeRecords([receipt,clear]),null).prefix.size,0);
 for(const additions of [null,[{}],[{...receipt.additions[0],version:""}],[{...receipt.additions[0],hint:1}]]){
  assert.throws(()=>decodeRecords([{...receipt,additions}]),/invalid record/);
 }
});
test("first delivery binds an empty decision too; no cross-source or hidden replay",()=>{
 const rows=["a","b","c"].map((entryId,i)=>({entryId,ordinal:i+1,messages:[{role:"toolResult",content:"raw"}]}));
 const first=stableHints(rows,new Map([["a","old"]]),new Set(),new Map());
 const ledger=new Map(first.added.map(row=>[row.entryId,row]));
 const next=stableHints(rows,new Map([["b","new"]]),new Set(["c"]),ledger);
 assert.deepEqual([...next.hints],[["a","old"]]);
 assert.equal(next.added.length,0);
 rows[0].messages[0].content="updated";
 assert(!stableHints(rows,new Map(),new Set(),ledger).hints.has("a"));
 assert(!stableHints(rows,new Map(),new Set(["a"]),ledger).hints.has("a"));
});
