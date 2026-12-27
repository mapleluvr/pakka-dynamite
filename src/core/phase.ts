import { spentCallRanges, toolGroups, type ToolEntry } from "./step-feedback.ts";

type Marks = Parameters<typeof spentCallRanges>[1];
export type PhaseBlock = {
	/** Actual replacement coverage, excluding any retained inputs. */
	originalBlockIds: string[];
	blockId: number;
	pendingChange?: string;
};

export type PhaseInput<E extends ToolEntry> = {
	visible: readonly E[];
	alignmentEntries: readonly ToolEntry[];
	protectedIds: ReadonlySet<string>;
	/** Only current, verified blocks and competing pending changes. */
	blocks: readonly PhaseBlock[];
	pending: Marks;
	applied: Marks;
	/** Explicit messages can intentionally subsume custom inputs. */
	explicitMessages: ReadonlySet<string>;
	explicitBlockByEntry: ReadonlyMap<string, number>;
	pendingIds: ReadonlySet<string>;
	/** Restore residuals only on hosts with an atomic retire + restore operation. */
	partial: "restore" | "reject";
	isControl?: (entry: E) => boolean;
	/** The adapter recognizes its own tool catalogue. Core owns the complete-group proof. */
	isHousekeepingCall?: (call: { id?: string; name?: string; arguments?: unknown }, receipt: E) => boolean;
};

/** Called only for unique native groups with all results matched, possibly in
 * reverse order. Errors, substantive prose and attachments stay reviewable. */
function housekeeping<E extends ToolEntry>(members: readonly E[], accept: PhaseInput<E>["isHousekeepingCall"]) {
	if (!accept) return false;
	const parts = members[0].messages[0].content;
	if (!Array.isArray(parts)) return false;
	const results = new Map<string, E>();
	for (const entry of members.slice(1)) {
		const m = entry.messages[0];
		if (m.isError !== false || !m.toolCallId || !(typeof m.content === "string" ||
			(Array.isArray(m.content) && m.content.every(p => p.type === "text" && typeof p.text === "string"))))
			return false;
		results.set(m.toolCallId, entry);
	}
	for (const p of parts) {
		if (p.type === "thinking" || (p.type === "text" && typeof p.text === "string" && !p.text.trim())) continue;
		if (p.type !== "toolCall") return false;
		const receipt = results.get(p.id);
		if (!receipt || !accept(p, receipt)) return false;
	}
	return true;
}

/** Check the domain receipt too: a tool can return normally with a refusal.
 * Unknown, mixed and incomplete outcomes are still work for the reader. */
export function settledManagement(name: string | undefined, args: unknown, result: ToolEntry) {
	const content = result.messages[0]?.content;
	const raw = typeof content === "string" ? content :
		Array.isArray(content) && content.length === 1 ? content[0].text : undefined;
	if (typeof raw !== "string") return false;
	if (name === "ctx_reduce") {
		return /^(?:queued [1-9]\d* item\(s\): .+|nothing queued; already applied: .+)$/.test(raw) &&
			!/(?:rejected|unparsed|protected, waiting|arguments retained)/.test(raw);
	}
	if (name !== "ctx_compress" && name !== "ctx_write") return false;
	try {
		const r = JSON.parse(raw);
		if (!r || !["queued","applied"].includes(r.state) || !r.id || r.reason || r.rejected?.length) return false;
		if (name === "ctx_write") return typeof r.id === "string" && r.id.startsWith("Write:") && !!r.version;
		return r.id === (args as {id?:unknown})?.id && Number.isSafeInteger(r.blockId) && r.blockId > 0;
	} catch { return false; }
}

const MAX_TAG_SPAN = 10000;

export function isCollaboration(entry: ToolEntry) {
	return entry.messages.length > 0 && entry.messages.every(m => m.role === "custom");
}

function formatOrdinalRange(first: number, last: number) {
	if (first >= last) return "#" + first;
	const parts: string[] = [];
	for (let from = first; from <= last; from += MAX_TAG_SPAN + 1) {
		const to = Math.min(last, from + MAX_TAG_SPAN);
		parts.push(from === to ? "#" + from : "#" + from + "-" + to);
	}
	return parts.join(",");
}

