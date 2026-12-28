/** Count only dimensions enabled by the host on this exact route. */
export const axes = ["assistantTurns", "messages", "toolCalls", "requestBytes"] as const;
export type CapacityLimits = Partial<Record<typeof axes[number], number>>;
const count = (v: number | undefined): v is number => Number.isSafeInteger(v) && v! >= 0;

export function reviewLimits(limits: CapacityLimits, measured: CapacityLimits) {
	return axes.flatMap(axis => {
		const limit = limits[axis];
		if (limit === undefined) return [];
		const used = measured[axis];
		const status = !count(used) || !count(limit) || !limit ? "unknown" :
			used > limit ? "over" : used >= limit * 0.8 ? "near" : "ok";
		return [{axis, used, limit, status}];
	});
}

export type CapacityFacts = {
	total: number;
	lowerBound: number;
	limit?: number;
	target?: number;
	managed: boolean;
	authorized?: boolean;
	ready?: boolean;
	force?: boolean;
};

/** This decision never grants authority. Apply at most one ready plan and
 * remeasure. Only the host can supply an explicit takeover or a hard limit. */
export function planCapacity(f: CapacityFacts) {
	const limit = f.limit ?? Infinity;
	const target = Math.min(f.target ?? limit, limit);
	const action = !count(f.total) || !count(f.lowerBound) || f.lowerBound > f.total ||
		(f.limit !== undefined && (!count(f.limit) || !limit)) ||
		(f.target !== undefined && !count(f.target)) ? "unknown" :
		f.ready && (f.force || f.total > limit || f.total >= target) ? "apply" :
		f.total <= (f.authorized ? target : limit) ? "send" :
		!f.managed && !f.authorized ? "takeover" :
		f.lowerBound <= limit && !f.authorized ? "uncertain" : "cut";
	return { action, target, limit } as const;
}

/** Additive wire weights. Host supplies whole, recoverable units and
 * verifies the rebuilt request (markers and protocol deltas included). */
export function cutPrefix<T extends {fixed?: boolean}>(units: readonly T[], total: number,
	target: number, weight: (unit:T)=>number) {
	const selected: T[] = [];
	for (const unit of units) {
		if (total <= target) break;
		if (unit.fixed) continue;
		const size = weight(unit);
		if (size > 0) {
			selected.push(unit);
			total -= size;
		}
	}
	return selected;
}

/** For a host that can only price complete encodings. Prefer the shortest
 * prefix at target; accept a measured fallback below the hard limit.
 * A failed probe invalidates the whole search, including earlier results. */
export async function searchCut<T extends {tokens:number}>(size:number, limit:number, target:number,
	probe:(n:number)=>Promise<T|undefined>|undefined): Promise<T | null | undefined> {
	let best:T|null=null;
	let lo=1, hi=size;
	while (lo<=hi) {
		const n=Math.floor((lo+hi)/2);
		const trial=await probe(n);
		if (!trial || !count(trial.tokens)) return;
		if (trial.tokens<=limit && (!best || trial.tokens<=target || trial.tokens<best.tokens)) best=trial;
		if (trial.tokens>target) lo=n+1;
		else hi=n-1;
	}
	return best;
}

/** The stable archive frontier advances in batches on the original branch.
 * The recent native floor also applies independently to the current projection. */
export function foldFrontier(source:number, projected:number, limit:number, keep=24, batch=12) {
	const trigger=Math.ceil(limit*0.8);
	if (source<trigger || projected<=keep || source<=keep) return;
	return { batch, keep, boundary:source-keep-(source-trigger)%batch, pressure:Math.ceil(limit*0.9) };
}
