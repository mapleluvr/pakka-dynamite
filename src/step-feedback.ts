/** Tool feedback and request-local reductions. No host or tokenizer dependency. */
import { createHash } from "node:crypto";
import type { CleanupReview, PressureReview, TargetReview } from "./application-policy.js";

type Message = {
  role: string;
  content?:
    | string
    | readonly { type?: string; text?: string; id?: string; name?: string; arguments?: unknown }[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  provider?: string;
  model?: string;
  api?: string;
  stopReason?: string;
  usage?: unknown;
};

export type ToolEntry = {
  entryId: string;
  ordinal?: number;
  boundary?: boolean;
  messages: readonly Message[];
  /** When supplied, must fingerprint the entire effective contribution. */
  contentVersion?: string;
};

type Entry = ToolEntry;

/** Persist decisions, including silence, separately from source and review clocks.
 * The host supplies only receipts belonging to the current authorized branch. */
export type PrefixDecision = { entryId: string; version: string; hint: string };
export function stableHints(
  entries: readonly ToolEntry[],
  proposed: ReadonlyMap<string, string>,
  hidden: ReadonlySet<string>,
  prior: ReadonlyMap<string, PrefixDecision>,
  maxChars = Infinity,
) {
  const added: PrefixDecision[] = [];
  const hints = new Map<string, string>();
  for (const entry of entries) {
    const { entryId, messages, ordinal } = entry;
    if (!ordinal || hidden.has(entryId) || entry.boundary ||
        messages.length !== 1 || messages[0].role !== "toolResult") continue;
    const version = createHash("sha256")
      .update(JSON.stringify([ordinal, entry.contentVersion ?? messages])).digest("hex");
    const frozen = prior.get(entryId);
    if (frozen?.version === version) {
      if (frozen.hint) {
        hints.set(entryId, frozen.hint);
        maxChars -= frozen.hint.length + 1;
      }
    } else {
      added.push({ entryId, version, hint: proposed.get(entryId) ?? "" });
    }
  }
  // Never displace a historical prefix to pay for a new hint. A reduced host
  // budget is a hard boundary: withhold hints that no longer fit.
  if (maxChars < 0) hints.clear();
  for (const row of added) {
    if (!row.hint || row.hint.length + 1 > maxChars) row.hint = "";
    else {
      hints.set(row.entryId, row.hint);
      maxChars -= row.hint.length + 1;
    }
  }
  return { hints, added };
}
export { groups as toolGroups };

export type FeedbackOptions = {
  /** False keeps stable tags and the independent review policy. */
  showTokenHints?: boolean;
  /** Opt in only for comparable, normalized input/cache/output accounting. */
  trustUsage?: (model: { provider: string; model: string; api: string }) => boolean;
  /** Trusted local encoder for result text and JSON arguments. Never send these to a service. */
  countText?: (text: string) => number | undefined;
};

/** Additional cost attested by the host for the current native projection.
 * Never infer reasoning from a step's total output. */
export type StepMaterial = { arguments: number; reasoning: number; pair?: boolean; selective?: boolean };

export type FeedbackRequest = FeedbackOptions & {
  /** Only explicit result marks may be subtracted from a group. Other exclusions stay closed. */
  materials?: { results: ReadonlySet<string>; steps: ReadonlyMap<string, StepMaterial> };
  /** Change on lifecycle, model, encoder, prompt/loadout or replacement changes. */
  scope: string;
  entries: readonly Entry[];
  hidden?: ReadonlySet<string>;
  pending?: ReadonlySet<string>;
  protectedIds?: ReadonlySet<string>;
  /** Optional estimate of the full effective material projection (including summaries). */
  residentTokens?: number;
  /** When supplied, preparation replaces legacy pressure hints, never scheduling. */
  cleanup?: CleanupReview;
  pressure?: PressureReview;
  targetReview?: TargetReview;
  /** A host may start observing an existing conversation without announcing old stock. */
  resume?: boolean;
  remind: boolean;
  /** Limit across all extra ASCII markers, including their separating spaces. */
  maxHintChars?: number;
};

type Size = { tokens: number; exact: boolean };
type Row = {
  key: string;
  freshThrough?: number;
  size?: Size;
  step?: string;
  args?: ReturnType<typeof argumentSizes>;
  callLabel?: string;
};
type Batch = { assistant: Message; ordinal: number; results: number[]; weight: number };

const SHOW_TEXT = 1024,
  SHOW_STEP = 1024;
const REVIEW_TOKENS = 8192,
  REVIEW_COUNT = 12,
  REVIEW_MIN = 2048;

type Call = { name: string; arguments: unknown };
type Group = {
  start: number;
  /** Call indices in result order. A plugin can finish out of declaration order. */
  order: number[];
  calls: Call[];
  foldable: boolean;
};

// A compact transcript costs more than a small native call. Use a stable
// serialized-byte floor independent of the current display settings/model.
const MIN_GROUP_BYTES = 1024;
const management = new Set(["ctx_reduce", "ctx_compress", "ctx_search", "ctx_expand"]);

function textOnly(message: Message): boolean {
  const content = message.content;
  return (
    typeof content === "string" ||
    (Array.isArray(content) && content.every((p) => p.type === "text" && typeof p.text === "string"))
  );
}

/** Recognize native associations, independently of tool schemas and provider wire formats. */
function* groups(entries: readonly Entry[]): Generator<Group> {
  const seen = new Set<string>(),
    duplicate = new Set<string>();
  const remember = (kind: string, id?: string) => {
    if (!id) return;
    if (seen.has(kind + id)) duplicate.add(id);
    seen.add(kind + id);
  };
  for (const entry of entries)
    for (const m of entry.messages) {
      if (m.role === "toolResult") remember("result:", m.toolCallId);
      if (m.role === "assistant" && Array.isArray(m.content))
        for (const p of m.content) if (p.type === "toolCall") remember("call:", p.id);
    }
  for (let start = 0; start < entries.length; start++) {
    const group = matchGroup(entries, start, duplicate);
    if (!group) continue;
    yield group;
    start += group.calls.length;
  }
}

function single(entry?: Entry) {
  return entry?.ordinal && !entry.boundary && entry.messages.length === 1 ? entry.messages[0] : undefined;
}

function matchGroup(
  entries: readonly Entry[],
  start: number,
  duplicate: ReadonlySet<string>,
): Group | undefined {
  const m = single(entries[start]);
  if (m?.role !== "assistant" || m.stopReason !== "toolUse" || !Array.isArray(m.content)) return;
  const calls: Call[] = [],
    indices = new Map<string, number>();
  let foldable = m.content.every((p) => ["text", "thinking", "toolCall"].includes(p.type));
  for (const p of m.content) {
    if (p.type !== "toolCall") continue;
    if (typeof p.id !== "string" || !p.id || duplicate.has(p.id)) return;
    if (typeof p.name !== "string" || !p.name) return;
    // ctx_reduce is often batched with real work. Its receipt still needs
    // an explicit mark, and such a group must never be auto-recommended.
    if (management.has(p.name) && p.name !== "ctx_reduce") foldable = false;
    indices.set(p.id, calls.length);
    calls.push({ name: p.name, arguments: p.arguments });
  }
  if (!calls.length) return;
  const order: number[] = [];
  for (let j = 1; j <= calls.length; j++) {
    const r = single(entries[start + j]);
    if (r?.role !== "toolResult" || !r.toolCallId) return;
    const index = indices.get(r.toolCallId);
    if (index === undefined || r.toolName !== calls[index].name) return;
    if (r.isError !== false || !textOnly(r)) foldable = false;
    order.push(index);
  }
  if (entries[start + order.length + 1]?.messages.some((r) => r.role === "toolResult")) foldable = false;
  return { start, calls, order, foldable };
}

function argumentJson(value: unknown): string | undefined {
  try {
    return value === undefined ? undefined : JSON.stringify(value);
  } catch {
    return;
  }
}

/** Assistant weights used by the local request estimator, never by raw history or its index. */
export function argumentText(message: Message): string {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return "";
  return message.content
    .filter((p) => p.type === "toolCall")
    .map((p) => argumentJson(p.arguments) ?? "")
    .join("\n");
}

function serializedArguments(g: Group) {
  let bytes = 0;
  const values: string[] = [];
  for (const call of g.calls) {
    const json = argumentJson(call.arguments);
    if (json === undefined) return;
    // Parallel queue housekeeping is never a reason to fold an interaction.
    if (!management.has(call.name)) bytes += Buffer.byteLength(json);
    values.push(json);
  }
  return { values, large: bytes >= MIN_GROUP_BYTES };
}

function argumentSizes(g: Group, encode?: FeedbackOptions["countText"]) {
  const args = serializedArguments(g);
  if (!args) return { sizes: [], large: false };
  // Keep tiny calls off the encoder's cold path. In a large fan-out, include
  // small inputs in the group weight without showing individual labels.
  const sizes = args.values.map((json) => {
    if (json.length >= 256) return measure(json, encode);
    if (args.large) return measure(json, undefined);
  });
  return { sizes, large: args.large };
}

function groupEntries(entries: readonly Entry[], g: Group) {
  return entries.slice(g.start, g.start + g.calls.length + 1);
}

function groupDigest(members: readonly Entry[], compact = false): string {
  const hash = createHash("sha256");
  if (compact) hash.update("attested-small-step:");
  for (const e of members) hash.update(JSON.stringify([e.entryId, e.ordinal, e.contentVersion, e.messages]));
  return hash.digest("hex");
}

function spentSummary(members: readonly Entry[], group: Group): string {
  const refs = group.order.map((index, i) => {
    const name = group.calls[index].name;
    const label = /^[a-zA-Z0-9_.:-]{1,96}$/.test(name) ? name : "tool";
    return `${index + 1}:${label} -> #${members[i + 1].ordinal}`;
  });
  return `[completed tools #${members[0].ordinal}: ${refs.join("; ")}; arguments and results omitted; original in session]`;
}

export type SpentCallRange = { sourceEntryIds: string[]; summary: string };

/** Only a complete, source-bound, explicitly spent interaction can leave the native protocol.
 * Never render arguments, tool output or private model fields into a summary role. */
export function spentCallRanges(
  entries: readonly Entry[],
  applied: readonly Target[],
  protectedIds: ReadonlySet<string>,
  covered: ReadonlySet<string>,
): SpentCallRange[] {
  if (!applied.some((t) => t.kind === "message" && t.callGroup)) return [];
  const marks = new Map(
    applied.flatMap((t) => (t.kind === "message" ? [[t.entryId, t.callGroup] as const] : [])),
  );
  const ranges: SpentCallRange[] = [];
  for (const g of groups(entries)) {
    const first = entries[g.start],
      proof = marks.get(first.entryId);
    if (!proof || !g.foldable) continue;
    const args = serializedArguments(g);
    if (!args) continue;
    const members = groupEntries(entries, g);
    if (
      !members.every(
        (e) => marks.has(e.entryId) && !protectedIds.has(e.entryId) && !covered.has(e.entryId),
      ) ||
      proof !== groupDigest(members, !args.large)
    )
      continue;
    ranges.push({ sourceEntryIds: members.map((e) => e.entryId), summary: spentSummary(members, g) });
  }
  return ranges;
}

/**
 * Queue pressure remains an estimate. While native calls must stay, count only
 * the assistant's removable text. A later result mark can unlock the arguments
 * of a previously reduced assistant; credit that weight exactly once.
 */
export function queueTokenWeights(
  entries: readonly Entry[],
  state: { pending: readonly Target[]; applied: readonly Target[] },
  protectedIds: ReadonlySet<string>,
  covered: ReadonlySet<string>,
  weights: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const pending = new Set(state.pending.flatMap((t) => (t.kind === "message" ? [t.entryId] : [])));
  if (!pending.size) return weights;
  const ranges = spentCallRanges(entries, [...state.applied, ...state.pending], protectedIds, covered);
  const credit = new Map<string, string>();
  for (const { sourceEntryIds: ids } of ranges) {
    const completing = ids.find((id) => pending.has(id));
    if (completing) credit.set(ids[0], completing);
  }
  const result = new Map(weights);
  for (const e of entries) {
    if (!pending.has(e.entryId) && !credit.has(e.entryId)) continue;
    const destination = credit.get(e.entryId);
    if (destination === e.entryId) continue;
    const chars = e.messages.reduce((n, m) => n + argumentText(m).length, 0);
    if (!chars) continue;
    const text = e.messages.reduce(
      (n, m) =>
        n +
        (typeof m.content === "string"
          ? m.content.length
          : (m.content?.reduce((len, p) => len + (p.type === "text" ? (p.text?.length ?? 0) : 0), 0) ?? 0)),
      0,
    );
    const total = weights.get(e.entryId) ?? 0;
    const retained = Math.round((total * chars) / (chars + text));
    result.set(e.entryId, total - retained);
    if (destination) result.set(destination, (result.get(destination) ?? 0) + retained);
  }
  return result;
}

function textSize(m: Message, encode: FeedbackOptions["countText"]): Size | undefined {
  if (m.role !== "toolResult") return;
  const parts = m.content;
  if (
    typeof parts !== "string" &&
    (!parts?.length || parts.some((p) => p.type !== "text" || typeof p.text !== "string"))
  )
    return;
  const text = typeof parts === "string" ? parts : parts.map((p) => p.text).join("\n");
  return measure(text, encode);
}

function measure(text: string, encode: FeedbackOptions["countText"]): Size | undefined {
  if (!text.length) return;
  if (encode && text.length <= 262144) {
    try {
      const tokens = encode(text);
      if (tokens !== undefined && Number.isSafeInteger(tokens) && tokens > 0) return { tokens, exact: true };
    } catch {
      /* A missing encoder must not prevent the main request. */
    }
  }
  return { tokens: Math.ceil(text.length / 4), exact: false };
}

/** A comparable sample must be exactly one newly appended, complete text batch. */
function batch(entries: readonly Entry[], rows: Row[], from: number, g?: Group): Batch | undefined {
  if (!g || g.calls.length !== rows.length - from - 1) return;
  const results: number[] = [];
  let weight = 0;
  for (let i = from + 1; i < rows.length; i++) {
    const size = rows[i].size;
    if (!size) return;
    results.push(entries[i].ordinal!);
    weight += size.tokens;
  }
  return { assistant: entries[from].messages[0], ordinal: entries[from].ordinal!, results, weight };
}

function usage(message: Message) {
  const { provider, model, api, usage } = message;
  if (!provider || !model || !api || !usage || typeof usage !== "object") return;
  const { input, cacheRead, cacheWrite, output, totalTokens } = usage as Record<string, number>;
  if (![input, cacheRead, cacheWrite, output].every((n) => Number.isSafeInteger(n) && n >= 0)) return;
  const prompt = input + cacheRead + cacheWrite;
  if (
    !prompt ||
    !output ||
    !Number.isSafeInteger(prompt + output) ||
    (totalTokens !== undefined && totalTokens !== prompt + output)
  )
    return;
  return { provider, model, api, prompt, output };
}

/** Evidence from a completed, same-route, adjacent native text batch only.
 * Untrusted routes can still advance the bounded wait using completion identity. */
export function requestEvidence(entries: readonly Entry[], trust?: FeedbackOptions["trustUsage"]) {
  let last = -1,
    previous = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const m = single(entries[i]);
    if (m?.role !== "assistant") continue;
    if (m.stopReason !== "toolUse" && m.stopReason !== "stop") break;
    if (last < 0) last = i;
    else {
      previous = i;
      break;
    }
  }
  if (last < 0) return {};
  const identity = { success: entries[last].entryId };
  const b = usage(entries[last].messages[0]);
  if (!b || !trust) return identity;
  try {
    if (!trust({ provider: b.provider, model: b.model, api: b.api })) return identity;
  } catch {
    return identity;
  }
  const route = JSON.stringify([b.provider, b.model, b.api]);
  const accepted = { ...identity, route, provenInput: b.prompt };
  if (previous < 0 || entries[previous].boundary) return accepted;
  const a = usage(entries[previous].messages[0]);
  if (!a || a.provider !== b.provider || a.model !== b.model || a.api !== b.api) return accepted;
  const slice = entries.slice(previous, last);
  const group = groups(slice).next().value;
  if (!group || group.start !== 0 || group.calls.length + 1 !== slice.length) return accepted;
  let weight = 0;
  for (const entry of slice.slice(1)) {
    const size = textSize(entry.messages[0], undefined);
    if (!size) return accepted;
    weight += size.tokens;
  }
  const sample = b.prompt - a.prompt;
  const results = sample - a.output;
  if (results <= 0 || results > 8 * weight + 512 || weight > 8 * results + 512) return { ...identity, route };
  return { ...accepted, sample };
}

