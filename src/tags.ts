/**
 * Tag syntax shared by `/ctx-reduce` and the model-side reduce tool.
 *
 * Two numbering spaces:
 *   `#N`              raw message blocks, N = host entry ordinal (see entries.ts)
 *   `Compaction:N`    finished compaction blocks, N = blockId
 *
 * Ranges expand over the numbering space (`3-5` = 3,4,5); a compaction block is
 * an atomic unit and has no in-text range. See docs/ctx-runtime-model.md.
 */

export type TagTarget =
	| { kind: "message"; ordinal: number }
	| { kind: "block"; blockId: number };

export type ParsedTags = {
	targets: TagTarget[];
	/** Input fragments that could not be parsed. */
	invalid: string[];
};

const COMPACTION_PREFIX = "compaction:";

function parseSpace(
	space: "message" | "block",
	range: { from: number; to: number },
	targets: TagTarget[],
): void {
	for (let value = range.from; value <= range.to; value += 1) {
		if (!Number.isSafeInteger(value)) return;
		if (space === "message") targets.push({ kind: "message", ordinal: value });
		else targets.push({ kind: "block", blockId: value });
	}
}

function parseFragment(fragment: string, targets: TagTarget[]): boolean {
	const trimmed = fragment.trim();
	if (!trimmed) return false;

	let space: "message" | "block" = "message";
	let body = trimmed;
	const lower = trimmed.toLowerCase();
	if (lower.startsWith(COMPACTION_PREFIX)) {
		space = "block";
		body = trimmed.slice(COMPACTION_PREFIX.length).trim();
	} else if (trimmed.startsWith("#")) {
		body = trimmed.slice(1).trim();
	}
	if (!body) return false;

	const rangeMatch = /^(\d+)\s*(?:-|\.\.)\s*(\d+)$/.exec(body);
	if (rangeMatch) {
		const from = Number(rangeMatch[1]);
		const to = Number(rangeMatch[2]);
		if (from > to) return false;
		if (to - from > 10000) return false;
		parseSpace(space, { from, to }, targets);
		return true;
	}
	const single = /^(\d+)$/.exec(body);
	if (!single) return false;
	const value = Number(single[1]);
	parseSpace(space, { from: value, to: value }, targets);
	return true;
}

/**
 * Parses a comma/space separated tag list. Fragments are separated by commas,
 * semicolons or whitespace so both `/ctx-reduce 3-5,8` and `3 5 Compaction:2`
 * work. Duplicates collapse; ordering follows first appearance.
 */
export function parseTags(input: string): ParsedTags {
	const targets: TagTarget[] = [];
	const invalid: string[] = [];
	const seen = new Set<string>();
	const fragments = input
		.trim()
		.split(/[\s,;]+/)
		.filter((fragment) => fragment.length > 0);

	for (const fragment of fragments) {
		const parsed: TagTarget[] = [];
		if (!parseFragment(fragment, parsed)) {
			invalid.push(fragment);
			continue;
		}
		for (const target of parsed) {
			const key = formatTarget(target);
			if (seen.has(key)) continue;
			seen.add(key);
			targets.push(target);
		}
	}
	return { targets, invalid };
}

export function formatTarget(target: TagTarget): string {
	return target.kind === "message"
		? `#${target.ordinal}`
		: `Compaction:${target.blockId}`;
}