function entryTagsSummary(entries: readonly ToolEntry[], activeBlockByEntry: ReadonlyMap<string, PhaseBlock>) {
	const labels: string[] = [];
	const seenBlocks = new Set<number>();
	const seenKinds = new Set<string>();
	const addKind = (k: string) => { if (seenKinds.size < 3 && !seenKinds.has(k)) seenKinds.add(k); };
	const plainOrdinals: number[] = [];
	for (const e of entries) {
		const b = activeBlockByEntry.get(e.entryId);
		if (b) {
			if (!seenBlocks.has(b.blockId)) {
				seenBlocks.add(b.blockId);
				labels.push("Compaction:" + b.blockId);
			}
			continue;
		}
		if (e.ordinal !== undefined) plainOrdinals.push(e.ordinal);
		for (const m of e.messages) {
			if (m.role === "assistant" && Array.isArray(m.content)) {
				const calls = m.content.filter((p) => p.type === "toolCall" && typeof p.name === "string");
				if (calls.length) for (const c of calls) addKind(c.name!);
				else addKind("assistant");
			} else if (m.role === "toolResult") {
				addKind(m.toolName || "toolResult");
			} else if (m.role === "custom") {
				addKind("custom");
			} else {
				addKind(m.role);
			}
		}
	}
	if (plainOrdinals.length) {
		const first = plainOrdinals[0], last = plainOrdinals.at(-1)!;
		const span = first === last ? "#" + first : "#" + first + "-" + last;
		labels.push(seenKinds.size ? `${span} (${[...seenKinds].join(", ")})` : span);
	}
	return labels.join(", ") || `${entries.length} entries`;
}

/** Plan only. Resolve host handles, source versions and reduction proofs before entry;
 * revalidate the resulting span and caller authority at adoption. */
