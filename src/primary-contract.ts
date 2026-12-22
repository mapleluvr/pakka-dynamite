import type { Schema } from "@pakka/protocol/extensions";
import { bool, integer, nullable, object, str, targetSchema } from "./webui/contract.ts";

const id: Schema = { type: "string", maxLength: 512, minLength: 1 };
const count = integer();
const rows = (items: Schema, maxItems = 128): Schema => ({type:"array",items,maxItems});
export const workQuery = object({workId:id,continuationId:id,receiptId:id},[]);
export const continueInput = object({workId:id,revision:id,continuationId:id,cut:{enum:[true]}},
  ["workId","revision","continuationId"]);
export const sourceInput = object({version:id,tag:integer(Number.MAX_SAFE_INTEGER,1),offset:count},["version","tag"]);
export const sourceOutput = object({target:targetSchema,version:id,tag:count,offset:count,text:str(8192),nextOffset:nullable(count)});
// A route can fail before a provider/API has been resolved. Keep the host's
// empty identifiers and the other independently confirmed facts of the attempt.
const attemptFields = {
  attemptId:id,requestId:id,taskId:id,model:str(2048),provider:str(512),api:str(512),reserved:bool,
  status:{enum:["preparing","local-refusal","possible-send","response","provider-refusal","unknown"]},
  reason:nullable(id),fingerprint:nullable(id),inputTokens:nullable(count),lowerBound:nullable(count),
  hardInputTokens:nullable(count),outputTokens:nullable(count),providerInputTokens:nullable(count),
  providerLimit:nullable(count),artifactVersion:nullable(count),adoptionId:nullable(id),
  continuationId:nullable(id),retryOf:nullable(id),
} satisfies Record<string,Schema>;
const attempt = object({...attemptFields,projectionReason:str(64)}, Object.keys(attemptFields));
const workFields = {
  workId:id,revision:id,
  inputs:rows(object({entryId:id,submissionId:id,receiptId:nullable(id)})),
  toolGroups:rows(object({entryId:id,resultEntryIds:rows(id),complete:bool})),
  attempts:rows(attempt),
  continuations:rows(object({continuationId:id,cut:bool,status:{enum:["placed","done","unanswered","unknown"]}})),
  unresolved:bool,eligibility:object({status:{enum:["continue","cut","denied"]},reason:id}),
} satisfies Record<string,Schema>;
const work = object({
  ...workFields,
  omitted:object({inputs:count,attempts:count,toolGroups:count,continuations:count}),
},Object.keys(workFields));
const history = object({
  version:id,firstTag:nullable(count),lastTag:nullable(count),marker:nullable(str(1024)),
  ranges:rows(object({start:count,end:count})),truncated:bool,
  requestId:id,adoptionId:id,inputBefore:count,inputAfter:count,
},["version","firstTag","lastTag","marker","ranges","truncated"]);
export const workOutput = object({
  target:targetSchema,availability:{enum:["available","unavailable"]},canContinue:bool,
  history:nullable(history),work:nullable(work),
});
