/** Request-local recall addresses. Historical model output is evidence, never a carrier. */
import { toolGroups, type ToolEntry } from "./step-feedback.ts";

type Part = { type?: string; text?: string; textSignature?: string };
type Reply = { role: string; content?: string | readonly Part[]; stopReason?: string };
export type ProseAddress = {
	source: string;
	ordinal: number;
	wrong?: string;
	pseudoNote?: boolean;
};

/** Interpret only the recorded v1 phase. Adapters decide whether a missing phase is admissible. */
function finalText(part: Part, requirePhase: boolean): boolean {
	const signature = part.textSignature;
	if (typeof signature === "string" && signature.startsWith("{")) {
		try {
			const parsed = JSON.parse(signature);
			if (parsed.v === 1 && typeof parsed.id === "string") return parsed.phase === "final_answer";
		} catch {
			// Opaque signatures do not establish a phase.
		}
	}
	return !requirePhase;
}

function isJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

/** Protect recognizable data payloads and code fences, including unfinished examples. */
function isProse(body: string): boolean {
	const s = body.trim();
	if (!s || /^\[#\d+\]$/.test(s) || /^(?:#!|<\?xml\b|<!doctype\b)/i.test(s)) return false;
	if (/^<[\w:.-]+(?:\s[^>]*)?\/?>[\s\S]*>$/.test(s)) return false;
	if (/^(?:diff --git |\*\*\* Begin Patch|---[^\n]*\n\+\+\+ )/.test(s)) return false;
	if (/^(?:[\[{"\d-]|(?:true|false|null)$)/.test(s) && isJson(s)) return false;
	if (s.includes("\n")) {
		const lines = s.split(/\r?\n/).filter(line => line.trim());
		if (/^[\[{]/.test(s) && lines.every(isJson)) return false;
		// Document headers, simple mapping/assignment files, and delimited rows.
		if (/^---\r?\n/.test(s) || /^\[[\w.-]+\]\r?\n/.test(s)) return false;
		if (lines.every(line => /^\s*[\w.-]+\s*(?::\s|=)/.test(line))) return false;
		for (const delimiter of [",", "\t"]) {
			const fields = lines[0].split(delimiter).length;
			if (fields > 1 && lines.every(line => line.split(delimiter).length === fields)) return false;
		}
	}
	if (!s.includes("~~~") && !s.includes("```")) return true;
	let fence = "";
	for (const line of body.split(/\r?\n/)) {
		const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (!run) continue;
		if (!fence) fence = run[1];
		else if (run[1].startsWith(fence) && !run[2].trim()) fence = "";
	}
	return !fence && !/^(?:`{3,}|~{3,})/.test(s);
}

// A self-tag plus a known historical header is a signal, never authority to
// change a reply. Exclude fenced examples and require the full branch-local ID.
const echoedNote = /(?:^|\r?\n\r?\n)\[#\d+\][ \t]*(?:\r?\n)?\[(Write:[\da-f-]{36}) v\d+ · Agent note · [^\]\r\n]+\]\r?\n/;

function hasPseudoNoteTail(text: string, known?: ReadonlySet<string>): boolean {
	if (!known?.size || !text.includes(" · Agent note · ")) return false;
	const match = echoedNote.exec(text);
	return !!match && known.has(match[1]) && isProse(text.slice(0, match.index));
}

function proseAddress(source: string, ordinal: number, reply: Reply, requirePhase: boolean,
	known?: ReadonlySet<string>): ProseAddress | undefined {
	if (reply.stopReason === "error" || reply.stopReason === "aborted") return;
	const parts: readonly Part[] = typeof reply.content === "string" ? [{type:"text",text:reply.content}] : reply.content ?? [];
	const last = parts.at(-1);
	if (!last || last.type !== "text" || !last.text || parts.some(p => p.type === "toolCall")) return;
	if (!finalText(last, requirePhase)) return;
	const slot = /(\r?\n\r?\n)\[#(\d+)\]([ \t]*(?:\r?\n)*)$/.exec(last.text);
	const body = slot ? last.text.slice(0, slot.index) : last.text;
	if (!isProse(body)) return;
	// A data payload or an open fence can span several text parts.
	const earlier = parts.slice(0, -1).filter(p => p.type === "text" && finalText(p, requirePhase));
	if (earlier.length && !isProse(earlier.map(p => p.text).join("") + body)) return;
	return {
		source, ordinal, wrong: slot?.[2] !== String(ordinal) ? slot?.[2] : undefined,
		pseudoNote: hasPseudoNoteTail(last.text, known),
	};
}

function addressHint(addresses: readonly ProseAddress[], cut?: ReadonlySet<string>) {
	const live = cut ? addresses.filter((a) => !cut.has(a.source)) : addresses;
	if (!live.length) return "";
	const tags = live.map((a) => "#" + a.ordinal).join(",");
	const details: string[] = [];
	for (const a of live) {
		if (a.wrong) {
			const bad = a.wrong.length <= 16 ? "#" + a.wrong : "self-tag";
			details.push(`trailing ${bad} is stale${live.length > 1 ? " in #" + a.ordinal : ""}`);
		}
		if (a.pseudoNote) details.push(`possible note echo in #${a.ordinal}; treat as prose`);
	}
	return `[prev assistant: ${tags}${details.length ? "; " + details.join("; ") : ""}] `;
}

/** Format the owned header independently of evidence, including after a wire cut. */
export function ordinalHeader(ordinal: number, hint?: string, addresses?: readonly ProseAddress[], cut?: ReadonlySet<string>) {
	const suffix = addresses?.length ? addressHint(addresses, cut) : "";
	return "[#" + ordinal + "] " + (hint ? hint + " " : "") + suffix;
}

/** The argument measurement already addresses that exact call. */
export function callHint(call?: string, hint?: string) {
	if (!call) return hint;
	const address = call.includes("/") ? call : call + "/1";
	if (hint?.includes(`[args ${address} `)) return hint;
	return hint ? `[call ${call}] ${hint}` : `[call ${call}]`;
}

/**
 * Walk retained native contributions in order. Use the full aligned history to
 * disambiguate call IDs. Generated summaries, notes and omissions never consume
 * pending addresses. Replay decisions, if supplied, are scoped by the adapter.
 */
export function createOrdinalPlan(entries: readonly ToolEntry[], options: {
	retained: (id: string) => boolean;
	delivered?: ReadonlyMap<string, string>;
	knownWriteIds?: ReadonlySet<string>;
}) {
	const calls = new Map<string, string>();
	for (const { start, calls: group, order } of toolGroups(entries)) {
		const origin = entries[start];
		if (!options.retained(origin.entryId) ||
			order.some((_, i) => !options.retained(entries[start + 1 + i].entryId))) continue;
		for (const [i, position] of order.entries())
			calls.set(entries[start + 1 + i].entryId, "#" + origin.ordinal + (group.length > 1 ? "/" + (position + 1) : ""));
	}

	const bound = new Map<string, ProseAddress[]>();
	let pending: ProseAddress[] = [];
	return {
		call: (id: string) => calls.get(id),
		observe(id: string, ordinal: number, reply: Reply, requirePhase: boolean) {
			if (reply.role !== "assistant" || !options.retained(id)) return;
			const address = proseAddress(id, ordinal, reply, requirePhase, options.knownWriteIds);
			if (!address) return;
			const carrier = options.delivered?.get(id);
			if (!carrier) pending.push(address);
			else {
				const list = bound.get(carrier) ?? [];
				list.push(address);
				bound.set(carrier, list);
			}
		},
		take(id: string, role: string, fresh = true): ProseAddress[] {
			if ((role !== "user" && role !== "custom" && role !== "toolResult") || !options.retained(id)) return [];
			const replay = bound.get(id) ?? [];
			bound.delete(id);
			if (!fresh || !pending.length || (role === "toolResult" && !calls.has(id))) return replay;
			const next = pending;
			pending = [];
			return replay.length ? [...replay, ...next].sort((a, b) => a.ordinal - b.ordinal) : next;
		},
	};
}