function delayed(before: Batch, after: Batch, trust: FeedbackOptions["trustUsage"]) {
  const a = usage(before.assistant),
    b = usage(after.assistant);
  if (!trust || !a || !b || a.provider !== b.provider || a.model !== b.model || a.api !== b.api) return;
  const growth = b.prompt - a.prompt,
    results = growth - a.output;
  // Gross mismatches are uninformative even for a normally reliable provider.
  if (
    growth < SHOW_STEP ||
    results <= 0 ||
    results > 8 * before.weight + 512 ||
    before.weight > 8 * results + 512
  )
    return;
  try {
    if (!trust({ provider: a.provider, model: a.model, api: a.api })) return;
  } catch {
    return;
  }
  const tags =
    before.results.length <= 6 ? "#" + before.results.join(",#") : before.results.length + " items";
  return `[step #${before.ordinal} +${growth} tok; output ${a.output}; results ${tags} ~${results}]`;
}

type Notice = {
  at: number;
  picks: number[];
  group: boolean;
  additionalGroups: number[][];
  body: string;
  pressure?: string;
};
type GroupHint = {
  picks: number[];
  tokens: number;
  group?: { material?: StepMaterial; marked: number; pairTag?: number };
};

function trustedOutput(m: Message, trust: FeedbackOptions["trustUsage"]) {
  const u = usage(m);
  if (u && trust && u.output >= SHOW_STEP) {
    try {
      if (trust({ provider: u.provider, model: u.model, api: u.api })) return u.output;
    } catch {
      /* Local hints still apply. */
    }
  }
}

