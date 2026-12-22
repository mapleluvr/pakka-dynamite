import type { ConversationRef, Runtime, ModelDTO } from "@pakka/agent";
import { bindPrimary, type Access, type HistoryPort } from "./primary-actions.ts";
import type { DynamiteService } from "./pakka-adapter.ts";
import type { Historian, HistorianSnapshot } from "./historian.ts";
import type { DynamiteStatus } from "./runtime.ts";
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

export interface DynamiteBinding {
  readonly interruption?: () => Interruption | null;
  readonly service: DynamiteService;
  readonly models: readonly ModelDTO[];
  readonly execution: {
    readonly mode: "independent" | "conversation";
    readonly maxCalls?: number;
  };
  readonly historian?: Historian;
  readonly configureHistory?: (
    config: HistorianConfiguration | null,
    check: () => void,
  ) => Promise<void>;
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
            ? { config: binding.service.config() }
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
