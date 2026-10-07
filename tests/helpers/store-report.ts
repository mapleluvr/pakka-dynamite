import { foldRecords, readRecords, totalUsage, modelTimeline, type RunRecord } from "./fs-store.ts";
/** Reason recorded by one run that did not produce a block. */
function runFailureDetail(run: RunRecord): string | undefined {
	if (run.outcome === "failed") return run.error;
	if (run.outcome === "rejected") return run.reason;
	return undefined;
}

/** Reason recorded by the newest run that did not produce a block. */
function lastFailure(runs: readonly RunRecord[]): string | undefined {
	for (let index = runs.length - 1; index >= 0; index--) {
		const run = runs[index];
		const detail = runFailureDetail(run);
		if (detail)
			return `${detail} (steps ${run.stepRange.from}-${run.stepRange.to})`;
	}
	return undefined;
}

/** "t1-2 model · t3-3 other (1 not accepted)" — empty when nothing ran yet. */
function formatTimeline(runs: readonly RunRecord[]): string {
	const stretches = modelTimeline(runs).map(
		(stretch) =>
			`t${stretch.from}-${stretch.to} ${stretch.model}${stretch.failures > 0 ? ` (${stretch.failures} not accepted)` : ""}`,
	);
	return stretches.length > 0 ? stretches.join(" · ") : "none yet";
}

/** Store-only view, used for foreign sessions. */
export function describeStore(path: string): string {
	const state = foldRecords(readRecords(path), null);
	const committed = [...state.committedBlockIds].sort((a, b) => a - b);
	const uncommitted = [...state.blocks.keys()]
		.filter((id) => !state.committedBlockIds.has(id))
		.sort((a, b) => a - b);
	const usage = totalUsage(state.runs);
	const list = (ids: number[]) => (ids.length > 0 ? ` (${ids.join(",")})` : "");
	const lines: string[] = [];

	lines.push(`store ${path}`);
	lines.push("scope: every branch in this file (no live leaf view)");
	lines.push(
		`blocks: committed ${committed.length}${list(committed)} · uncommitted ${uncommitted.length}${list(uncommitted)}`,
	);
	lines.push(
		`queue ${state.pending.length} item(s) · applied ${state.applied.length}`,
	);
	lines.push(
		`compressed through step ${state.cursor?.compressedThroughStep ?? 0}${state.cursor?.lastTrigger ? ` · last trigger ${state.cursor.lastTrigger.cause}` : ""}`,
	);
	lines.push(`models: ${formatTimeline(state.runs)}`);
	const failure = lastFailure(state.runs);
	if (failure) lines.push(`last failure: ${failure}`);
	lines.push(
		`ledger: ${state.runs.length} run(s) · input ${usage.input} · output ${usage.output} · cacheRead ${usage.cacheRead} · cacheWrite ${usage.cacheWrite}`,
	);
	return lines.join("\n");
}