function callHints(request: FeedbackRequest, rows: Row[]) {
  const { entries, hidden, pending } = request;
  const hints = new Map<number, string[]>(),
    candidates = new Map<number, GroupHint>();
  const batches = new Map<number, Group>();
  const show = request.showTokenHints !== false;
  for (const g of groups(entries)) {
    const assistant = entries[g.start],
      last = g.start + g.calls.length;
    if (hidden?.has(assistant.entryId)) continue;
    batches.set(g.start, g);
    const row = rows[g.start];
    const { sizes, large } = (row.args ??= argumentSizes(g, request.countText));
    const output = show && trustedOutput(assistant.messages[0], request.trustUsage);
    let weight = 0;
    for (const [i, k] of g.order.entries()) {
      const index = g.start + i + 1,
        size = sizes[k];
      if (hidden?.has(entries[index].entryId)) continue;
      const parts: string[] = [];
      if (size) weight += size.tokens;
      if (show && size && size.tokens >= SHOW_TEXT)
        parts.push(`[args #${assistant.ordinal}/${k + 1} ${size.exact ? "" : "~"}${size.tokens} tok]`);
      if (index === last && output) parts.push(`[assistant #${assistant.ordinal} output ${output} tok]`);
      if (parts.length) hints.set(index, parts);
    }
    if (!request.remind || !g.foldable || g.calls.some((c) => management.has(c.name))) continue;
    const material = request.materials?.steps.get(assistant.entryId);
    if (!large && !material?.reasoning) continue;
    const members = groupEntries(entries, g);
    const picks = members.flatMap((e, i) =>
      i > 0 && material && request.materials?.results.has(e.entryId) ? [] : [g.start + i]);
    if (picks.some((i) => hidden?.has(entries[i].entryId) || pending?.has(entries[i].entryId)) ||
        members.some((e) => request.protectedIds?.has(e.entryId))) continue;
    // Keep recommendations actionable. Never abbreviate a list of targets into a wider range.
    if (picks.length > 10001 || labelRuns(picks.map((i) => "#" + entries[i].ordinal)).length > 12) continue;
    const largest = g.order.reduce((a, k, i) =>
      (sizes[k]?.tokens ?? 0) > (sizes[g.order[a]]?.tokens ?? 0) ? i : a, 0);
    candidates.set(last, {
      picks, tokens: material ? material.arguments + material.reasoning : weight,
      group: { material, marked: members.length - picks.length,
        pairTag: material?.pair && large ? members[largest + 1].ordinal : undefined },
    });
  }
  return { hints, candidates, batches };
}

