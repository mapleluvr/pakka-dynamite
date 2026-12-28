import type { ConversationRef, Runtime, ModelDTO } from "@pakka/agent";
import { bindPrimary, type Access, type HistoryPort } from "./primary-actions.ts";
import type {
  DetailedExpandResult,
  DetailedSearchResult,
  DynamiteService,
} from "./pakka-adapter.ts";
import type { Historian, HistorianSnapshot } from "./historian.ts";
import {
  HistoryError,
  type HistoryAnnotation,
  type HistoryClient,
  type HistoryEntity,
  type HistoryEntry,
  type HistoryEvidence,
  type HistoryHead,
} from "./history-contracts.ts";
import type {
  ArtifactsInspection,
  ChangesInspection,
  DynamiteStatus,
  ProjectionInspection,
} from "./runtime.ts";
import type { DynamiteSidekick, SidekickNotice } from "./sidekick.ts";
import {
  createDynamiteSettings,
  DynamiteSettingsError,
  validateDynamiteConfig,
  validateHistorianConfiguration,
  type HistorianConfiguration,
  type DynamiteSettingsRequest,
  type DynamiteSettingsSnapshot,
} from "./settings.ts";

import { sameTarget, type ActionKind } from "./webui/contract.ts";

type Candidates = {
  backgroundCount: number;
  activeCount: number;
  pairCount: number;
  reduceCount: number;
};
type Counts = { blockCount: number; pairCount: number; reduceCount: number };
export type FlushReceipt = {
  ok: boolean;
  message: string;
  artifactVersion?: string;
  applied?: Counts & { blockIds: readonly number[] };
  remaining?: Candidates;
};
export type ActionReceipt = { target: ConversationRef } & (
  | { kind: "flush"; flush: FlushReceipt }
  | { kind: Exclude<ActionKind, "flush"> }
);
export type Interruption = {
  inputId: string;
  entryId: string;
  status: "blocked" | "failed";
  reason: "capacity-exceeded" | "capacity-unknown" | "unspecified";
};

export interface DynamiteSidekickBinding {
  readonly settled: DynamiteSidekick;
  readonly hasMaterialState: boolean;
  readonly hasDelivery: boolean;
}

export interface DynamiteBinding {
  /** Applied bootstrap settings, available even when ordinary frames are held. */
  readonly initialConfig?: DynamiteSettingsSnapshot["config"];
  readonly needsRecovery?: () => boolean;
  readonly interruption?: () => Interruption | null;
  readonly service: DynamiteService;
  readonly models: readonly ModelDTO[];
  readonly execution: {
    readonly mode: "independent" | "conversation";
    readonly maxCalls?: number;
  };
  readonly historian?: Historian;
  readonly sidekick?: DynamiteSidekickBinding;
  /** Opens a read-only Book client bound to the caller's actor & current Book read check. */
  readonly openBook?: (actorId: string, checkRead: () => void) => HistoryClient;
  readonly configureHistory?: (
    config: HistorianConfiguration | null,
    check: () => void,
  ) => Promise<void>;
}

export interface DynamiteSidekickView {
  readonly enabled: boolean;
  readonly hasMaterialState: boolean;
  readonly hasDelivery: boolean;
  readonly threshold: SidekickNotice | null;
  readonly settled: SidekickNotice | null;
}

export interface DynamiteProjectionView extends ProjectionInspection {
  readonly target: ConversationRef;
  readonly available: boolean;
  readonly sidekick: DynamiteSidekickView;
}

export interface DynamiteBookStatusView {
  readonly target: ConversationRef;
  readonly hasPublishedBook: boolean;
  readonly head: HistoryHead | null;
  readonly annotationsCount: number;
  readonly historian: HistorianSnapshot | null;
  readonly config: HistorianConfiguration | null;
}

export interface DynamiteBookListView {
  readonly revision: number;
  readonly items: readonly HistoryEntry[];
  readonly cursor: string | null;
}

