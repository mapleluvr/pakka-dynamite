import {test} from "node:test";
import assert from "node:assert/strict";
import * as core from "../src/core/index.ts";

test("the same work history excludes user-like artifacts, retains nested outcomes, and pages real callers",()=>{
  const steps=[
    {role:"user",content:"real"},
    {role:"assistant",content:[{type:"toolCall",id:"a",name:"read"},{type:"toolCall",id:"b",name:"write"}]},
    {role:"toolResult",toolName:"write",toolCallId:"b",isError:false,content:"sent"},
    {role:"toolResult",toolName:"read",toolCallId:"a",isError:true,content:"lost"},
    {role:"user",content:"archive"}
  ];
  const source={leafId:"5",read:id=>({tag:+id,parentId:+id>1?String(+id-1):null,
    message:steps[+id-1],operator:id==="1"})};
  const rows=core.historyRows(source,"resume",Infinity,10);
  assert.deepEqual(rows.users.map(m=>m.tag),[1]);
  assert.deepEqual(rows.results.map(r=>[r.callTag,r.status]),[[2,"failed"],[2,"returned"]]);
  assert.equal(core.historyRows(source,"failures",4,10).results.length,0);
  assert.deepEqual(core.newerPointers(source,new Set(["1"])).get("1"),{receipt:3,failure:4});
});

test("draft placement waits for the last parallel receipt, anchors stale work before correction",()=>{
  const entry=(id,role,extra={})=>({entryId:id,messages:[{role,...extra}]});
  const rows=[entry("a","assistant"),entry("b","user"),entry("c","assistant",{content:[
    {type:"toolCall",id:"1"},{type:"toolCall",id:"2"}]}),entry("d","toolResult",{toolCallId:"2"})];
  const cutoff=()=>core.notePlacement(rows,rows);
  assert.equal(cutoff(),undefined);
  rows.push(entry("e","toolResult",{toolCallId:"1"}));
  assert.deepEqual(cutoff(),{after:"e",previous:"a",user:"b"});
});
