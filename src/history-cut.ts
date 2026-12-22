import { createHash } from "node:crypto";
import type { RuntimeFrame } from "./ports.ts";
import type { VisibleEntry } from "./projection.ts";
import { toolGroups } from "./step-feedback.ts";
import type { Snapshot } from "./snapshot.ts";
import { rawContextText } from "./context-retrieval.ts";

/** An immutable, branch-anchored delta. No raw body or transport authority is persisted here. */
export type CutRecord = {
	type: "history-cut";
	id: string;
	timestamp: string;
	atHostEntryId: string;
	requestId: string;
	workId: string;
	sourceEntryIds: string[];
	proof: string;
	inputBefore: number;
	inputAfter: number;
	limit: number;
	authorized: boolean;
};

export type HistoryView = {
	version: string;
	firstTag: number | null;
	lastTag: number | null;
	marker: string | null;
	ranges: {start: number; end: number}[];
	truncated: boolean;
	requestId?: string;
	adoptionId?: string;
	inputBefore?: number;
	inputAfter?: number;
};

export type HistoryQuery = {version: string; tag: number; offset?: number};
export type HistorySource = Required<HistoryQuery> & {text: string; nextOffset: number | null};
export type CutProjection = {
	ids: ReadonlySet<string>;
	runs: {sourceEntryIds: string[]; summary: string | null}[];
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scope = (frame: RuntimeFrame) => [frame.session.sessionId, frame.artifacts.key, frame.sourceScope];

/** Both durable raw identity and the effective model contribution must still match. */
export function sources(frame: RuntimeFrame, visible: readonly VisibleEntry[]) {
	const byId = new Map(visible.map((e,i) => [e.entryId,{e,i}]));
	const raw = new Map(frame.rawMessages.map(e => [e.entryId,e.messages]));
	return (ids: readonly string[]) => {
		let prior = -1;
		const positions = ids.map(id => {
			const row = byId.get(id);
			const messages = raw.get(id);
			if (!row || row.i <= prior || !row.e.ordinal || row.e.boundary || !row.e.contentVersion || !messages?.length)
				throw Error("History Cut source changed or unavailable");
			prior = row.i;
			return [id, row.e.ordinal, row.e.contentVersion, messages];
		});
		return digest([scope(frame), positions]);
	};
}

/** The current text reader cannot recover image bodies. Keep such steps in
 * the request, along with any range missing its raw addressing evidence. */
export function readableGroups(snapshot: Snapshot, groups: readonly string[][]) {
	const raw = new Map(snapshot.frame.rawMessages.map(e => [e.entryId,e.messages]));
	const versioned = new Set(snapshot.visible.filter(e => e.contentVersion).map(e => e.entryId));
	return groups.filter(group => group.every(id => {
		const messages = raw.get(id);
		return versioned.has(id) && messages?.length && messages.every(m =>
			!Array.isArray(m.content) || m.content.every(p =>
				p.type==="text" || p.type==="toolCall" || p.type==="thinking" || p.type==="redactedThinking"));
	}));
}

export function restoreCuts(frame: RuntimeFrame, visible: readonly VisibleEntry[], cuts: readonly CutRecord[]): CutProjection | undefined {
	if (!cuts.length) return;
	const proof = sources(frame, visible);
	const ids = new Set<string>();
	for (const cut of cuts) {
		if (cut.proof !== proof(cut.sourceEntryIds)) throw Error("History Cut source version mismatch");
		for (const id of cut.sourceEntryIds) {
			if (ids.has(id)) throw Error("Duplicate History Cut source");
			ids.add(id);
		}
	}
	return cutProjection(visible, ids);
}

export function cutProjection(visible: readonly VisibleEntry[], ids: ReadonlySet<string>): CutProjection {
	const runs: CutProjection["runs"] = [];
	let prior = false;
	let first: number | undefined;
	let last: number | undefined;
	for (const entry of visible) {
		if (!ids.has(entry.entryId)) { prior = false; continue; }
		if (!prior) runs.push({sourceEntryIds:[], summary:null});
		runs.at(-1)!.sourceEntryIds.push(entry.entryId);
		first ??= entry.ordinal;
		last = entry.ordinal;
		prior = true;
	}
	if (!first || !last) throw Error("History Cut has no addressable sources");
	runs[0].summary = `[History Cut] ${ids.size} earlier entries omitted within #${first}–#${last}. Use ctx_search or ctx_expand({tag:${first}}) for original evidence.`;
	return {ids, runs};
}

/** Positive boundaries only. Join a whole step and every spanning summary into one indivisible unit. */
export function removableGroups(snapshot: Snapshot, protectedEntries: readonly string[], spans: readonly (readonly string[])[]) {
	const {visible, protectedIds, history} = snapshot;
	const positions = new Map(visible.map((e,i) => [e.entryId,i]));
	const end = visible.map((_,i)=>i);
	const protect = new Set(protectedEntries);
	const user = visible.slice().reverse().find(e=>e.messages.some(m=>m.role==="user"));
	if (user) protect.add(user.entryId);
	if (protectedEntries.some(id=>!positions.has(id) || history?.ids.has(id))) return;
	const paired = new Set<string>();
	for (const g of toolGroups(visible)) {
		end[g.start] = g.start + g.calls.length;
		for (let i=g.start;i<=end[g.start];i++) paired.add(visible[i].entryId);
	}
	for (const ids of spans) {
		const start = positions.get(ids[0]);
		if (start === undefined || ids.some((id,i)=>positions.get(id)!==start+i)) return;
		end[start] = Math.max(end[start], start+ids.length-1);
	}
	for (const [i,e] of visible.entries()) {
		if (!paired.has(e.entryId) && e.messages.some(m=>m.role==="toolResult" ||
			(m.role==="assistant" && Array.isArray(m.content) && m.content.some(p=>p.type==="toolCall")))) return;
		if (i && !e.startsStep) end[i-1]=Math.max(end[i-1],i);
	}
	const groups: string[][] = [];
	for (let start=0;start<visible.length;) {
		let stop = end[start];
		for (let i=start;i<=stop;i++) stop = Math.max(stop,end[i]);
		const group = visible.slice(start,stop+1);
		if (group.every(e=>e.ordinal && !e.boundary && !protectedIds.has(e.entryId) && !history?.ids.has(e.entryId) &&
			!protect.has(e.entryId) && e.messages.every(m=>["assistant","toolResult","user","bashExecution"].includes(m.role))))
			groups.push(group.map(e=>e.entryId));
		start = stop+1;
	}
	return groups;
}

/** One current-branch address space; a changed target, path or raw source invalidates paging. */
export function historyView(snapshot: Snapshot): HistoryView {
	const {frame, history} = snapshot;
	const latest = snapshot.state.cuts?.at(-1);
	const ranges: HistoryView["ranges"] = [];
	let firstTag: number | null = null, lastTag: number | null = null;
	let truncated = false;
	for (const {entryId,ordinal} of snapshot.visible) {
		if (!ordinal) continue;
		firstTag ??= ordinal;
		lastTag = ordinal;
		if (!history?.ids.has(entryId)) continue;
		const prev = ranges.at(-1);
		if (prev && prev.end+1===ordinal) prev.end=ordinal;
		else if (ranges.length<128) ranges.push({start:ordinal,end:ordinal});
		else truncated=true;
	}
	return {
		version:digest([scope(frame), frame.lifecycle.navigation, frame.leafId, frame.artifacts.version,
			snapshot.visible.map(e=>[e.entryId,e.ordinal,e.contentVersion]),frame.rawMessages]),
		firstTag,lastTag,ranges,truncated,marker:history?.runs[0].summary??null,
		...(latest && {requestId:latest.requestId, adoptionId:latest.id, inputBefore:latest.inputBefore,inputAfter:latest.inputAfter}),
	};
}

export function readOriginal(snapshot: Snapshot, {tag,version,offset=0}: HistoryQuery): HistorySource {
	const id = snapshot.entryIdByOrdinal.get(tag);
	const raw = snapshot.frame.rawMessages.find(e=>e.entryId===id);
	if (!id || !raw?.messages.length || !snapshot.visible.some(e=>e.entryId===id && !e.boundary) ||
		historyView(snapshot).version!==version) throw Error("Source unavailable or changed; refresh history");
	const text = raw.messages.map(rawContextText).join("\n");
	const split = (n:number) => /[\uD800-\uDBFF]/.test(text.charAt(n-1)) && /[\uDC00-\uDFFF]/.test(text.charAt(n));
	if (!Number.isSafeInteger(offset) || offset<0 || offset>text.length || split(offset)) throw Error("Invalid history offset");
	let next = Math.min(offset+8192,text.length);
	if (split(next)) next--;
	return {version,tag,offset,text:text.slice(offset,next),nextOffset:next<text.length?next:null};
}