type ReviewClock = {
  at: number;
  stock: number;
  level: number;
  nextOld: number;
  demand: number;
  phase?: CleanupReview["phase"];
  notice?: Notice;
};

function inventory(request: FeedbackRequest, rows: Row[], calls: ReturnType<typeof callHints>) {
  const { entries, hidden, pending, protectedIds } = request;
  let step = 0,
    last = -1,
    resident = 0;
  for (const [i, e] of entries.entries()) {
    for (const m of e.messages) {
      if (m.role === "assistant" && (m.stopReason === "toolUse" || m.stopReason === "stop")) {
        step++;
        last = i;
      }
    }
    if (request.residentTokens !== undefined || hidden?.has(e.entryId)) continue;
    // Use the same weight as the candidates; pending and protected items are still resident.
    resident +=
      rows[i].size?.tokens ??
      e.messages.reduce((sum, m) => {
        const chars =
          typeof m.content === "string"
            ? m.content.length
            : (m.content?.reduce((n, p) => n + (p.text?.length ?? 0), 0) ?? 0);
        return sum + Math.ceil(chars / 4);
      }, 0);
    for (const size of rows[i].args?.sizes ?? []) resident += size?.tokens ?? 0;
  }

  // Only a completed native association followed by a successful Assistant is mature.
  // A result can be spent independently of its siblings. Arguments require the whole group.
  const picks: GroupHint[] = [];
  const eligible = new Set<number>();
  const available = (i: number) => {
    const id = entries[i].entryId;
    return !hidden?.has(id) && !pending?.has(id) && !protectedIds?.has(id);
  };
  let stock = 0,
    count = 0;
  for (const g of calls.batches.values()) {
    const end = g.start + g.calls.length;
    if (end >= last) continue;
    // If an older source was restored or rewritten, the previous assistant
    // could not have read that version. Wait for the next completion.
    const wasRead = (i: number) => (rows[i].freshThrough ?? -1) < last;
    const group = calls.candidates.get(end);
    const cost = group ? Math.ceil(spentSummary(groupEntries(entries, g), g).length / 4) : 0;
    const whole = group && group.tokens > cost && group.picks.every((i) => available(i) && wasRead(i));
    let body = 0;
    for (let i = g.start + 1; i <= end; i++) {
      const m = entries[i].messages[0],
        size = rows[i].size?.tokens;
      if (!available(i) || !wasRead(i) || !size || m.isError !== false || management.has(m.toolName ?? ""))
        continue;
      const cost = Math.ceil(("[#" + entries[i].ordinal + " omitted]").length / 4);
      if (size <= cost && !whole) continue;
      body += size;
      count++;
      if (!whole) {
        eligible.add(i);
        picks.push({ picks: [i], tokens: size - cost });
      }
    }
    stock += body;
    if (group && whole) {
      stock += group.tokens;
      picks.push({ ...group, tokens: group.tokens + body - cost });
    }
  }

  const ratio = stock / Math.max(1, request.residentTokens ?? resident, stock);
  const due = stock >= REVIEW_TOKENS || (count >= REVIEW_COUNT && stock >= REVIEW_MIN);
  const level = !due ? 0 : stock >= 49152 && ratio >= 0.6 ? 3 : stock >= 24576 && ratio >= 0.4 ? 2 : 1;
  return { step, last, level, stock, picks, eligible, available };
}

