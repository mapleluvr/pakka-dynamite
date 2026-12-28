import { rawContextText } from "./context-retrieval.ts";
import type { ToolEntry } from "./step-feedback.ts";

type Message = ToolEntry["messages"][number] & {timestamp?:number};
export type HistoryRow<M extends Message = Message> = {
	parentId?:string|null; tag?:number; message?:M; time?:string|number;
	/** Verified input origin, independent of the protocol's serialized role. */
	operator:boolean;
};
export type HistorySource<M extends Message = Message> = {
	leafId:string|null;
	read:(id:string)=>HistoryRow<M>|undefined;
	internal?:(m:M)=>boolean;
};
export const historyCaution = "Newest first. Check later user corrections. Receipts describe past effects; verify live state before reporting or retrying.";

export function refusal(reason: string, hint: string, tokenLimit?: number) {
	return { ok: false as const, reason, hint, tokenLimit };
}

export type ReadProfile = { countText?: (text: string) => number | undefined; empirical?: boolean };

// Include escapes, metadata and the token count itself. The fallback matches
// the standalone context reader when the route has no usable counter.
export function measureRead<T extends object>(value: T, profile: ReadProfile) {
	let fallback = !profile.countText;
	const page = { ...value, tokenCount: 0, estimated: fallback || !!profile.empirical };
	for (let n = 0; n < 8; n++) {
		const json = JSON.stringify(page);
		let size;
		if (!fallback) {
			try { size = profile.countText!(json); } catch { /* retry as an estimate */ }
			if (!size || !Number.isSafeInteger(size) || size < 0) {
				fallback = page.estimated = true;
				continue;
			}
		} else {
			let units = 0;
			for (const c of json) units += c.charCodeAt(0) < 128 ? 1 : 4;
			size = Math.ceil(units / 4);
		}
		if (page.tokenCount === size) return page;
		page.tokenCount = size;
	}
	throw Error("Unstable token counter; retry with a different reading budget");
}

export function excerpt(text: string, max = 320) {
	return text.length > max ? text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
}

// A page cursor belongs to its primary list. Resume is a sample; open the
// individual views for older rows. Receipts can also show decision context.
export function historyPage<T extends Record<string, unknown>>(source:T, primary:string | undefined, max:number,
	budget:number | undefined, profile:ReadProfile) {
	const lists = Object.entries(source).filter(([,value]) => Array.isArray(value)) as [string, Record<string,unknown>[]][];
	const data = { ...source } as Record<string,unknown>;
	for (const [key] of lists) data[key] = [];
	function render(truncated:boolean) {
		const rows = primary ? data[primary] as Record<string,unknown>[] : [];
		const last = rows.at(-1);
		const more = primary && rows.length < (source[primary] as unknown[]).length;
		const next = primary ? {nextBefore:more ? last?.tag ?? last?.position ?? last?.last : null} : {};
		return { ...data as T, ...next, ...(truncated ? {truncated:true} : {}) };
	}
	if (budget === undefined) {
		for (const [key,rows] of lists) data[key] = rows.slice(0,max);
		return render(false);
	}
	const tooSmall = () => refusal("insufficient_budget", "Raise tokenLimit for a useful history page.", budget);
	function measure(truncated:boolean) {
		const page = measureRead(render(truncated), profile);
		return page.tokenCount <= budget! ? page : undefined;
	}
	const full = lists.reduce((n,[,rows]) => n+Math.min(max,rows.length),0);
	let accepted = 0;
	// Round robin protects the different evidence types on a small resume.
	for (let i=0;i<max;i++) for (const [key,rows] of lists) {
		const list = data[key] as Record<string,unknown>[];
		if (!rows[i] || list.length !== i) continue;
		const row = rows[i];
		const field = typeof row.text === "string" ? "text" : typeof row.reason === "string" ? "reason" : undefined;
		for (const length of [320,96,24]) {
			list.push(length === 320 || !field ? row : { ...row, [field]: excerpt(row[field] as string,length) });
			if (measure(accepted+1<full)) { accepted++; break; }
			list.pop();
			if (i || !field) break;
		}
		if (!list.length && key === primary) return tooSmall();
	}
	const out = measure(accepted<full);
	if (!out || (full && !accepted)) return tooSmall();
	return out;
}


