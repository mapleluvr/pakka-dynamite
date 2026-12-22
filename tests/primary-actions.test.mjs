import {test} from "node:test";
import assert from "node:assert/strict";
import {actions,createDynamiteWorkbench,dynamiteWorkbenchService,manifest} from "../webui.ts";
import {decodeSchema,decodeValue,decodeManifest} from "@pakka/protocol/extensions";

const target={sessionId:"separate",conversationId:"same-id",key:"agent",profile:"default",incarnation:"a"};
function subject({supported=true,huge=false,denied=false}={}) {
  const work={
    workId:"first",revision:"v1",inputs:[{entryId:"1",receiptId:"r1",submissionId:"2"}],
    attempts:[{attemptId:"a",requestId:"r",taskId:"t",model:"m",provider:"provider",api:"openai-completions",
      reserved:false,status:"local-refusal",reason:"capacity",projectionReason:"dynamite:capacity-exceeded",
      fingerprint:"f",inputTokens:4002,lowerBound:4002,hardInputTokens:4001,outputTokens:512,
      providerInputTokens:null,providerLimit:null,artifactVersion:1,adoptionId:null,continuationId:null,retryOf:null}],
    toolGroups:[{entryId:"2",resultEntryIds:["3"],complete:true}],continuations:[],
    unresolved:false,eligibility:{status:"cut",reason:"input-limit"},
  };
  if(huge) work.inputs=Array.from({length:513},()=>work.inputs[0]);
  const history={version:"abc",firstTag:1,lastTag:3,marker:null,ranges:[],truncated:false};
  let current=target, closed=false, queryCount=0, effectCount=0, admission;
  const permissions=new Set(denied?["read"]:["read","send","manage"]);
  const runtime={
    records:()=>({}),view:()=>({conversations:[current]}),
    ...(supported?{
      async primaryWork(ref,input,check) {
        assert.deepEqual(ref,target);check();queryCount++;
        if(input.workId && input.workId!==work.workId) return null;
        if(input.receiptId && !work.inputs.some(r=>r.receiptId===input.receiptId))return null;
        if(input.continuationId && !work.continuations.some(r=>r.continuationId===input.continuationId))return null;
        return structuredClone(work);
      },
      async continuePrimary(ref,input,check) {
        check(); assert.equal(input.principal,"me"); assert.deepEqual(ref,target);
        assert.equal(input.cut,true);admission=check;effectCount++;
        work.continuations=[{continuationId:input.continuationId,cut:true,status:"placed"}];
        work.eligibility={status:"denied",reason:"active"};
        return structuredClone(work);
      }
    }:{}),
  };
  const service={
    history:()=>history,
    historySource:({tag,version,offset=0})=>({tag,version,offset,text:"tool",nextOffset:null}),
  };
  const wb=createDynamiteWorkbench({runtime,resolve:async()=>{throw Error("must not prepare execution or enumerate models");},
    history:()=>service});
  const people={current:()=>({id:"me"}),resourceId:ref=>ref.sessionId+"/"+ref.conversationId,check(actor,permission,id) {
    if(!permissions.has(permission)||id!=="separate/same-id")throw Error("denied "+permission);
  }};
  const api=dynamiteWorkbenchService({workbench:wb,people}).bind({},target,()=>{if(closed)throw Error("scope ended")});
  const context={service:()=>api,check:()=>{if(closed)throw Error("scope ended")}};
  return {permissions,work,runtime,
    async call(name,input={}) {
      name=name.replace(/[A-Z]/g,letter=>"-"+letter.toLowerCase());
      const action=decodeManifest(manifest).actions.find(a=>a.id===name);
      assert.ok(action);assert.equal(action.version,1);decodeSchema(action.output);
      return decodeValue(action.output,await actions[name](context,decodeValue(action.input,input)));
    },
    stats:()=>[queryCount,effectCount], rotate:()=>{current={...target,incarnation:"b"}},
    close:()=>{closed=true}, dispatch:()=>admission(),
  };
}

