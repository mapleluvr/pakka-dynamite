import { randomUUID } from "node:crypto";
import { knownWindow, tokenCount } from "./accounting.ts";
import { readableGroups, removableGroups, sources, type CutRecord } from "./history-cut.ts";
import type { Snapshot } from "./snapshot.ts";
import type { DynamiteConfig } from "./config.ts";

/** Optional structural port; fixed hosts without a final encoder still support ordinary projection. */
export type EncodedRequest = {
	readonly requestId:string;
	readonly workId:string;
	readonly protectedEntryIds:readonly string[];
	readonly managed:boolean;
	readonly api:string;
	readonly hardInputTokens:number|null;
	readonly inputTokens:number|null;
	readonly lowerBound:number|null;
	readonly outputTokens:number|null;
	readonly trusted:boolean;
	readonly protocolComplete:boolean;
	readonly fingerprint:string;
	readonly cutTarget:number|null;
};

export function cleanupTrigger(config: DynamiteConfig, window?: number) {
	const threshold = config.threshold;
	if (!knownWindow(window)) return threshold.mode==="tokens" ? threshold.tokens : undefined;
	return Math.floor(threshold.mode==="percentage" ? window*Math.min(80,threshold.percentage)/100 :
		Math.min(threshold.tokens,window*0.8));
}

export function ceiling(p: EncodedRequest) {
	return p.cutTarget===null ? p.hardInputTokens : Math.min(p.hardInputTokens??Infinity, p.cutTarget);
}

// The host fixes route, model, output policy and authority for this previewer.
// Pi can release its native output clamp as input shrinks. The projector never
// specifies output; the host verifies the final fingerprint including that field.
export function sameRequest(a: EncodedRequest,b: EncodedRequest) {
	return a.requestId===b.requestId && a.workId===b.workId && a.managed===b.managed && a.api===b.api &&
		a.hardInputTokens===b.hardInputTokens && a.cutTarget===b.cutTarget &&
		JSON.stringify(a.protectedEntryIds)===JSON.stringify(b.protectedEntryIds);
}

function measured(p: EncodedRequest): p is EncodedRequest & {inputTokens:number;lowerBound:number} {
	return p.trusted && p.protocolComplete && !!p.fingerprint && tokenCount(p.inputTokens) &&
		tokenCount(p.lowerBound) && p.lowerBound<=p.inputTokens;
}

type Decision<T> = {plan:T; fingerprint:string; cut?:CutRecord} | {reason:string};

/** Meter the real encoding, including the single cumulative marker. A search probe grants no write. */
export async function admit<T>(
	snapshot: Snapshot, initial: {plan:T; encoded:EncodedRequest}, trigger:number|undefined,
	spans:readonly (readonly string[])[], preview:(ids:string[])=>Promise<{plan:T;encoded:EncodedRequest}>,
): Promise<Decision<T>> {
	const p = initial.encoded;
	const limit = ceiling(p);
	const unchanged = {plan:initial.plan, fingerprint:p.fingerprint};
	if (limit===null) return p.trusted && p.protocolComplete ? unchanged : {plan:initial.plan,fingerprint:""};
	if (!knownWindow(limit) || !measured(p)) return {reason:"dynamite:capacity-unknown"};
	if (p.inputTokens<=limit) return unchanged;
	if (!p.managed && p.cutTarget===null) return {reason:"dynamite:unmanaged-history"};
	if (p.lowerBound<=limit && p.cutTarget===null) return {reason:"dynamite:capacity-uncertain"};
	if (!snapshot.leafId || !p.requestId || !p.workId) return {reason:"dynamite:history-unavailable"};
	const candidates = removableGroups(snapshot,p.protectedEntryIds,spans);
	if (!candidates) return {reason:"dynamite:history-incomplete"};
	const groups = readableGroups(snapshot,candidates);
	const target = Math.min(limit,trigger??limit);
	const proof = sources(snapshot.frame,snapshot.visible);
	let best: {ids:string[]; plan:T; tokens:number; fingerprint:string}|undefined;
	// Find the shortest removable prefix reaching the trigger. Even if the
	// trigger cannot be reached, a measured, safe reduction may fit the limit.
	let lo=1, hi=groups.length;
	while (lo<=hi) {
		const n=Math.floor((lo+hi)/2);
		const ids=groups.slice(0,n).flat();
		const {plan,encoded:q}=await preview(ids);
		if (!sameRequest(p,q) || !measured(q)) return {reason:"dynamite:capacity-unknown"};
		if (q.inputTokens<=limit && (!best || q.inputTokens<=target || best.tokens>q.inputTokens))
			best={ids,plan,tokens:q.inputTokens,fingerprint:q.fingerprint};
		if (q.inputTokens>target) lo=n+1;
		else hi=n-1;
	}
	if (!best) return {reason:groups.length<candidates.length
		? "dynamite:history-unavailable" : "dynamite:capacity-exceeded"};
	const cut: CutRecord = {
		type:"history-cut", id:randomUUID(), atHostEntryId:snapshot.leafId,
		requestId:p.requestId, workId:p.workId, timestamp:new Date().toISOString(),
		sourceEntryIds:best.ids, proof:proof(best.ids),
		inputBefore:p.inputTokens, inputAfter:best.tokens, limit, authorized:p.cutTarget!==null,
	};
	return {plan:best.plan,fingerprint:best.fingerprint,cut};
}