// Both reviews share a single ordinary receipt from the latest complete batch.
function reviewCarrier(request: FeedbackRequest, rows: Row[], calls: ReturnType<typeof callHints>) {
  const { entries, pending } = request;
  let last = entries.length - 1;
  while (last >= 0 && single(entries[last])?.role === "toolResult") last--;
  const current = calls.batches.get(last);
  if (!current || last + current.calls.length !== entries.length - 1) return;
  for (let i = entries.length - 1; i > last; i--) {
    const entry = entries[i], m = entry.messages[0];
    if (rows[i].size && !m.isError && !pending?.has(entry.entryId) && !management.has(m.toolName ?? ""))
      return i;
  }
}

function targetHint(info: TargetReview, numbers: boolean) {
  const detail = numbers
    ? `; now ~${info.current} / ${info.target}; ready ~${info.ready}; target max ${info.ceiling}`
    : "";
  return "pending edits may apply soon" + detail +
    "; only if keeping this target disrupts work (e.g. repeated rereads), suggest a higher target to the user" +
    " with reasons, value and extra input cost. Otherwise skip this advice. Leave settings to the user";
}

function review(
  request: FeedbackRequest,
  rows: Row[],
  calls: ReturnType<typeof callHints>,
  at: number | undefined,
  previous?: ReviewClock,
): ReviewClock | undefined {
  if (!request.remind) return;
  const { entries, hidden, pending } = request;
  const pressure = request.cleanup ? undefined : request.pressure;
  const cleanup = request.cleanup?.phase !== "normal" && request.cleanup?.remaining ? request.cleanup : undefined;
  const evidence = cleanup ?? pressure;
  const { step, last, level, stock, picks, eligible, available } = inventory(request, rows, calls);
  const demand = cleanup?.remaining ?? pressure?.minimum ?? 0;
  const baseline = { at: step, stock, level, demand, phase: cleanup?.phase, nextOld: previous?.nextOld ?? 0 };
  // Do not replay historical reminders on an initial host render after reopening.
  // A cleanup phase needs a fresh receipt before we can count it as announced.
  if (!previous && request.resume && last >= 0 && (level || demand))
    return cleanup ? { ...baseline, demand: 0, phase: undefined } : baseline;
  const elapsed = previous ? step - previous.at : Infinity;
  const prior = previous?.notice;
  const stillWhole = (ids: number[]) => picks.some((p) => p.group && p.picks.length === ids.length &&
    p.picks.every((i, k) => i === ids[k] && available(i)));
  // Protection applies to the targets, not the receipt carrying the hint.
  const valid =
    prior &&
    elapsed < 3 &&
    !hidden?.has(entries[prior.at].entryId) &&
    !pending?.has(entries[prior.at].entryId) &&
    (prior.group ? stillWhole(prior.picks) : prior.picks.every((i) => eligible.has(i))) &&
    prior.additionalGroups.every(stillWhole) &&
    (prior.pressure ? prior.pressure === JSON.stringify(evidence) : !!level);
  const retained = previous && {
    ...previous,
    demand: demand ? previous.demand : 0,
    phase: cleanup && previous.phase,
    notice: valid ? prior : undefined,
  };
  if (!level && !demand) return previous && previous.level ? baseline : undefined;
  const pressureDue =
    demand > 0 &&
    (!previous?.demand || (cleanup?.phase === "critical" && previous.phase !== "critical") ||
      (elapsed >= 3 && demand - previous.demand >= Math.max(REVIEW_MIN, previous.demand * 0.25)));
  if (previous && !pressureDue) {
    // One meaningful improvement buys grace. Repeated tiny marks cannot renew it forever.
    if (previous.stock - stock >= Math.max(REVIEW_MIN, previous.stock / 4)) return baseline;
    const grew = stock - previous.stock >= Math.max(REVIEW_MIN, Math.min(REVIEW_TOKENS, previous.stock / 3));
    if (!level || elapsed < 2 || (level <= previous.level && (elapsed < 3 || !grew))) return retained;
  }

  if (at === undefined || (!picks.length && !demand)) return retained;

  // Rotate one age slot; use the other slots for yield. A group is a single actionable unit.
  const old = picks.find((p) => p.picks[0] >= baseline.nextOld) ?? picks[0];
  const ranked = picks.sort((a, b) => b.tokens - a.tokens);
  const best = ranked[0];
  const first =
    old && (old.group || !best.group || previous?.notice?.group) ? old : best;
  const group = first?.group;
  const selected = !first
    ? []
    : group
      ? [first]
      : [first, ...ranked.filter((p) => p !== first && !p.group).slice(0, 2)];
  const targets = selected.flatMap((p) => p.picks);
  const tags = targets.map((j) => "#" + entries[j].ordinal);
  const subject = group ? "group " + labels(tags) : tags.join(",") || "input";
  const advice = !first
    ? "narrow the next read; keep needed evidence"
    : group
      ? [
          group.material && request.showTokenHints !== false &&
            `~${group.material.arguments} args, ~${group.material.reasoning} reasoning`,
          group.marked && (targets.length === 1 ? "all results marked" : `${group.marked} already marked`),
          "ctx_reduce only if assistant and ALL results are spent",
          group.pairTag && `or ctx_compress edits (resultTag ${group.pairTag}) to keep selected fields`,
          group.material?.selective && group.material.reasoning && `or only Reasoning:${entries[targets[0]].ordinal}`,
        ].filter(Boolean).join("; ")
      : "ctx_reduce spent results; keep needed evidence";
  const severity = ["", "gentle", "firm", "urgent"][level];
  const amounts = request.showTokenHints !== false;
  const burden = stock && amounts ? "~" + stock + " reviewable" : "";
  const details = cleanup
    ? [
        ...(amounts ? [
          `now ~${cleanup.current}, trigger ${cleanup.trigger}, goal ${cleanup.goal}`,
          `net ready ${cleanup.ready}, still seek ~${cleanup.remaining} at ${cleanup.current > cleanup.trigger ? "current size" : "trigger"}`,
        ] : []),
        "review completed work across stages; queue spent material together; preserve needed evidence",
      ]
    : pressure && amounts
      ? [
          (pressure.steps ? "in " + pressure.steps + " steps" : "now") +
            " ~" +
            pressure.projected +
            " / " +
            pressure.target,
          "scheduled " + pressure.scheduled,
          "minimum " + pressure.minimum,
          "sweep " + pressure.recommended,
        ]
      : [];
  const savings = selected.reduce((n, p) => n + p.tokens, 0);
  const yieldHint = amounts && selected.length ? "est. save ~" + savings : "";
  // Keep the primary action intact. Never join adjacent groups into a single tag range.
  const additional: GroupHint[] = [];
  let needed = demand - savings;
  if (cleanup) for (const pick of ranked) {
    if (needed <= 0 || additional.length === 2) break;
    if (!pick.group || pick === first) continue;
    additional.push(pick);
    needed -= pick.tokens;
  }
  const alternatives = additional.map(p =>
    labels(p.picks.map(i => "#" + entries[i].ordinal)) + (amounts ? " (~" + p.tokens + ")" : ""));
  const extra = alternatives.length ? "also inspect whole groups separately: " + alternatives.join("; ") : "";
  const urgency = cleanup ? cleanup.phase + " cleanup" : demand ? "pressure" : severity;
  const body = [urgency, ...details, burden, yieldHint, advice, extra]
    .filter(Boolean)
    .join("; ");
  return {
    ...baseline,
    nextOld: old ? old.picks[0] + 1 : 0,
    notice: {
      at,
      picks: targets,
      group: !!group,
      additionalGroups: additional.map(p => p.picks),
      body: subject + ": " + body,
      pressure: evidence && JSON.stringify(evidence),
    },
  };
}