test("latest, fixed and missing work, explicit consent and receipt lookup have separate authority",async()=>{
  const s=subject({denied:true});
  const first=await s.call("primaryWork");
  assert.equal(first.availability,"available");assert.equal(first.canContinue,false);
  assert.equal(first.history.version,"abc");
  assert.equal((await s.call("primaryWork",{receiptId:"other"})).work,null);
  assert.equal((await s.call("primaryWork",{receiptId:"r1"})).work.workId,"first");
  const request={workId:"first",revision:"v1",continuationId:"one",cut:true};
  s.permissions.add("send");
  assert.equal((await s.call("primaryWork")).canContinue,false);
  await assert.rejects(s.call("continuePrimary",request),/denied/);
  assert.deepEqual(s.stats(),[4,0]);
  s.permissions.add("manage");
  assert.equal((await s.call("primaryWork")).canContinue,true);
  const accepted=await s.call("continuePrimary",request);
  assert.equal(accepted.work.continuations[0].continuationId,"one");
  const checked=await s.call("primaryWork",{continuationId:"one"});
  assert.deepEqual(checked.work,accepted.work);
  assert.equal(s.stats()[1],1);
  s.close();s.dispatch();
  s.permissions.delete("send");
  assert.throws(s.dispatch,/denied/);
});

test("cold lookup materializes history only, rechecks access and preserves an independent work receipt on failure",async()=>{
  const s=subject();
  let reads=0;
  s.runtime.prepareExecution=s.runtime.modelChoices=()=>assert.fail("model preparation on read");
  s.runtime.prepareHistory=async(ref,check)=>{check();assert.deepEqual(ref,target);reads++};
  const first=await s.call("primaryWork",{workId:"first"});
  assert.equal(first.history.version,"abc");
  await s.call("historySource",{version:"abc",tag:3});
  assert.equal(reads,2);
  s.runtime.prepareHistory=async()=>{throw Error("loading failed")};
  const second=await s.call("primaryWork",{workId:"first"});
  assert.equal(second.history,null);
  assert.equal(second.work.workId,"first");
  await assert.rejects(s.call("historySource",{version:"abc",tag:3}),/loading failed/);
  s.runtime.prepareHistory=async()=>{await Promise.resolve();s.permissions.delete("read")};
  await assert.rejects(s.call("primaryWork"),/denied/);
  assert.equal(s.stats()[1],0);
});

test("an unresolved provider keeps the local refusal, the work and the history reader",async()=>{
  const s=subject();
  const attempt=s.work.attempts[0];
  delete attempt.projectionReason;
  Object.assign(attempt,{provider:"",api:"",inputTokens:null,reason:"unavailable"});
  for(const status of ["preparing","local-refusal"]) {
    attempt.status=status;
    const result=await s.call("primaryWork",{receiptId:"r1"});
    assert.equal(result.availability,"available");
    assert.deepEqual(result.work.attempts[0],attempt);
  }
});

test("unavailable host and oversize work still allow original read; revocation and rotation stop publication",async()=>{
  for(const options of [{supported:false},{huge:true}]) {
    const s=subject(options);
    const result=await s.call("primaryWork");
    assert.equal(result.availability,"unavailable");assert.equal(result.work,null);
    assert.deepEqual((await s.call("historySource",{version:result.history.version,tag:3,offset:0})),
      {target,version:"abc",tag:3,offset:0,text:"tool",nextOffset:null});
    s.rotate();await assert.rejects(s.call("primaryWork"),/changed/);
    assert.equal(s.stats()[1],0);
  }
  const s=subject();
  const pending=s.call("primaryWork");
  s.permissions.delete("read");
  await assert.rejects(pending,/denied/);
  await assert.rejects(s.call("historySource",{version:"abc",tag:3,offset:0}),/denied/);
});