export interface DynamiteBookEntityView {
  readonly revision: number;
  readonly entity: HistoryEntity;
  readonly links: readonly {
    readonly id: string;
    readonly title: string;
    readonly kind: HistoryEntity["kind"] | null;
  }[];
  readonly annotations: readonly HistoryAnnotation[];
}

export type DynamiteBookSourceView =
  | {
      readonly status: "ok";
      readonly content: {
        readonly ref: HistoryEvidence;
        readonly text: string;
        readonly offset: number;
        readonly nextOffset: number | null;
        readonly sources: readonly HistoryEvidence[];
      };
    }
  | {
      readonly status: "forbidden" | "unloaded" | "unavailable";
      readonly ref: HistoryEvidence;
      readonly message: string;
    };

export interface DynamiteConversationListItem {
  readonly ref: ConversationRef;
  readonly name: string;
  readonly archived: boolean;
  readonly available: boolean;
  readonly summary: {
    readonly applicationMode: "only-force-push" | "automatic";
    readonly autoCompress: boolean;
    readonly forceThresholdPercentage: number | null;
    readonly occupancyPercent: number | null;
    readonly occupancyTokens: number | null;
    readonly contextWindow: number | null;
    readonly queueCount: number;
    readonly committedBlocks: number;
    readonly compression: "idle" | "in flight";
    readonly bookMode: "disabled" | "enabled" | "paused" | null;
  } | null;
}

export interface DynamiteConversationListView {
  readonly items: readonly DynamiteConversationListItem[];
  readonly truncated: boolean;
}

export interface DynamiteAppClient {
  listConversations(query?: string): Promise<DynamiteConversationListView>;
}

export interface DynamiteWorkbenchView extends DynamiteSettingsSnapshot {
  readonly target: ConversationRef;
  readonly canConfigure: boolean;
  readonly modelsTruncated: boolean;
  readonly available: boolean;
  readonly models: readonly Pick<
    ModelDTO,
    | "key"
    | "name"
    | "available"
    | "contextWindow"
    | "maxOutputTokens"
    | "thinkingLevels"
  >[];
  readonly execution: DynamiteBinding["execution"] | null;
  readonly status: (DynamiteStatus & {
    application?: {
      artifactVersion: string;
      candidates: Candidates;
      eligible: Counts;
      estimatedNetTokens: number;
    };
  }) | null;
  readonly interruption: Interruption | null;
  readonly historian: HistorianSnapshot | null;
  readonly error: string | null;
}

export interface DynamiteWorkbenchOptions {
  readonly runtime: Runtime;
  /** Already-bound read port: inspecting work must not prepare execution or resolve credentials. */
  readonly history?: (target: ConversationRef) => HistoryPort | null;
  /** Host assembles governed services. This port never carries native registries or credentials. */
  readonly resolve: (
    target: ConversationRef,
  ) => Promise<DynamiteBinding | null>;
  /** Optional administrator restriction. Personal-mode assembly omits this check. */
  readonly checkModel?: (
    actorId: string,
    target: ConversationRef,
    modelKey: string,
  ) => void;
  readonly namespace?: string;
}

function emptySidekick(enabled = false): DynamiteSidekickView {
  return {
    enabled,
    hasMaterialState: false,
    hasDelivery: false,
    threshold: null,
    settled: null,
  };
}

