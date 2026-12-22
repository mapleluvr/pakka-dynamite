import type { ConversationRef, Runtime } from "@pakka/agent";
import { decodeValue, type ExtensionJson } from "@pakka/protocol/extensions";
import type { BackendModule } from "@pakka/webui/backend";
import type { DynamiteService } from "./pakka-adapter.ts";
import type { HistoryQuery } from "./history-cut.ts";
import { continueInput, sourceInput, sourceOutput, workOutput, workQuery } from "./primary-contract.ts";

type Query = { workId?:string; continuationId?:string; receiptId?:string };
type Continuation = { workId:string; revision:string; continuationId:string; cut?:true };
type Work = {
  readonly workId:string;
  readonly eligibility:{readonly status:string};
  readonly unresolved:boolean;
  readonly inputs:readonly {readonly receiptId:string|null}[];
  readonly continuations:readonly {readonly continuationId:string;readonly status:string}[];
  readonly toolGroups:readonly {readonly complete:boolean;readonly resultEntryIds:readonly string[]}[];
  readonly attempts:readonly {
    readonly attemptId:string; readonly retryOf:string|null; readonly status:string;
    readonly continuationId:string|null;
  }[];
};
// Structural and optional so a standalone installation can still read its own history.
type PrimaryPort = {
  prepareHistory?(target:ConversationRef,check:()=>void):Promise<void>;
  primaryWork?(target:ConversationRef,query:Query,check:()=>void):Promise<Work|null>;
  continuePrimary?(target:ConversationRef,input:Continuation & {principal:string},check:()=>void):Promise<Work>;
};
type Permission = "read"|"send"|"manage";
export type HistoryPort = Pick<DynamiteService,"history"|"historySource">;
export type Access = (permission: Permission, dispatch?:boolean)=>void;

function matches(work: Work, input: Query) {
  return (!input.workId || input.workId===work.workId) &&
    (!input.receiptId || work.inputs.some(i=>i.receiptId===input.receiptId)) &&
    (!input.continuationId || work.continuations.some(c=>c.continuationId===input.continuationId));
}

// Retain source order and the exact lookup witness even when it is far from
// the tail. Omit entire oversized groups rather than claiming partial results.
function excerpt(work: Work, query: Query, tail: number) {
  function select<T>(rows:readonly T[], ...indices:number[]) {
    const keep=new Set(indices);
    return rows.filter((_,i)=>keep.has(i) || i>=rows.length-tail);
  }
  const inputs=select(work.inputs,0,work.inputs.findIndex(i=>i.receiptId===query.receiptId));
  const continuations=select(work.continuations,
    work.continuations.findIndex(c=>c.continuationId===query.continuationId),
    work.continuations.findIndex(c=>c.status==="unknown" || c.status==="placed"));
  const attempts=select(work.attempts,
    work.attempts.findIndex(a=>a.attemptId===work.attempts.at(-1)?.retryOf),
    work.attempts.findIndex(a=>a.continuationId===query.continuationId),
    work.attempts.findIndex(a=>a.status==="possible-send" || a.status==="unknown"),
    work.attempts.findIndex(a=>a.status==="preparing"));
  const toolGroups=select(work.toolGroups,work.toolGroups.findIndex(g=>!g.complete))
    .filter(g=>g.resultEntryIds.length<=128 && tail>1);
  return {...work,inputs,attempts,continuations,toolGroups,omitted:{
    inputs:work.inputs.length-inputs.length, attempts:work.attempts.length-attempts.length,
    continuations:work.continuations.length-continuations.length, toolGroups:work.toolGroups.length-toolGroups.length,
  }};
}

