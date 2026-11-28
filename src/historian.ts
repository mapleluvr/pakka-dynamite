import { randomUUID } from "node:crypto";
import type {
  ArtifactHistoryReference,
  ConversationRef,
  HistoricalPlan,
  HistoricalWork,
  HistorianSession,
  JsonObject,
  Runtime,
  RuntimeRecordsCommit,
} from "@pakka/agent";
import { decodeArtifacts } from "./artifacts.ts";
import {
  historianEvidence,
  type HistorianEvidenceTarget,
} from "./historian-evidence.ts";
import { createHistoryBookService, parseHistoryEdit } from "./history-book.ts";
import type {
  HistoryAction,
  HistoryActor,
  HistoryBookOptions,
  HistoryBookService,
  HistoryEntity,
  HistoryEvidence,
} from "./history-contracts.ts";
import { HistoryError } from "./history-contracts.ts";
import {
  bytes,
  detached,
  digest,
  integer,
  object,
  text,
} from "./history-tree.ts";
import {
  HISTORIAN_INSTRUCTIONS,
  HISTORY_OUTPUT,
  historianCandidate,
  type HistorianMaterial,
} from "./historian-protocol.ts";

export interface HistorianOptions {
  readonly runtime: Runtime;
  readonly source: ConversationRef;
  readonly namespace: string;
  readonly strategyId: string;
  readonly actor: HistoryActor;
  readonly check: (
    actorId: string,
    action: HistoryAction | "manage" | "execute",
  ) => void;
  /** Omitted: no evidence access. Explicit source-read shares this source's read grant across its fixed targets. */
  readonly checkEvidence?:
    | "source-read"
    | ((actorId: string, target: HistorianEvidenceTarget) => void);
  /** Lazily open the original host-owned native Session. The bootstrap owns its final close. */
  readonly openSession: () => Promise<HistorianSession>;
  readonly modelKey: string;
  readonly maxCalls: number;
  readonly maxAttempts: number;
  readonly pollMs?: number;
  readonly batchSize?: number;
  readonly maxInputBytes?: number;
}
export interface HistorianSnapshot {
  readonly mode: "disabled" | "enabled" | "paused";
  readonly afterVersion: number;
  readonly through: number | null;
  readonly active: string | null;
  readonly running: boolean;
  readonly lastError: string | null;
}
export type HistorianStep = {
  readonly kind:
    | "disabled"
    | "paused"
    | "idle"
    | "advanced"
    | "published"
    | "blocked";
  readonly workId?: string;
  readonly reason?: string;
};
export interface HistorianResolution {
  readonly requestId: string;
  readonly workId: string;
  readonly action: "rebase" | "skip";
  readonly reason: string;
  readonly acknowledgeUnknown: boolean;
}
export interface HistorianResolutionReceipt {
  readonly requestId: string;
  readonly workId: string;
  readonly action: "rebase" | "skip";
}
export interface Historian {
  readonly book: HistoryBookService;
  status(): Promise<HistorianSnapshot>;
  enable(
    input:
      | { readonly from: "future" | "catch-up" }
      | {
          readonly from: "backfill";
          readonly afterVersion: number;
          readonly through: number;
        },
  ): Promise<HistorianSnapshot>;
  resolve(input: HistorianResolution): Promise<HistorianResolutionReceipt>;
  pause(): Promise<void>;
  disable(): Promise<void>;
  /** Explicitly execute at most one finite batch. Ordinary construction/status never executes. */
  pump(): Promise<HistorianStep>;
  start(): void;
  stop(): Promise<void>;
  close(): Promise<void>;
}
type State = {
  schema: 1;
  mode: HistorianSnapshot["mode"];
  afterVersion: number;
  through: number | null;
  cursor: string | null;
  active: string | null;
  epoch: number;
};
type Plan = {
  consumed: string[];
  id: string;
  host: HistoricalPlan;
  next: { afterVersion: number; cursor: string | null };
  existing: HistoryEntity[];
  newIdPrefix: string;
  requestId: string;
  baseRevision: number;
};
const owners = new WeakMap<Runtime, Set<string>>();
function json(value: unknown): JsonObject {
  try {
    const result: unknown = JSON.parse(JSON.stringify(value));
    object(result);
    return result as JsonObject;
  } catch {
    throw new HistoryError("invalid", "Historian state must be JSON");
  }
}
function state(raw: unknown): State {
  if (raw === null)
    return {
      schema: 1,
      mode: "disabled",
      afterVersion: 0,
      through: null,
      cursor: null,
      active: null,
      epoch: 0,
    };
  object(raw);
  if (
    raw.schema !== 1 ||
    !["disabled", "enabled", "paused"].includes(String(raw.mode))
  )
    throw new HistoryError("unavailable", "Invalid Historian state");
  integer(raw.afterVersion);
  integer(raw.epoch);
  if (raw.through !== null) integer(raw.through);
  if (raw.cursor !== null) text(raw.cursor, 2048);
  if (raw.active !== null) text(raw.active);
  return detached(raw) as State;
}