type Assessment = { target: number; current: number; at: number };
type Label = { at: number; text: string };

// Delivery has its own clock: a missed carrier or a budget veto cannot spend
// the opportunity. A forecast dip during continued growth does not re-arm it.
function composeReview(
  request: FeedbackRequest,
  ordinary: Notice | undefined,
  assessed: Assessment | undefined,
  at: number | undefined,
  fresh: boolean,
  remaining: number,
): { label?: Label; assessed?: Assessment; preview: boolean } {
  const info = request.targetReview;
  if (!info || info.target !== assessed?.target || (!info.imminent && info.current < assessed.current))
    assessed = undefined;

  if (info?.imminent && at !== undefined && (assessed ? assessed.at === at : fresh)) {
    const prefix = ordinary?.at === at ? ordinary.body + "; " : "target: ";
    const text = "[review " + prefix + targetHint(info, request.showTokenHints !== false) + "]";
    if (text.length + 1 <= remaining) {
      return {
        label: { at, text },
        assessed: { at, target: info.target, current: info.current },
        preview: true,
      };
    }
  }
  return {
    label: ordinary && { at: ordinary.at, text: "[review " + ordinary.body + "]" },
    assessed,
    preview: false,
  };
}

/** One renderer per conversation. Cache only fingerprints, numbers and generated labels. */
export function createStepFeedback() {
  let scope: string | undefined,
    previous: Row[] = [],
    lastStart: number | undefined;
  let notice: Label | undefined;
  let clock: ReviewClock | undefined;
  let assessed: Assessment | undefined;
  return (request: FeedbackRequest): ReadonlyMap<string, string> => {
    const { entries, hidden } = request;
    const show = request.showTokenHints !== false;
    if (!show && !request.remind) {
      previous = [];
      scope = undefined;
      return new Map();
    }
    const scopeKey = createHash("sha256")
      .update(show ? "numbers:" : "review:")
      .update(request.scope)
      .digest("hex");
    let aligned = scope === scopeKey;
    const rows = entries.map((entry, i): Row => {
      const visible = !!entry.ordinal && !hidden?.has(entry.entryId);
      const version =
        entry.contentVersion ?? createHash("sha256").update(JSON.stringify(entry.messages)).digest("hex");
      const key = JSON.stringify([entry.entryId, entry.ordinal, visible, version]);
      if (aligned && previous[i]?.key === key) return previous[i];
      if (i < previous.length) aligned = false;
      const size =
        visible && entry.messages.length === 1 ? textSize(entry.messages[0], request.countText) : undefined;
      const old = previous[i];
      const freshThrough = old && old.key !== key ? entries.length - 1 : old?.freshThrough;
      return { key, size, freshThrough };
    });
    if (rows.length < previous.length) aligned = false;
    const calls = callHints(request, rows);
    // A repeated plugin call id can make an earlier association ambiguous.
    // Withhold a delta whenever a previously emitted label changes.
    for (let i = 0; i < rows.length; i++) {
      const label = calls.hints.get(i)?.join(" ");
      if (i < previous.length && previous[i].callLabel !== label) aligned = false;
      rows[i].callLabel = label;
    }
    const grew = aligned && rows.length > previous.length;
    if (!aligned) {
      lastStart = undefined;
      notice = undefined;
      assessed = undefined;
      clock = undefined;
    }
    if (show && grew) {
      const current = batch(entries, rows, previous.length, calls.batches.get(previous.length));
      if (current && lastStart !== undefined) {
        const before = batch(entries, previous, lastStart, calls.batches.get(lastStart));
        if (before) rows[rows.length - 1].step = delayed(before, current, request.trustUsage);
      }
      lastStart = current ? previous.length : undefined;
    }
    const cold = !aligned && (previous.length === 0 || rows.length <= previous.length);
    const at = request.remind ? reviewCarrier(request, rows, calls) : undefined;
    const updated = review({ ...request, resume: request.resume && cold }, rows, calls, at, clock);
    const hints = new Map<string, string>();
    rows.forEach(({ size, step }, i) => {
      const parts: string[] = [];
      if (show && size && size.tokens >= SHOW_TEXT)
        parts.push(`[text ${size.exact ? "" : "~"}${size.tokens} tok]`);
      const call = calls.hints.get(i);
      if (call) parts.push(...call);
      if (step) parts.push(step);
      if (parts.length) hints.set(entries[i].entryId, parts.join(" "));
    });
    let chars = [...hints.values()].reduce((n, text) => n + text.length + 1, 0);
    const fresh = at !== undefined && !(cold && request.resume) && (!aligned || at >= previous.length);
    const result = composeReview(request, updated?.notice, assessed, at, fresh,
      (request.maxHintChars ?? Infinity) - chars);
    const visible = result.label;
    assessed = result.assessed;
    // A fresh standalone preview supersedes a retained older suggestion.
    if (result.preview && updated && updated.notice?.at !== at) updated.notice = undefined;
    // Retiring an old marker changes the next billed prefix.
    if (notice && (visible?.at !== notice.at || visible.text !== notice.text)) lastStart = undefined;
    notice = visible;
    if (visible) {
      const key = entries[visible.at].entryId, lead = hints.get(key);
      hints.set(key, lead ? lead + " " + visible.text : visible.text);
      chars += visible.text.length + 1;
    }
    if (request.maxHintChars !== undefined && !(chars <= request.maxHintChars)) {
      scope = undefined;
      previous = [];
      return new Map();
    }
    clock = updated;
    previous = rows;
    scope = scopeKey;
    return hints;
  };
}

