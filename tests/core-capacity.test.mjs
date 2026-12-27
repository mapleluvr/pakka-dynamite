import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "../src/core/index.ts";

test("an estimate can apply ready work but cannot prove a hard excess", () => {
  const facts={total:105,lowerBound:90,limit:100,target:80,managed:true};
  const act=override=>core.planCapacity({...facts,...override}).action;
  assert.equal(act({limit:undefined}),"send");
  assert.equal(act({ready:true}),"apply");
  assert.equal(act({}),"uncertain");
  assert.equal(act({lowerBound:101}),"cut");
  assert.equal(act({lowerBound:101,managed:false}),"takeover");
  assert.equal(act({authorized:true}),"cut");
  assert.equal(act({total:80,lowerBound:80,authorized:true}),"send");
  assert.equal(act({total:NaN}),"unknown");
  assert.equal(act({lowerBound:110}),"unknown");
  assert.equal(core.planCapacity({...facts,lowerBound:101,target:200}).target,100);
  assert.equal(core.planCapacity({...facts,limit:undefined,ready:true,force:true}).action,"apply");
});

test("independent dimensions and complete units use the same budget on each host", async()=>{
  assert.deepEqual(core.reviewLimits({assistantTurns:100,messages:400},{assistantTurns:100,messages:401}),[
    {axis:"assistantTurns",used:100,limit:100,status:"near"},{axis:"messages",used:401,limit:400,status:"over"}]);
  assert.equal(core.reviewLimits({requestBytes:256},{}).at(0).status,"unknown");
  assert.deepEqual(core.cutPrefix([{fixed:true,n:3},{n:2},{n:1}],5,3,g=>g.n).map(g=>g.n),[2]);
  const probe=async n=>({tokens:[0,105,95,80,75][n],n});
  assert.equal((await core.searchCut(4,100,80,probe)).n,3);
  assert.equal((await core.searchCut(4,100,20,probe)).n,4);
  assert.equal(await core.searchCut(4,100,80,n=>n===3?undefined:probe(n)),undefined);
});
