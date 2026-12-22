import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createDynamite, DEFAULT_STRATEGY_ID} from "../index.ts";
import {fixture, next, seed, SUMMARY} from "./helpers/durable-fixture.mjs";

// Fixed host: inject only the new measurement/adoption port. The native host still
// checks all patches, group boundaries and basis, journals records and sends HTTP.
function instrument(f, inspect, options={}) {
  const client = f.host.connect("history-owner",["real_context.write","context_artifacts.write","model.infer","branch.control"]);
  client.activateStrategy({id:DEFAULT_STRATEGY_ID,hooks:["real_context.write","context_artifacts.write"]});
  const binding = client.bindStrategy(DEFAULT_STRATEGY_ID);
  const samples=[], decisions=[];
  const service=createDynamite({...binding,installProjector(callback) {
    return binding.installProjector(async (frame,signal)=>{
      const plan=await callback(frame,signal,async candidate=>{
        const present=binding.readFrame();
        const selected=new Set(candidate.replacements?.flatMap(r=>r.sourceEntryIds));
        const keep=present.projection.filter(e=>!e.excluded && !selected.has(e.sourceEntryId));
        const encoded=JSON.stringify([keep.map(e=>e.messages),candidate.replacements?.map(r=>r.summary)]);
        const inputTokens=Math.ceil(encoded.length/4)+100;
        const sample={
          requestId:frame.requestId,workId:"alpha",api:"openai-completions",inputTokens,
          lowerBound:inputTokens,hardInputTokens:null,outputTokens:400,managed:true,protocolComplete:true,
          trusted:true,fingerprint:createHash("sha256").update(encoded).digest("hex"),cutTarget:null,
          protectedEntryIds:present.projection.filter(e=>e.messages.some(m=>m.role==="user")).map(e=>e.sourceEntryId),
        };
        Object.assign(sample,inspect({sample,frame,keep,selected,candidate,samples}));
        samples.push(sample);
        return sample;
      });
      decisions.push(plan);
      if(plan.status!=="apply") return plan;
      const {adoption,fingerprint,projectionReason,...native}=plan;
      // Final admission belongs to the host, including local refusals. Verify
      // that the exact basis and encoded plan reach this gate for its receipt.
      const final=samples.find(p=>p.fingerprint===fingerprint);
      if(final && (final.hardInputTokens!==null || final.cutTarget!==null) &&
        (!final.trusted || !final.protocolComplete ||
          final.inputTokens>Math.min(final.hardInputTokens??Infinity,final.cutTarget??Infinity))) {
        return {status:"blocked",basis:plan.basis,reason:projectionReason??"capacity"};
      }
      if(adoption) {
        const receipt=await binding.artifacts.append(plan.basis,{...adoption,expectedVersion:binding.readFrame().artifacts.version});
        assert.equal(receipt.status,"committed");
        native.basis=binding.readFrame().basis;
      }
      return native;
    });
  }},{config:{protectedTail:{steps:2,tokens:1},threshold:{mode:"tokens",tokens:1650},...options}});
  f.service=service;
  return {service,binding,samples,decisions};
}

for (const meter of ["native", "estimate"]) test(`Force-only P1 uses ${meter} pressure and preserves the final native output clamp`,async()=>{
  const f=await fixture("force-overshoot",p=>({text:p.model==="summary-local"?SUMMARY:"a".repeat(4300)}));
  try {
    const parent=import.meta.resolve("@pakka/agent");
    const {createModels,createProvider}=await import(import.meta.resolve("@earendil-works/pi-ai",parent));
    const oac=await import(import.meta.resolve("@earendil-works/pi-ai/api/openai-completions",parent));
    const models=createModels();
    models.setProvider(createProvider({
      id:"local", name:"Local", auth:{apiKey:{name:"Local",resolve:async()=>({auth:{apiKey:"LOCAL-ONLY"}})}},
      api:{"openai-completions":oac},models:[{
        provider:"local",id:"local-model",name:"Local",api:"openai-completions",baseUrl:f.endpoint,
        input:["text"],reasoning:false,cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:4000,maxTokens:256,
      }]
    }));
    const host=await f.start({models,endpoint:undefined,apiKey:undefined,model:"local/local-model"});
    const user=await seed(host);
    let measured=300;
    const {service,binding,decisions}=instrument(f,({selected})=>meter==="native"
      ? {inputTokens:measured,lowerBound:measured,outputTokens:selected.size?256:50}
      : {inputTokens:null,lowerBound:null,trusted:false},
      {applicationMode:"only-force-push",forceThresholdPercentage:90,compressionMaxOutputTokens:128,autoCompress:true,
        compressionModel:"summary",compressionAttemptsPerModel:1,compressionWindowTokens:1});
    await service.compress();
    service.configure({autoCompress:false});
    const window=binding.readFrame().model.contextWindow;
    assert.equal(window,4000);
    const before=(await service.status({application:true})).application.candidates.backgroundCount;
    assert.ok(before>0);
    if(meter==="native"){
      await next(host,user,"still fits");
      assert.equal((await service.status({application:true})).application.candidates.backgroundCount,before);
      measured=window;
    }
    await next(host,user,"now above Force");
    assert.equal(decisions.at(-1)?.status,"apply");
    assert.equal(decisions.at(-1).adoption,undefined);
    assert.equal((await service.status({application:true})).application.candidates.backgroundCount,0);
    assert.match(JSON.stringify(f.requests.at(-1)),/Compaction:/);
  } finally {await f.close();}
});