type Target = { kind: "message"; entryId: string; callGroup?: string } | { kind: "block"; blockId: number };
type Item = { label: string; target: Target };

export type ReductionReceipt = {
  accepted: Item[];
  rejected: { label: string; reason: string }[];
  unchanged?: { label: string; state: "queued" | "applied" }[];
  protectedLabels?: string[];
  argumentsRetained?: string[];
};

/**
 * Called after host-specific validation and before appending a queue record.
 * @param reasoningSteps Host-attested retained reasoning for otherwise small, complete steps.
 */
export function planReduction(
  candidates: Item[],
  rejected: ReductionReceipt["rejected"],
  state: { pending: readonly Target[]; applied: readonly Target[] },
  protectedIds: ReadonlySet<string>,
  entries?: readonly Entry[],
  reasoningSteps?: ReadonlySet<string>,
): ReductionReceipt {
  const key = (t: Target) => (t.kind === "message" ? "m:" + t.entryId : "b:" + t.blockId);
  const queued = new Set(state.pending.map(key)),
    applied = new Set(state.applied.map(key));
  const waiting: string[] = [];
  const accepted: Item[] = [],
    unchanged: NonNullable<ReductionReceipt["unchanged"]> = [],
    protectedLabels: string[] = [];
  for (const item of candidates) {
    const { label, target } = item,
      id = key(target);
    if (queued.has(id) || applied.has(id)) {
      unchanged.push({ label, state: applied.has(id) ? "applied" : "queued" });
      continue;
    }
    queued.add(id);
    // Never accept a caller-supplied group proof. Bind it to the host snapshot below.
    accepted.push({
      label,
      target: target.kind === "message" ? { kind: "message", entryId: target.entryId } : target,
    });
    if (target.kind === "message" && protectedIds.has(target.entryId)) protectedLabels.push(label);
  }
  if (entries && accepted.length) {
    const fresh = new Map(
      accepted.flatMap(({ target }) =>
        target.kind === "message" ? [[target.entryId, target] as const] : [],
      ),
    );
    for (const g of groups(entries)) {
      const target = fresh.get(entries[g.start].entryId);
      if (!target || !g.foldable) continue;
      const args = serializedArguments(g);
      if (!args || (!args.large && (!reasoningSteps?.has(target.entryId) ||
          g.calls.some((c) => management.has(c.name))))) continue;
      const members = groupEntries(entries, g);
      target.callGroup = groupDigest(members, !args.large);
      const missing = members
        .slice(1)
        .filter((e) => !queued.has("m:" + e.entryId) && !applied.has("m:" + e.entryId));
      if (missing.length) waiting.push("#" + members[0].ordinal);
    }
  }
  return {
    accepted,
    rejected,
    ...(waiting.length ? { argumentsRetained: waiting } : {}),
    ...(unchanged.length ? { unchanged } : {}),
    ...(protectedLabels.length ? { protectedLabels } : {}),
  };
}

