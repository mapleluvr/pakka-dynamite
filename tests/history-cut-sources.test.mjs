import test from "node:test";
import assert from "node:assert/strict";
import {admit} from "../src/admission.ts";
import {restoreCuts,historyView,readOriginal} from "../src/history-cut.ts";

function fixture() {
  const visible=["user","assistant","user","assistant","assistant"].map((role,i)=>({
    entryId:String(i+1), ordinal:i+1, contentVersion:"v", startsStep:true,
    boundary:false, messages:[{role,content:"row "+(i+1)}],
  }));
  const frame={session:{sessionId:"s"},sourceScope:"s:one",artifacts:{key:"a",version:"1"},
    lifecycle:{navigation:1},leafId:"5",rawMessages:structuredClone(visible)};
  const snapshot={visible,frame,leafId:"5",protectedIds:new Set(["5"]),
    state:{},entryIdByOrdinal:new Map(visible.map(e=>[e.ordinal,e.entryId]))};
  const encoded={requestId:"r",workId:"w",api:"openai-responses",trusted:true,managed:true,protocolComplete:true,
    fingerprint:"one",inputTokens:2000,lowerBound:2000,hardInputTokens:1000,protectedEntryIds:["1","3","5"],cutTarget:null};
  const plan=()=>admit(snapshot,{plan:[],encoded},500,[],async ids=>({
    plan:ids,encoded:{...encoded,fingerprint:"two",inputTokens:ids.includes("4")?900:1300,lowerBound:900},
  }));
  return {plan,snapshot,frame};
}

test("a missing or text-inaccessible source keeps its whole group; a later safe group can still fit",async()=>{
  for(const mode of ["missing","media","unversioned"]) {
    const {plan,snapshot,frame}=fixture();
    if(mode==="missing")frame.rawMessages[1].messages=[];
    if(mode==="media")frame.rawMessages[1].messages[0].content=[{type:"image",mimeType:"image/png",data:"AA=="}];
    if(mode==="unversioned")delete snapshot.visible[1].contentVersion;
    const first=await plan();
    assert.deepEqual(first.plan,["4"]);
    frame.rawMessages[3].messages=[];
    assert.equal((await plan()).reason,"dynamite:history-unavailable");
  }
});

test("protected original and steering split a single marker; exact revisions and source scope fence readback",async()=>{
  const {plan,snapshot,frame}=fixture();
  const {cut}=await plan();
  assert.deepEqual(cut.sourceEntryIds,["2","4"]);
  snapshot.history=restoreCuts(frame,snapshot.visible,[cut]);
  snapshot.state.cuts=[cut];
  const view=historyView(snapshot);
  assert.deepEqual(view.ranges,[{start:2,end:2},{start:4,end:4}]);
  assert.equal(snapshot.history.runs.filter(r=>r.summary).length,1);
  const query={tag:2,version:view.version};
  assert.match(readOriginal(snapshot,query).text,/row 2/);
  frame.sourceScope="s:other";
  assert.throws(()=>readOriginal(snapshot,query));
  assert.throws(()=>restoreCuts(frame,snapshot.visible,[cut]));
  frame.sourceScope="s:one";
  frame.rawMessages[1].messages[0].content="edited";
  assert.throws(()=>restoreCuts(frame,snapshot.visible,[cut]));
  assert.throws(()=>readOriginal(snapshot,query));
});
