import { createHistorianSession, type HistorianSession } from "@pakka/agent";
import { join, dirname } from "node:path";
import { createHistorian, type Historian } from "./historian.ts";
import type { HistorianConfiguration } from "./settings.ts";
import type {
  Runtime,
  Host,
  ConversationRef,
  InferencePolicy,
} from "@pakka/agent";
import type {
  PocketServiceContext,
  ExtensionService,
} from "@pakka/webui/backend";
import {
  createDynamite,
  DEFAULT_STRATEGY_ID,
  type DynamiteService,
} from "./pakka-adapter.ts";
import { createDynamiteSettings } from "./settings.ts";
import {
  createDynamiteWorkbench,
  type DynamiteWorkbenchClient,
} from "./workbench.ts";
import type { DynamiteConfig } from "./config.ts";

export interface DynamitePluginOptions {
  readonly defaults?: Partial<DynamiteConfig>;
  readonly compressionSession?: { readonly maxCalls: number };
  /** Explicit administrator restriction; omit for personal mode and unrestricted collaboration. */
  readonly modelKeys?: readonly string[];
}
/** Trusted assembly of the domain service; no native model registry or credentials enter this plugin. */
export function createDynamitePlugin(options: DynamitePluginOptions = {}) {
  const domains = new WeakMap<Runtime, ReturnType<typeof domain>>();
  // The Host retains principal registration across Conversation configuration changes.
  const owners = new WeakMap<Host, ReturnType<Host["connect"]>>();
  function domain(runtime: Runtime) {
    const services = new Map<
      string,
      {
        target: ConversationRef;
        service: DynamiteService;
        historian?: Historian;
        configureHistory: (
          config: HistorianConfiguration | null,
          check: () => void,
        ) => Promise<void>;
      }
    >();
    const workbench = createDynamiteWorkbench({
      runtime,
      resolve: async (target) => {
        const row = services.get(target.conversationId);
        if (!row || row.target.incarnation !== target.incarnation) return null;
        const check = () => {
          if (
            !runtime
              .view()
              .conversations.some(
                (ref) =>
                  ref.conversationId === target.conversationId &&
                  ref.incarnation === target.incarnation,
              )
          )
            throw Error("Conversation binding changed");
        };
        await runtime.prepareExecution(target, check);
        const models = await runtime.modelChoices();
        check();
        return {
          service: row.service,
          historian: row.historian,
          configureHistory: row.configureHistory,
          models: models.filter(
            (model) =>
              !options.modelKeys || options.modelKeys.includes(model.key),
          ),
          execution: options.compressionSession
            ? {
                mode: "conversation" as const,
                maxCalls: options.compressionSession.maxCalls,
              }
            : { mode: "independent" as const },
        };
      },
    });
    return { services, workbench };
  }
  function get(runtime: Runtime) {
    let value = domains.get(runtime);
    if (!value) {
      value = domain(runtime);
      domains.set(runtime, value);
    }
    return value;
  }
  const policies: readonly InferencePolicy[] = [
    {
      strategyId: DEFAULT_STRATEGY_ID,
      modelKeys: options.modelKeys ?? null,
      maxCalls: 0,
      maxJobCalls: 128,
      maxOutputTokens: 65536,
      timeoutMs: 300000,
    },
  ];
  async function setupConversation({
    runtime,
    target,
    host,
  }: {
    runtime: Runtime;
    target: ConversationRef;
    host: Host;
  }) {
    const state = get(runtime);
    const check = () => {
      if (
        !runtime
          .view()
          .conversations.some(
            (ref) =>
              ref.conversationId === target.conversationId &&
              ref.incarnation === target.incarnation,
          )
      )
        throw Error("Conversation binding changed");
    };
    const saved = await createDynamiteSettings({
      records: runtime.records({ namespace: "dynamite.webui.settings" }),
    })
      .bind(target, "bootstrap", check)
      .read();
    check();
    let owner = owners.get(host);
    if (!owner) {
      owner = host.connect("dynamite", [
        "real_context.write",
        "context_artifacts.write",
        "model.infer",
      ]);
      owners.set(host, owner);
    }
    owner.activateStrategy({
      id: DEFAULT_STRATEGY_ID,
      hooks: ["real_context.write", "context_artifacts.write"],
    });
    let service: DynamiteService;
    let historySession: Promise<HistorianSession> | undefined,
      historyKey = "",
      historian: Historian | undefined;
    const configureHistory = async (
      config: HistorianConfiguration | null,
      authority: () => void,
    ) => {
      authority();
      check();
      const next = JSON.stringify(config);
      if (next === historyKey) return;
      await historian?.close();
      historian = undefined;
      authority();
      check();
      if (config) {
        historian = createHistorian({
          runtime,
          source: target,
          namespace: "dynamite.books",
          strategyId: DEFAULT_STRATEGY_ID,
          actor: { id: "dynamite-historian", check },
          check: () => check(),
          checkEvidence: "source-read",
          ...config,
          openSession: () =>
            (historySession ??= createHistorianSession({
              storageDir: join(
                dirname(runtime.view().sessionFile),
                "dynamite-historian",
                target.conversationId,
              ),
              toolCallingTolerance: 3,
              unresolvedErrorTolerance: 4,
            })),
        });
        const status = await historian.status();
        authority();
        check();
        if (status.mode === "enabled") historian.start();
      }
      historyKey = next;
      const row = state.services.get(target.conversationId);
      if (row) row.historian = historian;
    };
    try {
      service = createDynamite(owner.bindStrategy(DEFAULT_STRATEGY_ID), {
        config: saved.version
          ? saved.config
          : {
              autoCompress: false,
              compressionFormat: "tool",
              compressionFallbackToSessionModel: false,
              ...options.defaults,
            },
        compressionSession: options.compressionSession,
      });
      state.services.set(target.conversationId, {
        target,
        service,
        configureHistory,
      });
      await configureHistory(saved.history, check);
    } catch (error) {
      await historian?.close();
      if (historySession) await (await historySession).close();
      state.services.delete(target.conversationId);
      service!?.dispose();
      owner.deactivateStrategy(DEFAULT_STRATEGY_ID);
      throw error;
    }
    return async () => {
      if (state.services.get(target.conversationId)?.service === service)
        state.services.delete(target.conversationId);
      await historian?.close();
      if (historySession) await (await historySession).close();
      service.dispose();
      await service.waitForCompression();
      try {
        owner.deactivateStrategy(DEFAULT_STRATEGY_ID);
      } catch {
        /* Identity rotation has already released the old lease. */
      }
    };
  }
  function service(
    context: PocketServiceContext & {
      runtimeFor?: (target: ConversationRef) => Runtime;
    },
  ): ExtensionService<DynamiteWorkbenchClient> {
    return {
      permission: "read",
      bind(actor, target, check) {
        if (!target) throw Error("Dynamite requires a Conversation target");
        const runtime = context.runtimeFor?.(target) ?? context.runtime;
        const person = context.people.current(actor);
        return get(runtime).workbench.bind(target, person.id, (permission) => {
          check();
          context.people.check(actor, permission, context.people.resourceId(target));
        });
      },
    };
  }
  return Object.freeze({ policies, setupConversation, service });
}