function artifactRef(raw: unknown): ArtifactHistoryReference {
  object(raw);
  text(raw.sessionId);
  text(raw.conversationId);
  text(raw.strategyId);
  text(raw.digest);
  integer(raw.version, 1);
  integer(raw.ordinal);
  return {
    ...raw,
    sessionId: raw.sessionId,
    conversationId: raw.conversationId,
    strategyId: raw.strategyId,
    digest: raw.digest,
    version: raw.version,
    ordinal: raw.ordinal,
  };
}
// The persisted request is also the source of truth on reopen. host.artifacts
// additionally includes citation-only identities for candidate validation.
function requestMaterials(host: HistoricalPlan): HistoryEvidence[] {
  if (bytes(host) > 96 * 1024 || host.artifacts.length > 64)
    throw new HistoryError(
      "unavailable",
      "Invalid fixed Historian request budget",
    );
  let prompt: unknown;
  try {
    prompt = JSON.parse(host.request.prompt);
  } catch {
    throw new HistoryError("unavailable", "Invalid fixed Historian request");
  }
  object(prompt);
  if (
    !Array.isArray(prompt.batch) ||
    prompt.batch.length < 1 ||
    prompt.batch.length > 16
  )
    throw new HistoryError("unavailable", "Fixed Historian batch unavailable");
  const references = new Set(host.artifacts.map(digest));
  return prompt.batch.map((item: unknown) => {
    object(item);
    object(item.record);
    const ref = artifactRef(item.ref),
      id = digest(ref);
    if (
      !references.has(id) ||
      item.artifactId !== id ||
      digest(item.record) !== ref.digest
    )
      throw new HistoryError(
        "unavailable",
        "Fixed Historian material identity mismatch",
      );
    return { artifactId: id, version: ref.version };
  });
}

