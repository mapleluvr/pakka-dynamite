/** Request-boundary policy. Inputs are observations, never authority to mutate a host. */
import { createHash } from "node:crypto";

export type PressureReview = {
  target: number;
  projected: number;
  steps: number;
  scheduled: number;
  minimum: number;
  recommended: number;
};

const valid = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0;

/** Optional cleanup intent. The host supplies its effective trigger and
 * actual net projection; this does not grant permission to apply changes. */
export type CleanupRange = {
  trigger: number;
  goal: number;
  headroom: number;
  prepare: number;
  critical: number;
};

export function cleanupRange(trigger?: number, goalPercent?: number): CleanupRange | undefined {
  if (!valid(trigger) || trigger < 3) return;
  if (goalPercent !== undefined && (!valid(goalPercent) || goalPercent < 1 || goalPercent >= 100)) return;
  const goal = goalPercent === undefined
    ? trigger - Math.max(Math.ceil(trigger / 4), Math.min(125000, Math.floor(trigger * 0.4)))
    : Math.floor(trigger * goalPercent / 100);
  if (!goal || goal >= trigger) return;
  const headroom = trigger - goal;
  // Leave time to review before application. Bound the lead on small working ranges.
  const prepare = trigger - Math.min(34000, Math.floor(headroom * 0.34));
  const critical = trigger - Math.min(18000, Math.floor(headroom * 0.18));
  return { trigger, goal, headroom, prepare, critical };
}

export type CleanupReview = CleanupRange & {
  phase: "normal" | "prepare" | "critical";
  current: number;
  ready: number;
  remaining: number;
};

/** At the trigger (or now if already above it), assuming the ready batch is unchanged. */
export function cleanupReview(range: CleanupRange | undefined, current: number | undefined, ready: number): CleanupReview | undefined {
  if (!range || !valid(current) || !Number.isSafeInteger(ready)) return;
  const phase = current >= range.critical ? "critical" : current >= range.prepare ? "prepare" : "normal";
  const remaining = Math.max(0, Math.max(current, range.trigger) - range.goal - ready);
  if (!valid(remaining)) return;
  return { ...range, phase, current, ready, remaining };
}

const FORECAST_STEPS = 5;
const reliefMargin = (target: number) => Math.min(1024, Math.floor(target / 100));

/** Working preset: look five steps ahead; reserve a third of the target on a sweep. */
export function pressureFor(
  tokens: number | undefined,
  target: number | undefined,
  growth: number | undefined,
  scheduled: number,
): PressureReview | undefined {
  if (!valid(tokens) || !valid(target) || !target || !Number.isSafeInteger(scheduled)) return;
  const steps = valid(growth) && growth > 0 ? FORECAST_STEPS : 0;
  const projected = tokens + (steps && growth ? steps * growth : 0);
  const after = projected - scheduled;
  if (!valid(projected) || Math.max(projected, after) <= target) return;
  return {
    target,
    projected,
    steps,
    scheduled,
    minimum: Math.max(0, after - target),
    recommended: Math.max(0, after - Math.floor((target * 2) / 3)),
  };
}

export type ApplicationInput = {
  /** Session, navigation, effective route, loadout and policy. */
  scope: string;
  /** This request already loses its entire prefix independently of these edits. */
  prefixInvalidated?: boolean;
  path: readonly string[];
  /** Identity of the last successful primary Assistant, not the number of hook calls. */
  success?: string;
  /** Ordered per-message fingerprints, before any optional hints. */
  current: readonly string[];
  after: readonly string[];
  ready: readonly string[];
  tokens?: number;
  window?: number;
  /** Some hosts expose percentage alone; that can trigger application without a token gap. */
  percent?: number;
  threshold: { mode: "percentage"; percentage: number } | { mode: "tokens"; tokens: number };
  /** Explicit same-route, complete, single-request lower bound. Never used by Force. */
  provenInput?: number;
  /** A comparable increment supplied by the host, or a sample from the last two requests. */
  growth?: number;
  sample?: number;
  queueLimit: number;
  queued: number;
  net: number;
};

/** A viable pending batch. Only imminent asks for a target assessment.
 * Ready savings still count towards the current prompt until committed. */