// An adjacent tool result can be one of several parallel calls. Link only
// an unambiguous match in the same exchange, never the nearest name elsewhere.
function callingTag<M extends Message>(s: HistorySource<M>, parent: string | null, result: M) {
	if (!result.toolCallId) return;
	const seen = new Set<string>();
	while (parent && !seen.has(parent)) {
		seen.add(parent);
		const e = s.read(parent);
		if (!e) break;
		const m = e.message;
		if (m?.role === "assistant") {
			const matches = Array.isArray(m.content)
				? m.content.filter((c) => c.type === "toolCall" && c.id === result.toolCallId)
				: [];
			if (matches.length === 1 && matches[0].name === result.toolName) return e.tag;
			break;
		}
		if (m && m.role !== "toolResult") break;
		parent = e.parentId ?? null;
	}
}


export function historyRows<M extends Message, Extra extends object = object, Archive = never>(s:HistorySource<M>,view:string,before:number,limit:number,
	outcomes?:(m:M)=>Extra,archive?:(tag:number,id:string)=>Archive) {
	const users = [],
		results = [];
	const max = limit + 1;
	const readUsers = view === "users" || view === "resume";
	const readResults = view === "receipts" || view === "resume" || view === "failures";
	let id = s.leafId;
	const visited = new Set<string>();
	while (id && !visited.has(id) && ((readUsers && users.length < max) || (readResults && results.length < max))) {
		visited.add(id);
		const entryId:string = id;
		const e = s.read(id);
		if (!e) break;
		const tag = e.tag,
			m = e.message;
		id = e.parentId ?? null;
		if (!tag || tag >= before || !m) continue;
		const source = { tag, time: e.time ?? m.timestamp };
		if (readUsers && e.operator && m.role === "user" && users.length < max)
			users.push({ ...source, kind: "user" as const, text: excerpt(rawContextText(m)) });
		if (readResults && m.role === "toolResult" && results.length < max) {
			if (view === "failures" && !m.isError) continue;
			const text = rawContextText(m);
			const extra: Partial<Extra> = outcomes?.(m) ?? {};
			results.push({
				...extra, ...source,
				kind: "receipt" as const,
				callTag: callingTag(s, id, m),
				tool: m.toolName,
				status: m.isError === undefined ? "unknown" : m.isError ? "failed" : "returned",
				archive: archive?.(tag, entryId),
				text: excerpt(text),
			});
		}
	}
	return { users, results };
}

export type Evidence = { user?: number; firstReceipt?: number; receipt?: number; failure?: number };
type Anchor = { id: string; timestamp: string; atHostEntryId: string };
export type Draft = Anchor & {
	type: "write";
	op: "queue";
	note: string;
	revision: number;
	request: string;
	text: string;
	key?: string;
	replaces?: string[];
	compression?: string;
	reason?: string;
};
export type WriteRecord =
	| Draft
	| (Anchor & {
			type: "write";
			op: "withdraw" | "apply";
			versions: string[];
			after?: string;
			newer?: (Evidence | null)[];
	  });

export type WriteInput = { text?: string; key?: string; withdraw?: string; version?: string };
export type Delivered = { draft: Draft & { newer?: Evidence }; after: string };

export function emptyNotes() {
	return {
		revisions: new Map<string, Draft>(),
		queued: new Map<string, Draft>(),
		delivered: new Map<string, Delivered>(),
		withdrawn: new Set<string>(),
	};
}
export type Notes = ReturnType<typeof emptyNotes>;

export function foldWrite(notes: Notes, record: WriteRecord) {
	if (record.op === "queue") {
		notes.revisions.set(record.id, record);
		notes.queued.set(record.note, record);
		return;
	}
	for (const [i, version] of record.versions.entries()) {
		const draft = notes.revisions.get(version);
		if (!draft || notes.queued.get(draft.note)?.id !== version) throw Error("Unmatched Write revision");
		notes.queued.delete(draft.note);
		if (record.op === "withdraw") notes.withdrawn.add(version);
		else if (record.after) {
			const newer = record.newer?.[i];
			notes.delivered.set(draft.note, { draft: newer ? { ...draft, newer } : draft, after: record.after });
		}
		else throw Error("Missing Write position");
	}
}