function labelRuns(input: string[]): string[] {
  const runs: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const first = input[i];
    let last = Number(first.slice(1));
    while (input[i + 1] === "#" + (last + 1)) {
      i++;
      last++;
    }
    runs.push(first === input[i] ? first : first + "-" + last);
  }
  return runs;
}

function labels(input: string[]): string {
  const runs = labelRuns(input);
  return runs.slice(0, 12).join(",") + (runs.length > 12 ? ` (+${runs.length - 12} ranges)` : "");
}

export function reductionText(result: ReductionReceipt, invalid: readonly string[]): string {
  const { accepted, rejected, protectedLabels, unchanged } = result;
  const parts = [
    accepted.length
      ? `queued ${accepted.length} item(s): ${labels(accepted.map((a) => a.label))}`
      : "nothing queued",
  ];
  if (result.argumentsRetained?.length)
    parts.push("arguments retained until all paired results are spent: " + labels(result.argumentsRetained));
  if (protectedLabels?.length) parts.push("protected, waiting: " + labels(protectedLabels));
  for (const state of ["queued", "applied"]) {
    const group = unchanged?.filter((item) => item.state === state);
    if (group?.length) parts.push("already " + state + ": " + labels(group.map((item) => item.label)));
  }
  if (invalid.length)
    parts.push(
      "unparsed: " +
        invalid
          .slice(0, 4)
          .map((s) => s.slice(0, 64))
          .join(", ") +
        (invalid.length > 4 ? " …" : ""),
    );
  if (rejected.length)
    parts.push(
      "rejected: " +
        rejected
          .slice(0, 4)
          .map((item) => item.label + " (" + item.reason + ")")
          .join(", ") +
        (rejected.length > 4 ? ` (+${rejected.length - 4})` : ""),
    );
  return parts.join("; ");
}

export const REDUCE_GUIDANCE =
  'Batch spent tags with other work, e.g. ctx_reduce({"tags":"#12,15-17"}). Keep current instructions, open errors and needed evidence. args #N/K measures call K in assistant #N; output covers the whole response. Sizes (~ estimated) guide review. Review finished stages for a substantial batch when prompted; any remaining estimate already credits ready work. To release arguments, mark #N and ALL paired result tags only when the entire group is spent. Eligible items leave at a trigger; protected ones wait.';