test("a single ongoing task can cut complete early pairs repeatedly; archived tools stay readable after reopen", async ()=>{
  let effects=0;
  const f=await fixture("history-pairs",()=>effects<11?
    {tools:[{id:"read-"+effects,name:"lookup",arguments:{}}]}:{text:"finished"});
  const tools=[{name:"lookup",description:"read",parameters:{type:"object",properties:{}},
    async execute(){return "EVIDENCE"+(++effects)+"x"+"DATA".repeat(540);}}];
  try {
    const host=await f.start({tools});
    const {service,binding,decisions}=instrument(f,()=>({hardInputTokens:2900}));
    await next(host,host.connect("reader",["input.submit"]),"USER-CORRECTION");
    assert.equal(effects,11);
    assert.equal(f.requests.length,12);
    const cuts=decisions.filter(d=>d.adoption);
    assert.ok(cuts.length>=2,"expected multiple lazy Cut adoptions");
    for(const [index,payload] of f.requests.entries()) {
      const body=JSON.stringify(payload.messages);
      assert.match(body,/USER-CORRECTION/);
      assert.equal(body.match(/\[History Cut\]/g)?.length??0,decisions.slice(0,index+1).some(d=>d.adoption)?1:0);
      if(index) assert.ok(body.includes("EVIDENCE"+index+"x"));
      if(index>1) assert.ok(body.includes("EVIDENCE"+(index-1)+"x"));
      const calls=payload.messages.flatMap(m=>m.tool_calls??[]).map(c=>c.id);
      assert.deepEqual(calls,payload.messages.filter(m=>m.role==="tool").map(m=>m.tool_call_id));
    }
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)),/EVIDENCE1x/);
    const before=service.history();
    assert.equal(before.requestId,cuts.at(-1).adoption.records.at(-1).requestId);
    const first=before.ranges[0].start;
    assert.equal(first,2);
    const result=service.historySource({tag:first+1,version:before.version});
    assert.match(result.text,/EVIDENCE1x/);
    assert.throws(()=>service.historySource({tag:first+1,version:"foreign"}));
    const original=binding.readFrame().projection.filter(e=>e.messages[0]?.role==="toolResult");
    assert.equal(original.length,11);
    const file=host.view().sessionFile;
    service.dispose();await host.dispose();
    const reopened=await f.start({tools,reopenSessionFile:file});
    const fresh=instrument(f,()=>({}));
    const history=fresh.service.history();
    assert.deepEqual(history.ranges,before.ranges);
    assert.equal(fresh.service.historySource({tag:first+1,version:history.version}).text,result.text);
    const expanded=fresh.service.expand({tag:first+1});
    assert.match(JSON.stringify(expanded),/EVIDENCE1x/);
    const hits=fresh.service.search({query:"EVIDENCE1x",includeResident:false});
    assert.match(JSON.stringify(hits),/EVIDENCE1x/);
    assert.equal(f.requests.length,12);
    await next(reopened,reopened.connect("reader",["input.submit"]),"AFTER-REOPEN");
    assert.equal((JSON.stringify(f.requests.at(-1)).match(/\[History Cut\]/g)??[]).length,1);
    assert.equal(effects,11);
  }finally{await f.close();}
});

for(const [name,fields,result] of [
  ["equal",{}, "send"], ["one over",{delta:1},"cut"],
  ["output clamp released",{},"cut"],["changed route",{},"block"],
  ["unmanaged",{managed:false},"block"], ["protocol",{protocolComplete:false},"block"],
  ["uncertain",{lowerBound:0},"block"],["untrusted",{trusted:false},"block"],
  ["does not fit",{hardInputTokens:1},"block"],["no ceiling",{hardInputTokens:null,trusted:false},"send"],
  ["explicit cut",{hardInputTokens:null,cutTarget:1400},"cut"],
  ["impossible consent",{hardInputTokens:null,cutTarget:1},"block"],
]) test("measured route: "+name,async()=>{
  const f=await fixture("history-"+name,()=>({text:"old material ".repeat(210)}));
  try {
    const host=await f.start();
    const user=await seed(host);
    let bound;
    const {decisions,samples,binding}=instrument(f,({sample})=>{
      bound??=sample.inputTokens-(name==="equal"?0:1);
      const variation=name==="output clamp released"?{outputTokens:sample.inputTokens>bound?100:4096}:
        name==="changed route"&&sample.inputTokens<=bound?{api:"openai-responses"}:{};
      return {hardInputTokens:bound,...variation,...fields};
    });
    const original=f.requests.length;
    await next(host,user,"NEW-USER");
    assert.ok(samples.length,"must ask for current encoded payload");
    assert.equal(decisions.length,1);
    if(result==="block") {
      assert.equal(decisions[0].status,"apply");
      assert.equal(decisions[0].fingerprint,samples[0].fingerprint);
      assert.match(decisions[0].projectionReason,/^dynamite:/);
    }
    if(name==="no ceiling") assert.equal(decisions[0].fingerprint,undefined);
    assert.equal(f.requests.length-original,result==="block"?0:1);
    assert.equal(!!decisions[0].adoption,result==="cut");
    assert.equal(binding.readFrame().artifacts.records.some(r=>r.type==="history-cut"),result==="cut");
    if(result==="cut") {
      assert.match(JSON.stringify(f.requests.at(-1)),/\[History Cut\]/);
      assert.match(JSON.stringify(f.requests.at(-1)),/NEW-USER/);
    }
  }finally{await f.close();}
});