export type TargetReview = {
  current: number;
  target: number;
  ceiling: number;
  ready: number;
  imminent: boolean;
};

export type ApplicationDecision = {
  apply: boolean;
  reason?: "urgent" | "pressure" | "ride" | "wait" | "volume";
  pressure?: PressureReview;
  targetReview?: TargetReview;
  earliestChange?: number;
  waited: number;
};

function firstDifference(a: readonly string[], b: readonly string[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? undefined : a.length;
}

// The next request may fit even when the five-step forecast still exceeds
// target. Near the line recover a small margin, scaled down for small windows.
function coversCurrentDemand(target: number, tokens: number, net: number, waited: number) {
  if (net <= 0) return false;
  const gap = tokens - target;
  if (gap >= 0) return net >= Math.min(gap, 2048);
  const margin = reliefMargin(target);
  return -gap < margin && net >= gap + margin && (net >= 2048 || waited >= 3);
}

// Look one ordinary request beyond the scheduler. Never hold a ready commit
// for a notification, or report the hypothetical savings as already scheduled.
function previewTarget(
  current: number, target: number, ceiling: number, window: number,
  ready: number, growth: number | undefined, waited: number, high: boolean,
): TargetReview | undefined {
  if (target >= ceiling || current >= ceiling || !valid(ready) || !ready) return;
  const increment = valid(growth) ? growth : 0;
  const next = current + increment;
  const forecast = next + FORECAST_STEPS * increment;
  if (forecast >= window * 0.9) return;
  // For unmeasured growth, use proximity alone. The outer band is twice
  // the existing near-target margin; it never advances the application clock.
  const approaching = increment > 0 ? forecast > target : target - current <= 2 * reliefMargin(target);
  const imminent = coversCurrentDemand(target, next, ready, waited + 1) || (high ? waited >= 2 : approaching);
  return { current, target, ceiling, ready, imminent };
}

/** One instance per conversation. Save only fingerprints and counters. */
export function createApplicationPlanner() {
  let prior:
    | {
        scope: string;
        path: readonly string[];
        success?: string;
        prefix: readonly string[];
        high: boolean;
        changed: boolean;
      }
    | undefined;
  let waits = new Map<string, number>(),
    floor = 0,
    trend: number[] = [];
  return (input: ApplicationInput): ApplicationDecision => {
    const { scope, path, success, current, after, ready, tokens, threshold, net } = input;
    const samePath = prior?.scope === scope && prior.path.every((id, i) => path[i] === id);
    if (!samePath) {
      prior = undefined;
      waits.clear();
      floor = 0;
      trend = [];
    }
    const advanced = prior !== undefined && !!success && success !== prior.success;
    const diff = prior && firstDifference(prior.prefix, current);
    const rewrite = prior && diff !== undefined && diff < prior.prefix.length ? diff : undefined;
    const earliestChange = firstDifference(current, after);
    // A usage delta spans the two preceding inputs. Drop the first sample after
    // a rewrite too, even when the new projection is now a stable prefix.
    if (rewrite !== undefined || (advanced && prior?.changed)) trend = [];
    else if (advanced) trend = valid(input.sample) ? [...trend.slice(-4), input.sample] : [];
    const growth =
      input.growth ??
      (trend.length >= 2 ? [...trend].sort((a, b) => a - b)[Math.floor((trend.length - 1) / 2)] : undefined);
    if (valid(input.provenInput)) floor = Math.max(floor, input.provenInput);
    // The observed floor can raise a declared window. By itself it says
    // nothing about when to warn, e.g. after the first 1k prompt.
    const window = valid(input.window) && input.window ? Math.max(floor, input.window) : 0;
    const ceiling = Math.floor(window * 0.8);
    const target =
      threshold.mode === "percentage"
        ? window
          ? Math.floor((window * Math.min(threshold.percentage, 80)) / 100)
          : undefined
        : Math.min(threshold.tokens, window ? ceiling : Infinity);
    const pressure = pressureFor(tokens, target, growth, 0);
    const knownTokens = valid(target) && target > 0 && valid(tokens);
    const knownPercent = !window && threshold.mode === "percentage" && Number.isFinite(input.percent);
    const high = !!pressure || (knownTokens && tokens >= target) ||
      (knownPercent && threshold.mode === "percentage" && input.percent! >= Math.min(80, threshold.percentage));
    const urgent = !!window && valid(tokens) && (pressure?.projected ?? tokens) >= window * 0.9;
    const next = new Map<string, number>();
    let waited = 0;
    for (const key of ready) {
      const age = (waits.get(key) ?? 0) + (advanced && waits.has(key) ? 1 : 0);
      next.set(key, age);
      waited = Math.max(waited, age);
    }
    // Wait and volume are fallbacks for missing occupancy, not expiry dates
    // for a warm prefix. Only an already affected suffix can ride for free.
    const ride = earliestChange !== undefined && net > 0 &&
      (input.prefixInvalidated === true || (advanced && rewrite !== undefined && earliestChange >= rewrite));
    const unknown = !knownTokens && !knownPercent;
    const relief = knownTokens && coversCurrentDemand(target, tokens, net, waited);
    let reason: ApplicationDecision["reason"];
    if (ready.length) {
      if (urgent) reason = "urgent";
      else if (relief || (high &&
        (!prior?.high || net >= Math.min(8192, input.queueLimit) || (pressure && net >= pressure.minimum))))
        reason = "pressure";
      else if (ride) reason = "ride";
      else if (unknown && (net >= input.queueLimit || input.queued >= input.queueLimit)) reason = "volume";
      else if ((high || unknown) && waited >= 3) reason = "wait";
    }
    waits = reason ? new Map() : next;
    const changed = rewrite !== undefined || (!!reason && earliestChange !== undefined);
    prior = {
      scope,
      path,
      success: success ?? prior?.success,
      prefix: reason ? after : current,
      high,
      changed: changed || (!advanced && !!prior?.changed),
    };
    if (changed) trend = [];
    return {
      apply: !!reason,
      reason,
      earliestChange,
      waited,
      pressure: pressureFor(tokens, target, growth, reason ? net : 0),
      targetReview: !reason && knownTokens && ready.length && earliestChange !== undefined
        ? previewTarget(tokens, target, ceiling, window, net, growth, waited, high)
        : undefined,
    };
  };
}

/** Only fingerprint model-facing fields. Timestamps, billing and plugin details are not cache evidence. */
function projectionKey(m: {
  role: string;
  content?: unknown;
  command?: unknown;
  output?: unknown;
  summary?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        m.role,
        m.content,
        m.command,
        m.output,
        m.summary,
        m.toolCallId,
        m.toolName,
        m.isError,
      ]),
    )
    .digest("hex");
}