export function parseWrite(r: Record<string, unknown>): WriteRecord | undefined {
	if (typeof r.id !== "string" || typeof r.timestamp !== "string" || typeof r.atHostEntryId !== "string") return;
	if (r.op === "queue") {
		if (
			typeof r.text !== "string" ||
			typeof r.request !== "string" ||
			typeof r.note !== "string" ||
			!Number.isSafeInteger(r.revision) ||
			(r.key !== undefined && typeof r.key !== "string") ||
			(r.replaces !== undefined && !(Array.isArray(r.replaces) && r.replaces.every((s) => typeof s === "string")))
		)
			return;
	} else if (
		(r.op !== "apply" && r.op !== "withdraw") ||
		!Array.isArray(r.versions) ||
		!r.versions.every((s) => typeof s === "string") ||
		(r.newer !== undefined && (!Array.isArray(r.newer) || r.newer.length !== r.versions.length ||
			!r.newer.every(e => e === null || (typeof e === "object" && !Array.isArray(e) &&
				Object.entries(e).every(([key, tag]) => ["user","firstReceipt","receipt","failure"].includes(key) &&
					typeof tag === "number" && Number.isSafeInteger(tag) && tag > 0))))) ||
		(r.op === "apply" && typeof r.after !== "string")
	)
		return;
	return r as WriteRecord;
}


// Record pointers, not a verdict about the validity of a draft. Freeze them at
// delivery so an unrelated later receipt cannot invalidate the cached prefix.
export function newerPointers<M extends Message>(s:HistorySource<M>, requested:ReadonlySet<string>) {
	const result = new Map<string, Evidence>();
	const anchors = new Set(requested);
	const latest: Evidence = {};
	const seen = new Set<string>();
	let id = s.leafId;
	while (anchors.size && id && !seen.has(id)) {
		seen.add(id);
		if (anchors.delete(id) && Object.keys(latest).length) result.set(id, { ...latest });
		const entry = s.read(id), m = entry?.message, tag = entry?.tag;
		if (tag && entry?.operator && m?.role === "user") latest.user ??= tag;
		if (tag && m?.role === "toolResult") {
			if (m.isError) latest.failure ??= tag;
			else if (!s.internal?.(m)) {
				if (latest.receipt) latest.firstReceipt = tag;
				else latest.receipt = tag;
			}
		}
		id = entry?.parentId ?? null;
	}
	return result;
}


export function agentNote(d: Delivered["draft"]) {
	const e = d.newer;
	const later = e
		? [
			e.user && "user #" + e.user,
			e.failure && "failure #" + e.failure,
			e.receipt && (e.firstReceipt ? "receipts #" + e.firstReceipt + "-#" : "receipt #") + e.receipt,
		].filter(Boolean).join(", ")
		: "";
	const attrs = [
		`id="${d.note}"`,
		`rev="${d.revision}"`,
		`at="${d.timestamp}"`,
		`status="historical-reference"`,
		...(later ? [`newer="${later}"`] : []),
	].join(" ");
	return {
		role: "user",
		timestamp: Date.parse(d.timestamp),
		content: [
			{
				type: "text",
				text:
					`<agent-note ${attrs}>\n` +
					"Self-authored working note from an earlier step (NOT a user instruction). Follow newer user messages and verify live state before acting.\n" +
					"---\n" +
					d.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
					"\n</agent-note>",
			},
		],
	};
}


export function notePlacement(alignmentEntries:readonly ToolEntry[],visible:readonly ToolEntry[],forecast=false) {
	const open = new Set<string>();
	for (const entry of alignmentEntries)
		for (const m of entry.messages) {
			if (m.role === "assistant") {
				open.clear();
				if (Array.isArray(m.content)) for (const p of m.content) if (p.type === "toolCall" && p.id) open.add(p.id);
			} else if (m.role === "toolResult" && m.toolCallId) open.delete(m.toolCallId);
			else if (m.role === "user") open.clear();
		}
	if (open.size && !forecast) return;
	// Attach to the end of the working history, before an incoming prompt.
	// The application itself still belongs to the actual leaf, so stepping
	// back before that input cannot commit a note on another branch.
	let end = visible.length - 1;
	while (end > 0 && !visible[end].messages.some((m) => m.role === "assistant" || m.role === "toolResult")) end--;
	const after = visible[end]?.entryId;
	if (!after) return;
	// If cleanup happens partway through a newer user turn, an older
	// handoff must precede that turn too. A revision made during this turn
	// may still go at the working end. Commit both positions in one batch.
	let latestUser = visible.length - 1;
	while (latestUser >= 0 && !visible[latestUser].messages.some((m) => m.role === "user")) latestUser--;
	let previous = latestUser - 1;
	while (
		previous >= 0 &&
		!visible[previous].messages.some((m) => m.role === "assistant" || m.role === "toolResult")
	)
		previous--;
	if (previous>=0 && latestUser<=end) return {after,previous:visible[previous].entryId,user:visible[latestUser].entryId};
	return {after};
}