export function bindPrimary(
  runtime:Runtime, target:ConversationRef, actorId:string, check:Access,
  historyPort?: (target:ConversationRef)=>HistoryPort|null,
) {
  const host:PrimaryPort = runtime as Runtime & PrimaryPort;
  function authorize(cut?:boolean, dispatch=false) {
    check("read",dispatch);
    if (cut!==undefined) {
      check("send",dispatch);
      if (cut) check("manage",dispatch);
    }
  }
  async function inspect(work:Work|null, available:boolean, query:Query={}) {
    let history=null;
    try {
      if (historyPort) {
        await host.prepareHistory?.(target,()=>authorize());
        authorize();
        history=historyPort(target)?.history()??null;
      }
    } catch { /* Preserve original work evidence. Recheck authority before publishing it. */ }
    let canContinue=false;
    const status=work?.eligibility.status;
    if (host.continuePrimary && work && !work.unresolved && (status==="continue" || status==="cut") &&
        work.toolGroups.every(g=>g.complete) &&
        !work.continuations.some(c=>c.status==="unknown" || c.status==="placed") &&
        !work.attempts.some(a=>["possible-send","unknown","preparing"].includes(a.status))) {
      try { authorize(status==="cut"); canContinue=true; } catch { /* read-only */ }
    }
    authorize();
    const base={target,history,work:null,canContinue:false,availability:"unavailable"};
    if (available) {
      // The wire budget bounds nodes and bytes as well as row counts. Compute
      // authority from the complete work and validate every candidate envelope.
      for (const tail of [0,8,1]) {
        try {
          const view=work && tail ? excerpt(work,query,tail) : work;
          return decodeValue(workOutput,{...base,availability:"available",work:view,canContinue});
        } catch { /* Try a smaller envelope; the independent reader remains available. */ }
      }
    }
    return decodeValue(workOutput,base);
  }
  return {
    primaryWork:async (raw:unknown)=>{
      const input=structuredClone(decodeValue(workQuery,raw)) as Query;
      authorize();
      if (!host.primaryWork) return inspect(null,false);
      let work;
      try { work=await host.primaryWork(target,input,()=>authorize()); }
      catch { return inspect(null,false); }
      authorize();
      return work && !matches(work,input) ? inspect(null,false) : inspect(work,true,input);
    },
    historySource:async (raw:unknown)=>{
      const input=structuredClone(decodeValue(sourceInput,raw)) as HistoryQuery;
      authorize();
      await host.prepareHistory?.(target,()=>authorize());
      authorize();
      const page=historyPort?.(target)?.historySource(input);
      if (!page) throw Error("History source unavailable");
      authorize();
      return decodeValue(sourceOutput,{...page,target});
    },
    continuePrimary:async (raw:unknown)=>{
      const input=structuredClone(decodeValue(continueInput,raw)) as Continuation;
      const cut=input.cut===true;
      authorize(cut);
      if (!host.continuePrimary) throw Error("Primary continuation unavailable");
      // While admission is pending, require the original action as well. Once
      // placed, only the bound actor + live target may authorize later dispatch.
      let placed=false;
      const work=await host.continuePrimary(target,{...input,principal:actorId},()=>authorize(cut,placed));
      placed=true;
      authorize(cut);
      if (!matches(work,input)) throw Error("Continuation unconfirmed; check original continuation ID");
      const result=await inspect(work,true,input);
      authorize(cut);
      return result;
    },
    publishPrimary(cut?:boolean) { authorize(cut); },
  };
}
type Client = ReturnType<typeof bindPrimary>;
export const primaryActions: BackendModule["actions"] = {
  "primary-work":async (context,input)=>{
    const client=context.service<Client>("dynamite");
    const result=await client.primaryWork(input);
    client.publishPrimary();
    return result;
  },
  "history-source":async(context,input)=>{
    const client=context.service<Client>("dynamite");
    const result=await client.historySource(input);
    client.publishPrimary();
    return result;
  },
  "continue-primary":async (context,input)=>{
    const client=context.service<Client>("dynamite");
    const cut=(decodeValue(continueInput,input) as {cut?:true}).cut===true;
    const result:ExtensionJson=await client.continuePrimary(input);
    client.publishPrimary(cut);
    return result;
  },
};