/** Conversation configuration and UI adaptation live with the domain. */
export function createDynamiteWorkbench(options: DynamiteWorkbenchOptions) {
  const settings = createDynamiteSettings({
    records: options.runtime.records({
      namespace: options.namespace ?? "dynamite.webui.settings",
    }),
    defaults: { enabled: false },
  });
  const applied = new WeakMap<DynamiteService, number>();
  const applications = new WeakMap<DynamiteService, Promise<void>>();
  async function apply(
    binding: DynamiteBinding,
    snapshot: DynamiteSettingsSnapshot,
    check: () => void,
  ) {
    const previous = applications.get(binding.service) ?? Promise.resolve();
    const operation = previous
      .catch(() => {})
      .then(async () => {
        check();
        if ((applied.get(binding.service) ?? -1) >= snapshot.version) return;
        await binding.configureHistory?.(snapshot.history, check);
        check();
        binding.service.configure({
          ...snapshot.config,
          compressionModel: snapshot.config.compressionModel,
          compressionThinkingLevel: snapshot.config.compressionThinkingLevel,
        });
        applied.set(binding.service, snapshot.version);
      });
    applications.set(binding.service, operation);
    return operation;
  }
  async function summarizeConversation(
    ref: ConversationRef,
    check: () => void,
  ): Promise<{
    available: boolean;
    summary: DynamiteConversationListItem["summary"];
  }> {
    check();
    const binding = await options.resolve(ref);
    check();
    if (!binding) return { available: false, summary: null };
    try {
      const cfg = binding.service.config();
      const status = await binding.service.status();
      check();
      const hist = binding.historian ? await binding.historian.status() : null;
      check();
      return {
        available: true,
        summary: {
          applicationMode: cfg.applicationMode,
          autoCompress: cfg.autoCompress,
          forceThresholdPercentage: cfg.forceThresholdPercentage,
          occupancyPercent: status.occupancy?.percent ?? null,
          occupancyTokens: status.occupancy?.tokens ?? null,
          contextWindow: status.occupancy?.contextWindow ?? null,
          queueCount: status.queue.count,
          committedBlocks: status.blocks.count,
          compression: status.compression,
          bookMode: hist?.mode ?? null,
        },
      };
    } catch {
      return { available: true, summary: null };
    }
  }
  return Object.freeze({
    /** Trusted startup explicitly restores settings before it admits work; page reads remain read-only. */
    async restore(target: ConversationRef, check: () => void) {
      check();
      const binding = await options.resolve(target);
      check();
      const snapshot = await settings.bind(target, "bootstrap", check).read();
      check();
      if (binding && snapshot.version > 0)
        await apply(binding, snapshot, check);
    },
    summarizeConversation,
    bind(
      target: ConversationRef,
      actorId: string,
      check: Access,
      blockedInput?: (entryId: string) => Promise<string | undefined>,
    ) {
      const ref = structuredClone(target);
      const valid: Access = (permission, dispatch) => {
        check(permission, dispatch);
        if (
          !options.runtime
            .view()
            .conversations.some(row => sameTarget(row, ref))
        )
          throw Error("Conversation binding changed");
      };
      const reader = settings.bind(ref, actorId, () => valid("read"));
      const writer = settings.bind(ref, actorId, () => valid("manage"));
      async function resolved(permission: "read" | "manage") {
        valid(permission);
        const binding = await options.resolve(ref);
        valid(permission);
        return binding;
      }
      async function interruptionFor(binding: DynamiteBinding): Promise<Interruption | null> {
        // Pocket inputs bypass Host Client events. Correlate either source to the
        // latest placed input in this exact Conversation; a partial page can miss it.
        const guard = () => valid("read");
        const revision = options.runtime.observationRevision(ref, guard);
        const preview = await options.runtime.previewConversation(ref, guard, { limit: 32, maxBytes: 65536 });
        guard();
        if (!sameTarget(preview.ref, ref)) return null;
        const entry = [...preview.entries].reverse().find(row => row.messages.some(m => m.role === "user"));
        if (!entry || entry.conversationId !== ref.conversationId) return null;
        const direct = binding.interruption?.();
        if (direct && direct.entryId === entry.id)
          return revision === options.runtime.observationRevision(ref, guard) ? direct : null;
        const inputId = await blockedInput?.(entry.id);
        guard();
        return inputId && revision === options.runtime.observationRevision(ref, guard)
          ? { inputId, entryId: entry.id, status: "blocked", reason: "unspecified" } : null;
      }
      function bookClient(binding: DynamiteBinding): HistoryClient | null {
        if (binding.openBook) {
          return binding.openBook(actorId, () => valid("read"));
        }
        if (binding.historian) {
          return binding.historian.book.connect({
            id: actorId,
            check: () => valid("read"),
          });
        }
        return null;
      }
      async function read(modelQuery = ""): Promise<DynamiteWorkbenchView> {
        if (typeof modelQuery !== "string" || modelQuery.length > 256)
          throw Error("Invalid model search");
        const snapshot = await reader.read();
        valid("read");
        const binding = await resolved("read");
        let status: DynamiteStatus | null = null,
          historian: HistorianSnapshot | null = null,
          error: string | null = null;
        if (binding) {
          try {
            // Older services ignore the optional ordinary-application preview.
            const service: { status(options: { application: true }): Promise<DynamiteStatus> } = binding.service;
            status = await service.status({ application: true });
          } catch {
            valid("read");
            status = await binding.service.status().catch(() => null);
            if (!status) error = "当前工作状态暂不可用";
          }
          valid("read");
          if (binding.needsRecovery?.()) error = "原压缩工作仍待核对，请检查原任务后再恢复。";
          if (binding.historian) {
            try {
              historian = await binding.historian.status();
            } catch {
              error = error ?? "暂时无法读取记史状态";
            }
          }
        }
        valid("read");
        const interruption = binding && (blockedInput || binding.interruption)
          ? await interruptionFor(binding).catch(() => null) : null;
        valid("read");
        let canConfigure = true;
        try {
          valid("manage");
        } catch {
          canConfigure = false;
        }
        const matching = (binding?.models ?? []).filter((model) =>
          `${model.key} ${model.name}`
            .toLowerCase()
            .includes(modelQuery.toLowerCase()),
        );
        return structuredClone({
          ...snapshot,
          ...(snapshot.version === 0 && binding
            ? { config: !status && binding.initialConfig ? binding.initialConfig : binding.service.config() }
            : {}),
          target: ref,
          available: !!binding,
          canConfigure,
          modelsTruncated: matching.length > 128,
          models: matching
            .slice(0, 128)
            .map(
              ({
                key,
                name,
                available,
                contextWindow,
                maxOutputTokens,
                thinkingLevels,
              }) => ({
                key,
                name,
                available,
                contextWindow,
                maxOutputTokens,
                ...(thinkingLevels ? { thinkingLevels } : {}),
              }),
            ),
          execution: binding?.execution ?? null,
          status,
          interruption,
          historian,
          error,
        });
      }
      async function projection(input?: {
        offset?: number;
        limit?: number;
      }): Promise<DynamiteProjectionView> {
        const binding = await resolved("read");
        if (!binding) {
          const snapshot = await reader.read();
          valid("read");
          return structuredClone({
            target: ref,
            available: false,
            applicationMode: snapshot.config.applicationMode,
            autoCompress: snapshot.config.autoCompress,
            enabled: snapshot.config.enabled,
            forceThresholdPercentage: snapshot.config.forceThresholdPercentage,
            threshold: snapshot.config.threshold,
            occupancy: null,
            requestEstimate: 0,
            forceLimitTokens: null,
            forceOver: false,
            compression: "idle",
            blocks: {
              committedCount: 0,
              committedIds: [],
              candidateCount: 0,
              candidateIds: [],
              throughStep: 0,
            },
            queue: {
              count: 0,
              tokens: 0,
              thresholdTokens: snapshot.config.queueThresholdTokens,
              reduceCount: 0,
              changeCount: 0,
            },
            protectedTail: {
              steps: snapshot.config.protectedTail.steps,
              tokens: snapshot.config.protectedTail.tokens,
              entryCount: 0,
            },
            totalEntries: 0,
            totalSpans: 0,
            offset: 0,
            nextOffset: null,
            spans: [],
            lastTrigger: null,
            sidekick: emptySidekick(snapshot.config.sidekick),
          });
        }
        const inspected = await binding.service.inspectProjection(input);
        valid("read");
        const cfg = binding.service.config();
        let sidekick: DynamiteSidekickView = emptySidekick(cfg.sidekick);
        if (binding.sidekick) {
          let threshold: SidekickNotice | null = null;
          let settled: SidekickNotice | null = null;
          try {
            settled = await binding.sidekick.settled.current();
          } catch {
            threshold = null;
            settled = null;
          }
          valid("read");
          sidekick = {
            enabled: cfg.sidekick,
            hasMaterialState: binding.sidekick.hasMaterialState,
            hasDelivery: binding.sidekick.hasDelivery,
            threshold,
            settled,
          };
        }
        return structuredClone({
          ...inspected,
          target: ref,
          available: true,
          sidekick,
        });
      }
      async function changes(): Promise<ChangesInspection> {
        const binding = await resolved("read");
        if (!binding) {
          const snapshot = await reader.read();
          valid("read");
          return structuredClone({
            applicationMode: snapshot.config.applicationMode,
            ctxCompressEnabled:
              snapshot.config.applicationMode === "only-force-push",
            compressions: [],
            reduces: [],
            backgroundCandidates: [],
          });
        }
        const result = await binding.service.inspectChanges();
        valid("read");
        return structuredClone(result);
      }
      async function search(input: {
        query: string;
        mode?: "lexical" | "exact";
        limit?: number;
        maxChars?: number;
        cursor?: string;
        includeResident?: boolean;
      }): Promise<DetailedSearchResult> {
        const binding = await resolved("read");
        if (!binding) {
          return {
            indexComplete: true,
            scanComplete: true,
            nextCursor: null,
            sourceGroups: [],
            derivedNav: [],
          };
        }
        const result = binding.service.searchDetailed({
          query: input.query,
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.maxChars !== undefined ? { maxChars: input.maxChars } : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.includeResident !== undefined
            ? { includeResident: input.includeResident }
            : {}),
        });
        valid("read");
        return structuredClone(result);
      }
      async function expand(input: {
        id: string;
        version: string;
        offset?: number;
        limit?: number;
      }): Promise<DetailedExpandResult> {
        const binding = await resolved("read");
        if (!binding)
          throw Error("Dynamite is not assembled for this Conversation");
        const result = binding.service.expandDetailed({
          id: input.id,
          version: input.version,
          ...(input.offset !== undefined ? { offset: input.offset } : {}),
          ...(input.limit !== undefined
            ? { limit: Math.min(16000, Math.max(1, input.limit)) }
            : { limit: 8000 }),
        });
        valid("read");
        return structuredClone(result);
      }
      async function artifacts(input?: {
        offset?: number;
        limit?: number;
      }): Promise<ArtifactsInspection> {
        const binding = await resolved("read");
        if (!binding) {
          return { total: 0, offset: 0, nextOffset: null, items: [] };
        }
        const result = await binding.service.inspectArtifacts(input);
        valid("read");
        return structuredClone(result);
      }
      async function bookStatus(): Promise<DynamiteBookStatusView> {
        const snapshot = await reader.read();
        valid("read");
        const binding = await resolved("read");
        if (!binding) {
          return structuredClone({
            target: ref,
            hasPublishedBook: false,
            head: null,
            annotationsCount: 0,
            historian: null,
            config: snapshot.history,
          });
        }
        const historian = binding.historian
          ? await binding.historian.status()
          : null;
        valid("read");
        const client = bookClient(binding);
        if (!client) {
          return structuredClone({
            target: ref,
            hasPublishedBook: false,
            head: null,
            annotationsCount: 0,
            historian,
            config: snapshot.history,
          });
        }
        try {
          const observed = await client.observe();
          valid("read");
          if (observed.revision <= 0) {
            return structuredClone({
              target: ref,
              hasPublishedBook: false,
              head: null,
              annotationsCount: observed.annotations,
              historian,
              config: snapshot.history,
            });
          }
          const head = await client.open(observed.revision);
          client.checkPublication(head);
          valid("read");
          return structuredClone({
            target: ref,
            hasPublishedBook: true,
            head,
            annotationsCount: observed.annotations,
            historian,
            config: snapshot.history,
          });
        } catch (error) {
          valid("read");
          if (error instanceof HistoryError && error.code === "unavailable") {
            return structuredClone({
              target: ref,
              hasPublishedBook: false,
              head: null,
              annotationsCount: 0,
              historian,
              config: snapshot.history,
            });
          }
          throw error;
        }
      }
      async function bookList(input?: {
        revision?: number;
        kind?: HistoryEntity["kind"];
        query?: string;
        cursor?: string;
        limit?: number;
      }): Promise<DynamiteBookListView> {
        const binding = await resolved("read");
        const client = binding ? bookClient(binding) : null;
        if (!client) return { revision: 0, items: [], cursor: null };
        const limit = Math.min(64, Math.max(1, Math.trunc(input?.limit ?? 24)));
        const query = input?.query?.trim() ?? "";
        const observed = await client.observe();
        valid("read");
        if (observed.revision <= 0) {
          return { revision: 0, items: [], cursor: null };
        }
        const revision = input?.revision ?? observed.revision;
        const page = query
          ? await client.search({
              revision,
              query,
              ...(input?.cursor ? { cursor: input.cursor } : {}),
              limit,
            })
          : await client.list({
              revision,
              ...(input?.cursor ? { cursor: input.cursor } : {}),
              limit,
            });
        client.checkPublication(page);
        valid("read");
        const items = input?.kind
          ? page.items.filter((item) => item.kind === input.kind)
          : page.items;
        return structuredClone({
          revision: page.revision,
          items,
          cursor: page.cursor,
        });
      }
      async function bookEntity(input: {
        revision: number;
        id: string;
      }): Promise<DynamiteBookEntityView> {
        const binding = await resolved("read");
        const client = binding ? bookClient(binding) : null;
        if (!client) throw Error("History Book is not available");
        const entity = await client.read({
          revision: input.revision,
          id: input.id,
        });
        client.checkPublication(entity);
        valid("read");
        const links: {
          id: string;
          title: string;
          kind: HistoryEntity["kind"] | null;
        }[] = [];
        for (const linkId of entity.links.slice(0, 32)) {
          try {
            const linked = await client.read({
              revision: input.revision,
              id: linkId,
            });
            client.checkPublication(linked);
            links.push({ id: linked.id, title: linked.title, kind: linked.kind });
          } catch {
            links.push({ id: linkId, title: linkId, kind: null });
          }
        }
        let annotations: HistoryAnnotation[] = [];
        try {
          const annPage = await client.annotations({
            revision: input.revision,
            limit: 64,
          });
          client.checkPublication(annPage);
          annotations = annPage.items.filter((a) => a.targetId === entity.id);
        } catch {
          annotations = [];
        }
        valid("read");
        return structuredClone({
          revision: input.revision,
          entity,
          links,
          annotations,
        });
      }
      async function bookSource(input: {
        ref: HistoryEvidence;
        offset?: number;
        limit?: number;
      }): Promise<DynamiteBookSourceView> {
        const binding = await resolved("read");
        const client = binding ? bookClient(binding) : null;
        const evRef: HistoryEvidence = {
          artifactId: input.ref.artifactId,
          version: input.ref.version,
          ...(input.ref.locator !== undefined
            ? { locator: input.ref.locator }
            : {}),
        };
        if (!client) {
          return {
            status: "unavailable",
            ref: evRef,
            message: "History Book 服务当前未装配。",
          };
        }
        try {
          const content = await client.source({
            ref: evRef,
            offset: Math.max(0, Math.trunc(input.offset ?? 0)),
            limit: Math.min(16000, Math.max(1, Math.trunc(input.limit ?? 8000))),
          });
          client.checkPublication(content);
          valid("read");
          return structuredClone({
            status: "ok",
            content: {
              ref: content.ref,
              text: content.text,
              offset: content.offset,
              nextOffset: content.nextOffset,
              sources: content.sources ?? [],
            },
          });
        } catch (error) {
          // Ensure the actor still holds Book read permission before returning split-auth status.
          valid("read");
          const code = (error as { code?: string } | null)?.code;
          const rawMsg = error instanceof Error ? error.message : String(error);
          if (code === "denied" || /denied|forbidden|refused/i.test(rawMsg)) {
            return {
              status: "forbidden",
              ref: evRef,
              message:
                "无权读取原消息来源（History Book 与原始轨迹独立鉴权；Book 正文仍可继续阅读）。",
            };
          }
          if (code === "unloaded" || /unloaded|not loaded|archived/i.test(rawMsg)) {
            return {
              status: "unloaded",
              ref: evRef,
              message:
                "原 Session 当前未加载，可在「管理 Session 与对话」重新打开后再按固定版本回读。",
            };
          }
          return {
            status: "unavailable",
            ref: evRef,
            message:
              "所引固定版本来源已不可得，不会以当前已编辑投影替代原引用。",
          };
        }
      }
      async function save(raw: DynamiteSettingsRequest) {
        const input = {
          ...structuredClone(raw),
          history: validateHistorianConfiguration(raw.history),
          config: validateDynamiteConfig(raw.config),
        };
        const binding = await resolved("manage");
        if (!binding)
          throw Error("Dynamite is not assembled for this Conversation");
        const models = [
          input.history?.modelKey,
          input.config.compressionModel,
          ...input.config.compressionFallbackModels,
        ].filter((v): v is string => !!v);
        for (const key of models) {
          if (
            !binding.models.some(
              (model) => model.key === key && model.available,
            )
          )
            throw new DynamiteSettingsError(
              "invalid",
              "所选模型当前不可用，请重新选择",
            );
          options.checkModel?.(actorId, ref, key);
        }
        if (
          binding.execution.mode === "conversation" &&
          input.config.compressionFormat !== "tool"
        )
          throw new DynamiteSettingsError("invalid", "连续纠错需要结构化产物");
        const receipt = await writer.save(input);
        // Re-read current state: an old receipt never rolls a later saved configuration back.
        try {
          const current = await writer.read();
          valid("manage");
          await apply(binding, current, () => valid("manage"));
          valid("manage");
        } catch {
          throw new DynamiteSettingsError(
            "unknown",
            "Configuration saved; runtime application needs reconciliation",
          );
        }
        return receipt;
      }
      async function action(kind: ActionKind): Promise<ActionReceipt> {
        const binding = await resolved("manage");
        valid("manage");
        if (!binding)
          throw Error("Dynamite is not assembled for this Conversation");
        switch (kind) {
          case "compress":
            await binding.service.compress();
            break;
          case "flush": {
            const flush: FlushReceipt = await binding.service.flush();
            valid("manage");
            // Publish the original decision. A separate view read can fail or see a later version.
            return { target: structuredClone(ref), kind, flush };
          }
          case "cancel":
            binding.service.cancelCompression();
            break;
          case "recover":
            await binding.service.recover();
            break;
          default:
            if (!binding.historian)
              throw Error("Historian is not assembled for this Conversation");
            if (kind === "history-enable") {
              await binding.historian.enable({ from: "future" });
              valid("manage");
              binding.historian.start();
            } else if (kind === "history-pause")
              await binding.historian.pause();
            else await binding.historian.disable();
        }
        valid("manage");
        return { target: structuredClone(ref), kind };
      }
      async function reconcile(requestId: string) {
        const original = await reader.receipt(requestId);
        if (!original) return null;
        const binding = await resolved("manage");
        if (!binding) throw Error("Dynamite is unavailable");
        await apply(binding, await writer.read(), () => valid("manage"));
        valid("manage");
        return original;
      }
      return Object.freeze({
        check: valid,
        read,
        projection,
        changes,
        search,
        expand,
        artifacts,
        bookStatus,
        bookList,
        bookEntity,
        bookSource,
        save,
        receipt: reader.receipt,
        reconcile,
        action,
        ...bindPrimary(options.runtime, ref, actorId, valid, options.history),
      });
    },
  });
}
export type DynamiteWorkbenchClient = ReturnType<
  ReturnType<typeof createDynamiteWorkbench>["bind"]
>;