/** One lifecycle controller per source Book and live writer. No native Session is opened by construction. */
export function createHistorian(raw: HistorianOptions): Historian {
  const runtime = raw.runtime,
    source = detached(raw.source),
    actor = { id: raw.actor.id, check: raw.actor.check },
    authorize = raw.check,
    targetPolicy = raw.checkEvidence,
    openSession = raw.openSession;
  const {
    namespace,
    strategyId,
    modelKey,
    maxCalls,
    maxAttempts,
    pollMs = 5000,
    batchSize = 8,
    maxInputBytes = 64 * 1024,
  } = raw;
  text(namespace);
  text(strategyId);
  text(modelKey);
  text(actor.id);
  integer(maxCalls, 1);
  integer(maxAttempts, 1);
  integer(pollMs, 100);
  integer(batchSize, 1);
  integer(maxInputBytes, 8192);
  if (
    maxCalls > 32 ||
    batchSize > 16 ||
    maxInputBytes > 96 * 1024 ||
    typeof authorize !== "function" ||
    (targetPolicy !== undefined &&
      targetPolicy !== "source-read" &&
      typeof targetPolicy !== "function") ||
    typeof openSession !== "function" ||
    typeof actor.check !== "function"
  )
    throw new HistoryError("invalid", "Invalid Historian configuration");
  const bookSource = {
    sessionId: source.sessionId,
    conversationId: source.conversationId,
    namespace: strategyId,
  };
  const bookId = digest([
      bookSource.sessionId,
      bookSource.conversationId,
      bookSource.namespace,
    ]),
    prefix = "book-" + bookId + ":",
    controlKey = prefix + "historian",
    headKey = prefix + "head";
  const registry = owners.get(runtime) ?? new Set<string>();
  if (registry.has(bookId))
    throw new HistoryError(
      "conflict",
      "This Runtime already owns the Book Historian controller",
    );
  const store = runtime.records({ namespace });
  let closed = false,
    epoch = 0,
    running = false,
    lastError: string | null = null,
    operation: Promise<HistorianStep> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    abort: AbortController | undefined,
    session: Promise<HistorianSession> | undefined;
  const check =
    (action: HistoryAction | "manage" | "execute", id = actor.id) =>
    () => {
      if (closed && (action === "manage" || action === "execute"))
        throw new HistoryError("denied", "Historian controller closed");
      if (id === actor.id) actor.check();
      try {
        authorize(id, action);
      } catch {
        throw new HistoryError("denied", "Historian authority refused");
      }
    };
  const feed = runtime.artifactHistory(source, strategyId, check("read"));
  const sourceKey = (id: string) => prefix + "source:" + id;
  const evidence = historianEvidence({
    runtime,
    source,
    strategyId,
    store,
    prefix,
    check: (id) => check("read", id),
    uniform: targetPolicy === "source-read",
    checkTarget(id, target) {
      if (targetPolicy === "source-read") return;
      if (!targetPolicy)
        throw new HistoryError(
          "denied",
          "Historian evidence authority required",
        );
      try {
        const decision: unknown = targetPolicy(id, Object.freeze(target));
        if (decision !== undefined) {
          void Promise.resolve(decision).catch(() => {});
          throw new Error("Expected a synchronous evidence check");
        }
      } catch {
        throw new HistoryError(
          "denied",
          "Historian evidence authority refused",
        );
      }
    },
  });
  const evidenceRef = (ref: HistoryEvidence, id = actor.id) =>
    evidence.reference(ref, id);
  const bookOptions: HistoryBookOptions = {
    records: store,
    source: bookSource,
    check: (id, action) => check(action, id)(),
    checkEvidence: evidence.checkEvidence,
    validateEvidence: evidence.validate,
    evidenceKeys: evidence.keys,
    readEvidencePage: evidence.page,
  };
  const book = createHistoryBookService(bookOptions),
    client = book.connect(actor);
  const load = async () => {
    const row = await store.get(controlKey, check("read"));
    return { row, value: state(row.data) };
  };
  const save = async (
    transform: (current: State) => State,
    action: "manage" | "execute",
    event: string,
  ) => {
    for (let tries = 0; tries < 16; tries++) {
      const { row, value } = await load(),
        next = transform(value);
      try {
        await store.commit(
          {
            requestId: "history-control-" + randomUUID(),
            reads: [{ key: controlKey, version: row.version }],
            writes: [{ key: controlKey, data: json(next) }],
            append: [
              {
                stream: prefix + "lifecycle",
                data: {
                  event,
                  epoch: next.epoch,
                  afterVersion: next.afterVersion,
                  active: next.active,
                },
              },
            ],
          },
          check(action),
        );
        return next;
      } catch (e) {
        if ((e as { code?: string }).code !== "conflict") throw e;
      }
    }
    throw new HistoryError("conflict", "Historian control contention");
  };
  const status = async (): Promise<HistorianSnapshot> => {
    const { value } = await load();
    check("read")();
    return detached({
      mode: value.mode,
      afterVersion: value.afterVersion,
      through: value.through,
      active: value.active,
      running,
      lastError,
    });
  };
  const works = async (): Promise<HistoricalWork> =>
    runtime.historicalWork({
      namespace,
      session: await (session ??= openSession()),
      maxPending: 4,
      maxAttempts,
    });
  const getPlan = async (id: string): Promise<Plan> => {
    const data = (await store.get(prefix + "plan:" + id, check("read"))).data;
    object(data);
    object(data.host);
    object(data.host.target);
    object(data.host.request);
    object(data.next);
    if (
      data.id !== id ||
      data.host.id !== id ||
      digest(data.host.source) !== digest(source) ||
      data.host.strategyId !== strategyId ||
      data.host.target.key !== headKey ||
      data.host.request.modelKey !== modelKey ||
      data.host.request.systemPrompt !== HISTORIAN_INSTRUCTIONS ||
      digest(data.host.request.outputTool) !== digest(HISTORY_OUTPUT) ||
      !Array.isArray(data.host.artifacts) ||
      data.host.artifacts.length > 64 ||
      !Array.isArray(data.existing) ||
      data.existing.length > 16
    )
      throw new HistoryError("unavailable", "Historian plan identity mismatch");
    integer(data.host.maxCalls, 1);
    integer(data.host.target.version);
    integer(data.baseRevision);
    integer(data.next.afterVersion);
    text(data.host.request.prompt, 256 * 1024);
    text(data.newIdPrefix);
    text(data.requestId);
    if (data.next.cursor !== null) text(data.next.cursor, 2048);
    const existing = data.existing.length
      ? parseHistoryEdit({
          requestId: "decode",
          baseRevision: 0,
          title: "decode",
          changes: data.existing.map((value) => ({ kind: "put", value })),
        }).changes.map((change) => change.value)
      : [];
    const host: HistoricalPlan = {
      id,
      source,
      strategyId,
      artifacts: data.host.artifacts.map(artifactRef),
      target: { key: headKey, version: data.host.target.version },
      maxCalls: data.host.maxCalls,
      request: {
        modelKey,
        systemPrompt: HISTORIAN_INSTRUCTIONS,
        prompt: data.host.request.prompt,
        outputTool: HISTORY_OUTPUT,
      },
    };
    if (
      !Array.isArray(data.consumed) ||
      data.consumed.length > 16 ||
      data.consumed.some(
        (key) =>
          typeof key !== "string" ||
          !new RegExp("^" + prefix + "consumed:[a-f0-9]{64}$", "u").test(key),
      )
    )
      throw new HistoryError("unavailable", "Invalid consumed-artifact plan");
    return {
      consumed: data.consumed as string[],
      id,
      host,
      next: { afterVersion: data.next.afterVersion, cursor: data.next.cursor },
      existing,
      newIdPrefix: data.newIdPrefix,
      requestId: data.requestId,
      baseRevision: data.baseRevision,
    };
  };
  async function planOne(
    current: State,
    guard: () => void,
  ): Promise<Plan | null> {
    const page = await feed.page({
      limit: batchSize,
      ...(current.cursor
        ? { cursor: current.cursor }
        : {
            afterVersion: current.afterVersion,
            ...(current.through === null ? {} : { through: current.through }),
          }),
      maxBytes: 64 * 1024,
    });
    if (!page.items.length) return null;
    const batch: HistorianMaterial[] = [],
      consumed = new Set<string>();
    let inputBytes = 0;
    for (const item of page.items) {
      const artifact = {
        artifactId: digest(item.ref),
        version: item.ref.version,
      };
      evidence.checkArtifact(actor.id, artifact);
      const record = await feed.read(item.ref);
      evidence.checkArtifact(actor.id, artifact);
      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        !("type" in record) ||
        record.type !== "block" ||
        record.verified !== true ||
        !record.artifacts
      )
        continue;
      if (
        !Array.isArray(record.originalBlockIds) ||
        record.originalBlockIds.some((id) => typeof id !== "string") ||
        !Array.isArray(record.sourceContentVersions) ||
        record.sourceContentVersions.length !== record.originalBlockIds.length
      )
        throw new HistoryError(
          "unavailable",
          "Structured artifact source proof is incomplete",
        );
      const sourceIds = [
        ...record.originalBlockIds,
        ...(Array.isArray(record.contextEntryIds)
          ? record.contextEntryIds
          : []),
      ];
      if (sourceIds.some((id) => typeof id !== "string"))
        throw new HistoryError(
          "unavailable",
          "Invalid artifact source identity",
        );
      const consumedKey = prefix + "consumed:" + digest(record);
      if (
        consumed.has(consumedKey) ||
        (await store.get(consumedKey, guard)).data
      )
        continue;
      consumed.add(consumedKey);
      decodeArtifacts(record.artifacts, sourceIds as string[]);
      const size = bytes(record);
      if (inputBytes + size > maxInputBytes)
        throw new HistoryError(
          "invalid",
          "Fixed artifact batch exceeds Historian input budget; reduce batchSize",
        );
      inputBytes += size;
      batch.push({
        artifactId: artifact.artifactId,
        ref: item.ref,
        record: record as JsonObject,
      });
    }
    const next = {
      afterVersion: page.cursor ? current.afterVersion : page.through,
      cursor: page.cursor,
    };
    if (!batch.length) {
      await save(
        (value) => {
          guard();
          if (value.active || digest(value) !== digest(current))
            throw new HistoryError("conflict", "Historian intake changed");
          return { ...value, ...next };
        },
        "execute",
        "advance-non-structured-artifacts",
      );
      return null;
    }
    // Immutable source registration can be staged before a plan; only publication advances intake.
    for (const item of batch) {
      const key = sourceKey(item.artifactId),
        before = await store.get(key, guard);
      if (before.data) {
        if (digest(before.data.ref) !== item.artifactId)
          throw new HistoryError(
            "unavailable",
            "History source identity conflict",
          );
      } else
        await store.commit(
          {
            requestId: "history-source-" + item.artifactId,
            reads: [{ key, version: 0 }],
            writes: [{ key, data: { ref: { ...item.ref } } }],
            append: [],
          },
          guard,
        );
    }
    const head = await client.open(),
      existing: HistoryEntity[] = [],
      retrieval: { id: string; reason: string }[] = [],
      seen = new Set<string>();
    const collect = async (
      items: readonly { id: string }[],
      reason: string,
    ) => {
      for (const item of items) {
        if (existing.length >= 16) break;
        if (seen.has(item.id)) continue;
        const value = await client.read({
          revision: head.revision,
          id: item.id,
        });
        if (inputBytes + bytes(value) > maxInputBytes) break;
        inputBytes += bytes(value);
        existing.push(value);
        retrieval.push({ id: item.id, reason });
        seen.add(item.id);
      }
    };
    if (head.revision) {
      for (const item of batch) {
        if (existing.length >= 16) break;
        let cursor: string | undefined;
        for (let pages = 0; pages < 2; pages++) {
          const page = await client.related({
            revision: head.revision,
            ref: { artifactId: item.artifactId, version: item.ref.version },
            limit: 16,
            cursor,
          });
          await collect(page.items, "source-overlap");
          if (!page.cursor || existing.length >= 16) break;
          cursor = page.cursor;
        }
      }
      if (existing.length < 16)
        await collect(
          (await client.list({ revision: head.revision, limit: 16 })).items,
          "navigation",
        );
    }
    const references = new Map(
      batch.map((item) => [item.artifactId, item.ref]),
    );
    for (const entry of existing)
      for (const ref of entry.sources) {
        if (!references.has(ref.artifactId))
          references.set(ref.artifactId, await evidenceRef(ref));
      }
    if (references.size > 64)
      throw new HistoryError(
        "invalid",
        "Historian fixed source read set is too large",
      );
    const id = randomUUID(),
      requestId = "history-" + id,
      newIdPrefix = digest(batch.map((item) => item.ref)).slice(0, 16) + ":";
    const host: HistoricalPlan = {
      id,
      source,
      strategyId,
      artifacts: [...references.values()],
      target: {
        key: headKey,
        version: (await store.get(headKey, guard)).version,
      },
      maxCalls,
      request: {
        modelKey,
        systemPrompt: HISTORIAN_INSTRUCTIONS,
        prompt: JSON.stringify({
          baseRevision: head.revision,
          newIdPrefix,
          batch,
          existing,
          retrieval,
        }),
        outputTool: HISTORY_OUTPUT,
      },
    };
    if (bytes(host) > 96 * 1024)
      throw new HistoryError(
        "invalid",
        "Fixed encoded Historian plan exceeds admission budget",
      );
    const plan: Plan = {
      consumed: [...consumed],
      id,
      host,
      next,
      existing,
      newIdPrefix,
      requestId,
      baseRevision: head.revision,
    };
    const control = await load();
    if (digest(control.value) !== digest(current))
      throw new HistoryError("conflict", "Historian intake changed");
    const writes: { key: string; data: JsonObject }[] = [
        { key: prefix + "plan:" + id, data: json(plan) },
        { key: controlKey, data: json({ ...current, active: id }) },
      ],
      reads = [
        { key: prefix + "plan:" + id, version: 0 },
        { key: controlKey, version: control.row.version },
      ];
    await store.commit(
      {
        requestId: "history-plan-" + id,
        reads,
        writes,
        append: [],
        work: [{ key: prefix + "plan:" + id, state: "planned" }],
      },
      guard,
    );
    return plan;
  }
  async function step(): Promise<HistorianStep> {
    const currentEpoch = epoch;
    abort = new AbortController();
    const signal = abort.signal;
    const checkEpoch = () => {
      if (currentEpoch !== epoch || signal.aborted)
        throw new HistoryError("denied", "Historian execution epoch ended");
    };
    const entry = await load();
    checkEpoch();
    if (entry.value.mode !== "enabled") return { kind: entry.value.mode };
    const guard = () => {
      checkEpoch();
      check("execute")();
    };
    guard();
    const plan = entry.value.active
      ? await getPlan(entry.value.active)
      : await planOne(entry.value, guard);
    if (!plan) {
      const after = (await load()).value;
      return {
        kind:
          after.afterVersion !== entry.value.afterVersion ||
          after.cursor !== entry.value.cursor
            ? "advanced"
            : "idle",
      };
    }
    const work = await works();
    guard();
    let result = await work.prepare(plan.host, guard);
    if (result.status === "planned") {
      const materials = requestMaterials(plan.host);
      const requestGuard = () => {
        guard();
        client.checkEvidence(materials);
      };
      const validator = (call: { arguments: JsonObject }) => {
        try {
          historianCandidate(
            call.arguments,
            plan!,
            plan!.host.artifacts,
            plan!.existing,
          );
          return undefined;
        } catch (error) {
          return String(error);
        }
      };
      result = await work.run(plan.id, requestGuard, validator, signal);
    } else if (result.status === "running" || result.status === "unknown") {
      // Reconcile the original child; this path cannot dispatch a model request.
      result = await work.recover(plan.id, guard);
    }
    guard();
    if (result.status !== "completed" || !result.result?.toolCall)
      return {
        kind: "blocked",
        workId: plan.id,
        reason: "Original Historian execution is incomplete",
      };
    const candidate = historianCandidate(
      result.result.toolCall.arguments,
      plan,
      plan.host.artifacts,
      plan.existing,
    );
    const publish: HistoryBookOptions["commitPublication"] = async (
      transaction,
      authority,
    ) => {
      guard();
      const control = await load();
      if (control.value.mode !== "enabled" || control.value.active !== plan!.id)
        throw new HistoryError("conflict", "Historian lane changed");
      const planRow = await store.get(prefix + "plan:" + plan!.id, guard);
      const commit: RuntimeRecordsCommit = {
        ...transaction,
        reads: [
          ...transaction.reads,
          ...plan!.consumed.map((key) => ({ key, version: 0 })),
          { key: controlKey, version: control.row.version },
          { key: prefix + "plan:" + plan!.id, version: planRow.version },
        ],
        writes: [
          ...transaction.writes,
          ...plan!.consumed.map((key) => ({
            key,
            data: { workId: plan!.id, state: "published" },
          })),
          {
            key: controlKey,
            data: json({ ...control.value, ...plan!.next, active: null }),
          },
          {
            key: prefix + "plan:" + plan!.id,
            data: json({ ...plan!, published: true }),
          },
        ],
        work: [{ key: prefix + "plan:" + plan!.id, state: null }],
      };
      return work.publish(plan!.id, commit, () => {
        guard();
        authority();
      });
    };
    try {
      await createHistoryBookService({
        ...bookOptions,
        commitPublication: publish,
      })
        .connect(actor)
        .withAuthority(guard)
        .edit(candidate);
      lastError = null;
      return { kind: "published", workId: plan.id };
    } catch (error) {
      if ((error as { code?: string }).code === "conflict")
        return {
          kind: "blocked",
          workId: plan.id,
          reason: "Book revision changed; original candidate retained",
        };
      throw error;
    }
  }
  const pump = (): Promise<HistorianStep> =>
    (operation ??= (async () => {
      try {
        return await step();
      } catch (error) {
        lastError = String(error);
        throw error;
      } finally {
        operation = undefined;
        abort = undefined;
      }
    })());
  const stop = async () => {
    running = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
    epoch++;
    abort?.abort();
    await operation?.catch(() => {});
  };
  const start = () => {
    check("execute")();
    if (running) return;
    running = true;
    const tick = async () => {
      if (!running || closed) return;
      await pump().catch(() => {});
      if (running && !closed) {
        timer = setTimeout(() => void tick(), pollMs);
        timer.unref();
      }
    };
    void tick();
  };
  const resolve: Historian["resolve"] = async (raw) => {
    const input = detached(raw);
    object(input);
    text(input.requestId);
    text(input.workId);
    text(input.reason, 2048);
    if (
      (input.action !== "skip" && input.action !== "rebase") ||
      typeof input.acknowledgeUnknown !== "boolean"
    )
      throw new HistoryError(
        "invalid",
        "Explicit Historian disposition required",
      );
    const guard = check("manage");
    guard();
    await stop();
    const fingerprint = digest(input),
      receiptKey = prefix + "resolution:" + digest([actor.id, input.requestId]);
    const saved = (await store.get(receiptKey, guard)).data;
    if (saved) {
      if (saved.fingerprint !== fingerprint)
        throw new HistoryError(
          "conflict",
          "Historian disposition request reused",
        );
      const work = await works();
      if (await work.lookup(input.workId, guard))
        await work.recover(input.workId, guard);
      return {
        requestId: input.requestId,
        workId: input.workId,
        action: input.action,
      };
    }
    const control = await load();
    if (control.value.active !== input.workId)
      throw new HistoryError(
        "conflict",
        "Disposition must name the active original work",
      );
    const plan = await getPlan(input.workId),
      planRow = await store.get(prefix + "plan:" + plan.id, guard),
      work = await works();
    const previous = await work.lookup(plan.id, guard);
    if (
      input.action === "rebase" &&
      previous &&
      (previous.status === "unknown" || previous.status === "running")
    )
      throw new HistoryError(
        "unknown",
        "Uncertain work cannot be replanned; reconcile or explicitly skip it",
      );
    const receipt: HistorianResolutionReceipt = {
      requestId: input.requestId,
      workId: input.workId,
      action: input.action,
    };
    const next = {
      ...control.value,
      ...(input.action === "skip" ? plan.next : {}),
      active: null,
      epoch: control.value.epoch + 1,
    };
    const transaction: RuntimeRecordsCommit = {
      requestId:
        "history-resolve-" + digest([bookId, actor.id, input.requestId]),
      reads: [
        ...(input.action === "skip"
          ? plan.consumed.map((key) => ({ key, version: 0 }))
          : []),
        { key: controlKey, version: control.row.version },
        { key: prefix + "plan:" + plan.id, version: planRow.version },
        { key: receiptKey, version: 0 },
      ],
      writes: [
        ...(input.action === "skip"
          ? plan.consumed.map((key) => ({
              key,
              data: { workId: plan.id, state: "skipped" },
            }))
          : []),
        { key: controlKey, data: json(next) },
        {
          key: prefix + "plan:" + plan.id,
          data: json({ ...plan, retired: input }),
        },
        { key: receiptKey, data: json({ fingerprint, receipt }) },
      ],
      append: [
        {
          stream: prefix + "lifecycle",
          data: json({
            event: input.action,
            workId: plan.id,
            reason: input.reason,
            from: {
              afterVersion: control.value.afterVersion,
              cursor: control.value.cursor,
            },
            to: input.action === "skip" ? plan.next : null,
            acknowledgeUnknown: input.acknowledgeUnknown,
          }),
        },
      ],
      work: [{ key: prefix + "plan:" + plan.id, state: null }],
    };
    if (previous)
      await work.retire(
        plan.id,
        { reason: input.reason, acknowledgeUnknown: input.acknowledgeUnknown },
        transaction,
        guard,
      );
    else await store.commit(transaction, guard);
    lastError = null;
    return detached(receipt);
  };
  registry.add(bookId);
  owners.set(runtime, registry);
  return Object.freeze<Historian>({
    book,
    status,
    pump,
    start,
    stop,
    resolve,
    enable: async (input) => {
      const value = detached(input);
      object(value);
      check("manage")();
      await stop();
      const head = await feed.head();
      if (
        value.from !== "future" &&
        value.from !== "catch-up" &&
        value.from !== "backfill"
      )
        throw new HistoryError(
          "invalid",
          "Explicit Historian enable mode required",
        );
      if (value.from === "backfill") {
        integer(value.afterVersion);
        integer(value.through);
        if (value.afterVersion >= value.through || value.through > head)
          throw new HistoryError("invalid", "Invalid fixed backfill interval");
      }
      await save(
        (current) => {
          if (current.active && value.from !== "catch-up")
            throw new HistoryError(
              "conflict",
              "Original Historian work must be reconciled first",
            );
          return {
            ...current,
            mode: "enabled",
            epoch: current.epoch + 1,
            ...(value.from === "future"
              ? { afterVersion: head, through: null, cursor: null }
              : value.from === "backfill"
                ? {
                    afterVersion: value.afterVersion,
                    through: value.through,
                    cursor: null,
                  }
                : {}),
          };
        },
        "manage",
        "enable-" + value.from,
      );
      return status();
    },
    pause: async () => {
      check("manage")();
      await stop();
      await save(
        (current) => ({ ...current, mode: "paused", epoch: current.epoch + 1 }),
        "manage",
        "pause",
      );
    },
    disable: async () => {
      check("manage")();
      await stop();
      await save(
        (current) => ({
          ...current,
          mode: "disabled",
          epoch: current.epoch + 1,
        }),
        "manage",
        "disable",
      );
    },
    close: async () => {
      if (closed) return;
      await stop();
      closed = true;
      registry.delete(bookId);
    },
  });
}