export function planPhase<E extends ToolEntry>(input: PhaseInput<E>) {
	const { visible, explicitMessages, explicitBlockByEntry, pendingIds } = input;
	const selected = new Set([...explicitMessages, ...explicitBlockByEntry.keys()]);
	const replaces = new Set(explicitBlockByEntry.values());
	const residual = new Set<string>();
	if (!selected.size) throw Error("Unavailable source in current range");
	const start = visible.findIndex(e => selected.has(e.entryId));
	let stop = visible.length - 1;
	while (stop >= 0 && !selected.has(visible[stop].entryId)) stop--;
	if (start < 0 || stop < start) throw Error("Unavailable source in current range");
	const ordered = visible.slice(start, stop + 1);
	const orderedIds = new Set(ordered.map((e) => e.entryId));

	const appliedReducedBlocks = new Set(
		input.applied.flatMap((t) => (t.kind === "block" ? [t.blockId] : [])),
	);
	const pendingReducedBlocks = new Set(
		input.pending.flatMap((t) => (t.kind === "block" ? [t.blockId] : [])),
	);
	const reducedMessageIds = new Set(
		input.applied.flatMap((t) => (t.kind === "message" ? [t.entryId] : [])),
	);
	const activeBlockByEntry = new Map<string, PhaseBlock>();
	for (const b of input.blocks) {
		if (appliedReducedBlocks.has(b.blockId) && !pendingReducedBlocks.has(b.blockId)) continue;
		for (const id of b.originalBlockIds) activeBlockByEntry.set(id, b);
	}

	// An old span may contain retained inputs that have since acquired
	// independent summaries. A block handle never selects those summaries.
	for (const [id, blockId] of explicitBlockByEntry) {
		const owner = activeBlockByEntry.get(id);
		if (owner && owner.blockId !== blockId && !replaces.has(owner.blockId) && !explicitMessages.has(id))
			throw Error("Select a contiguous current range: retained input now belongs to Compaction:" +
				owner.blockId + "; include it explicitly or keep separate summaries");
	}

	// When consolidating summaries, safely cross preserved user/custom inputs and
	// auto-absorb invisible or already-settled housekeeping gaps so routine
	// phase merges do not deadlock on bookkeeping or hidden deletions.
	const autoAbsorb = new Set<string>();
	const preservedGaps = new Set<string>();
	if (replaces.size) {
		for (const b of input.blocks) {
			if (b.pendingChange || !appliedReducedBlocks.has(b.blockId) || pendingReducedBlocks.has(b.blockId)) continue;
			if (b.originalBlockIds.every((id) => orderedIds.has(id) && !selected.has(id))) {
				for (const id of b.originalBlockIds) autoAbsorb.add(id);
			}
		}
		// All marks alone are insufficient: errors, changed evidence and
		// incomplete groups can keep the original call live in projection.
		const folded = new Set(spentCallRanges(input.alignmentEntries, input.applied,
			input.protectedIds, new Set(activeBlockByEntry.keys())).flatMap(r => r.sourceEntryIds));
		const groupMembers = new Set<string>();
		for (const group of toolGroups(visible)) {
			const members = visible.slice(group.start, group.start + 1 + group.order.length);
			for (const member of members) groupMembers.add(member.entryId);
			if (!members.every((m) => orderedIds.has(m.entryId) && !selected.has(m.entryId) && !activeBlockByEntry.has(m.entryId)))
				continue;
			if (members.every((m) => folded.has(m.entryId)) || housekeeping(members, input.isHousekeepingCall)) {
				for (const member of members) autoAbsorb.add(member.entryId);
			}
		}
		for (const e of ordered) {
			if (selected.has(e.entryId) || autoAbsorb.has(e.entryId)) continue;
			if (e.boundary || activeBlockByEntry.has(e.entryId)) continue;
			if (e.messages.length && e.messages.every((m) => m.role === "user")) {
				preservedGaps.add(e.entryId);
				continue;
			}
			if (input.isControl?.(e)) {
				autoAbsorb.add(e.entryId);
				continue;
			}
			if (isCollaboration(e)) {
				if (reducedMessageIds.has(e.entryId)) autoAbsorb.add(e.entryId);
				else preservedGaps.add(e.entryId);
				continue;
			}
			if (!groupMembers.has(e.entryId) && reducedMessageIds.has(e.entryId) &&
				!e.messages.some(m => m.role === "toolResult" || (m.role === "assistant" &&
					Array.isArray(m.content) && m.content.some(p => p.type === "toolCall")))) {
				autoAbsorb.add(e.entryId);
			}
		}
	}

	const gaps: { start: number; end: number; entries: E[] }[] = [];
	for (let i = 0; i < ordered.length; i++) {
		const e = ordered[i];
		if (selected.has(e.entryId) || autoAbsorb.has(e.entryId) || preservedGaps.has(e.entryId)) continue;
		const last = gaps.at(-1);
		if (last && last.end === i - 1) {
			last.end = i;
			last.entries.push(e);
		} else {
			gaps.push({ start: i, end: i, entries: [e] });
		}
	}
	if (gaps.length) {
		const anchor = (startIdx: number, step: -1 | 1) => {
			for (let i = startIdx; i >= 0 && i < ordered.length; i += step) {
				const e = ordered[i];
				if (!selected.has(e.entryId)) continue;
				const blockId = explicitBlockByEntry.get(e.entryId);
				const ord = e.ordinal !== undefined ? "#" + e.ordinal : e.entryId;
				return blockId !== undefined ? `Compaction:${blockId} (${ord})` : ord;
			}
			return "";
		};
		const boundaryGap = gaps.find((g) => g.entries.some((e) => e.boundary));
		if (boundaryGap) {
			const left = anchor(boundaryGap.start - 1, -1);
			const right = anchor(boundaryGap.end + 1, 1);
			const between = left && right ? ` between ${left} and ${right}` : "";
			throw Error(`Select a contiguous current range: host summary boundary${between}; split into separate merges`);
		}
		const total = gaps.reduce((sum, g) => sum + g.entries.length, 0);
		const shown = gaps.slice(0, 4).map((g) => {
			const left = anchor(g.start - 1, -1);
			const right = anchor(g.end + 1, 1);
			const loc = left && right ? `${left}..${right} has ` : "";
			return loc + entryTagsSummary(g.entries, activeBlockByEntry);
		});
		const extra = gaps.length > 4 ? ` (+${gaps.length - 4} more)` : "";
		const firstOrd = ordered.find((e) => e.ordinal !== undefined)?.ordinal;
		const lastOrd = [...ordered].reverse().find((e) => e.ordinal !== undefined)?.ordinal;
		const fullSpan = firstOrd !== undefined && lastOrd !== undefined ? formatOrdinalRange(firstOrd, lastOrd) : undefined;
		const guidance = fullSpan
			? replaces.size
				? ` Inspect and include them with tags "${fullSpan}", or merge each contiguous run separately.`
				: ` Use tags "${fullSpan}" to cover the full span, or summarize each run separately.`
			: "";
		throw Error(`Select a contiguous current range: ${gaps.length} gap(s) (${total} entries): ${shown.join("; ")}${extra}.${guidance}`);
	}
	for (const id of autoAbsorb) selected.add(id);
	for (const id of preservedGaps) selected.add(id);
	if (ordered.length !== selected.size) throw Error("Unavailable source in current range");
	if (ordered.some(e => pendingIds.has(e.entryId)))
		throw Error("Apply the pending Pair before summarizing this phase");
	const inherited = new Set<string>();
	for (const b of input.blocks) {
		if (!b.originalBlockIds.some(id => selected.has(id))) continue;
		if (b.pendingChange) throw Error("Range overlaps pending change " + b.pendingChange);
		if (pendingReducedBlocks.has(b.blockId) ||
			(input.partial === "reject" && !b.originalBlockIds.every(id => selected.has(id))))
			throw Error("Range overlaps Compaction:" + b.blockId + "; include the entire settled block");
		replaces.add(b.blockId);
		for (const id of b.originalBlockIds) {
			if (selected.has(id)) inherited.add(id);
			else residual.add(id);
		}
	}
	const users: string[] = [], custom: string[] = [], retained: string[] = [], ids: string[] = [];
	for (const e of ordered) {
		// Never revive raw inputs already hidden by a previous replacement.
		const id = e.entryId;
		if (!inherited.has(id) && e.messages.some(m => m.role === "user")) {
			users.push(id);
			retained.push(id);
		} else if (!inherited.has(id) && !explicitMessages.has(id) && !autoAbsorb.has(id) && isCollaboration(e)) {
			custom.push(id);
			retained.push(id);
		} else ids.push(id);
	}
	return { ordered, selected, ids, retained, users, custom, replaces, residual };
}