type MaterialCounter<M> = {
  weight: (m: M) => number;
  materialText?: (m: M) => string;
  countText?: (text: string) => number | undefined;
};

/** One pair of projections, one route. A passive review gets its own empty cache. */
export function materialMeter<M extends {role:string}>(input: MaterialCounter<M>, prior?: ReadonlyMap<string, number>) {
  const weights = new Map<string, number>();
  const material = (messages: readonly M[]) => {
    const keys: string[] = [];
    const sizes = messages.map((message) => {
      const key = projectionKey(message);
      keys.push(key);
      const cached = weights.get(key) ?? prior?.get(key);
      if (cached !== undefined) {
        weights.set(key, cached);
        return cached;
      }
      let tokens: number | undefined;
      if (input.countText && input.materialText) {
        const text = input.materialText(message);
        if (text.length && text.length <= 262144) {
          try {
            tokens = input.countText(text);
          } catch {
            /* Fall back to the host weight. */
          }
        }
      }
      const n = valid(tokens) && tokens ? tokens : input.weight(message);
      weights.set(key, n);
      return n;
    });
    return { keys, sizes, total: sizes.reduce((a, b) => a + b, 0) };
  };
  return {material, weights};
}

/** Host-neutral adapter: no projection mutation, queue writes or auxiliary calls here. */
export function createRequestPlanner() {
  const decide = createApplicationPlanner();
  let observed:
    | {
        scope: string;
        path: string[];
        route?: string;
        success?: string;
        weights: Map<string, number>;
        committed?: { prefix: string[]; measured: number; estimate: number; window?: number };
      }
    | undefined;
  return <M extends { role: string }>(input: MaterialCounter<M> & {
    scope: string;
    /** Independent host evidence, e.g. transition to a different model on this path. */
    prefixInvalidated?: boolean;
    entries: readonly { entryId: string }[];
    evidence: { success?: string; route?: string; provenInput?: number; sample?: number };
    current: readonly M[];
    after: readonly M[];
    usage?: { tokens?: number; contextWindow?: number; percent?: number };
    /** True only if usage is the previous prompt, before the most recent Assistant and results. */
    promptOnly?: boolean;
    config: { threshold: ApplicationInput["threshold"]; queueThresholdTokens: number };
    blocks: readonly { blockId: number }[];
    targets: readonly ({ kind: "message"; entryId: string } | { kind: "block"; blockId: number })[];
    pairIds?: readonly string[];
    queued: number;
  }) => {
    const { current, after, usage, config, evidence } = input;
    const scope = createHash("sha256")
      .update(JSON.stringify([input.scope, config.threshold, config.queueThresholdTokens]))
      .digest("hex");
    const {weights, material} = materialMeter(input, scope === observed?.scope ? observed.weights : undefined);
    const before = material(current);
    const candidate = current === after ? before : material(after);
    const resident = before.total;
    const net = resident - candidate.total;
    const measured = valid(usage?.tokens)
      ? usage.tokens
      : usage?.percent !== undefined && Number.isFinite(usage.percent) && valid(usage.contextWindow)
        ? Math.round((usage.percent * usage.contextWindow) / 100)
        : undefined;
    let tokens = measured;
    if (tokens !== undefined && input.promptOnly && evidence.success) {
      let i = current.length - 1;
      while (i >= 0 && current[i].role !== "assistant") i--;
      if (i >= 0) tokens += before.sizes.slice(i).reduce((a, b) => a + b, 0);
    }
    // Material volume is a lower estimate when the host cannot report system overhead.
    tokens = Math.max(resident, tokens ?? 0);
    const path = input.entries.map((e) => e.entryId);
    // Do not import usage from history observed before this host and loadout.
    const same = observed?.scope === scope && observed.path.every((id, i) => id === path[i]);
    const advanced = same && evidence.success && path.indexOf(evidence.success) >= observed!.path.length;
    const route = evidence.route ?? (same ? observed?.route : undefined);
    const comparable = advanced && observed?.route === route && !!observed?.success;
    // The host can still report the pre-commit prompt on a retry. Deduct only
    // after seeing the exact expected replacement on the same request path.
    const retry =
      same &&
      observed &&
      route === observed.route &&
      evidence.success === observed.success &&
      path.length === observed.path.length
        ? observed.committed
        : undefined;
    const confirmed =
      retry &&
      retry.measured === measured &&
      retry.window === usage?.contextWindow &&
      firstDifference(retry.prefix, before.keys) === undefined
        ? retry
        : undefined;
    if (confirmed) tokens = Math.max(resident, confirmed.estimate);
    const decision = decide({
      scope: JSON.stringify([scope, route]),
      prefixInvalidated: input.prefixInvalidated,
      path,
      success: evidence.success,
      provenInput: advanced ? evidence.provenInput : undefined,
      sample: comparable ? evidence.sample : undefined,
      current: before.keys,
      after: candidate.keys,
      ready: [
        ...(input.pairIds ?? []).map(id => "p:" + id),
        ...input.blocks.map((b) => "b:" + b.blockId),
        ...input.targets.map((t) => (t.kind === "message" ? "m:" + t.entryId : "r:" + t.blockId)),
      ],
      tokens,
      window: usage?.contextWindow,
      percent: usage?.percent,
      threshold: config.threshold,
      queueLimit: config.queueThresholdTokens,
      queued: input.queued,
      net,
    });
    const committed =
      decision.apply && measured !== undefined
        ? { prefix: candidate.keys, measured, estimate: tokens - net, window: usage?.contextWindow }
        : confirmed;
    observed = { scope, path, route, success: evidence.success, weights, committed };
    return {
      ...decision,
      residentTokens: resident - (decision.apply ? net : 0),
      cause:
        decision.reason === "pressure" || decision.reason === "urgent"
          ? ("occupancy" as const)
          : ("reduce-threshold" as const),
    };
  };
}
