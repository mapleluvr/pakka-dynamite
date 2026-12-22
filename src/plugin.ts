import { createHistorianSession, type RuntimeContextSource, type ToolInvocationScope, type HistorianSession } from "@pakka/agent";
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
  createDynamiteTools,
  DEFAULT_STRATEGY_ID,
  type DynamiteOptions,
  type DynamiteService,
} from "./pakka-adapter.ts";
import { createDynamiteSettings } from "./settings.ts";
import {
  createDynamiteWorkbench,
  type DynamiteWorkbenchClient,
  type Interruption,
} from "./workbench.ts";
import type { DynamiteConfig } from "./config.ts";
import { sameTarget } from "./webui/contract.ts";
import type { ContextIndex } from "./context-retrieval.ts";
import { createDynamiteSidekick, type DynamiteSidekick, type SidekickDelivery } from "./sidekick.ts";

export interface DynamitePluginOptions {
  readonly feedback?: DynamiteOptions["feedback"];
  /** Dedicated per-Conversation index, including its lifecycle, is owned by this integrator. */
  readonly contextIndex?: (target: ConversationRef) => ContextIndex;
  readonly profiles?: readonly string[];
  readonly materialState?: (target: ConversationRef, check: () => void) => Promise<{revision: string; needsAttention: boolean; description: string; taskComplete?: boolean}>;
  /** Explicit host transport; omission provides passive request hints only. */
  readonly sidekickDelivery?: (target: ConversationRef, check: () => void) => SidekickDelivery;
  readonly defaults?: Partial<DynamiteConfig>;
  readonly compressionSession?: { readonly maxCalls: number };
  /** Explicit administrator restriction; omit for personal mode and unrestricted collaboration. */
  readonly modelKeys?: readonly string[];
}
/** Trusted assembly of the domain service; no native model registry or credentials enter this plugin. */
export function createDynamitePlugin(options: DynamitePluginOptions = {}) {
  const domains = new WeakMap<Runtime, ReturnType<typeof domain>>();
  const bindings = new Set<{ target: ConversationRef; service: DynamiteService; sidekick: DynamiteSidekick; check: () => void; invocation: (scope: ToolInvocationScope) => void }>();
  const tools = createDynamiteTools(scope => {
    if (!scope) throw Error("Missing tool invocation scope");
    for (const row of bindings) {
      try { row.check(); row.invocation(scope); } catch { continue; }
      return row.service;
    }
    throw Error("No authorized Dynamite service for this invocation");
  });
  const contextSource: RuntimeContextSource = {
    id: 'dynamite.sidekick', version: 1, profiles: options.profiles ?? ['default'],
    async render({target,signal}) {
      const row = [...bindings].find(item => item.target.sessionId === target.sessionId && item.target.conversationId === target.conversationId && item.target.incarnation === target.incarnation);
      if (!row) return {text:null,check(){}};
      row.check();signal?.throwIfAborted();
      if (!row.service.config().sidekick) return {text:null,check:row.check};
      // Consumption and pressure share a request-local carrier in the projector.
      // Only the independently authorized settled event uses the follow-up channel.
      const notice = await row.sidekick.current();
      row.check();signal?.throwIfAborted();
      return {text:notice && notice.delivery!=='delivered' ? notice.text : null,check:()=>{row.check();signal?.throwIfAborted();if(!row.service.config().sidekick)throw Error('Sidekick disabled before dispatch');}};
    },
  };
  // The Host retains principal registration across Conversation configuration changes.
  const owners = new WeakMap<Host, ReturnType<Host["connect"]>>();
  function domain(runtime: Runtime) {
    const services = new Map<
      string,
      {
        target: ConversationRef;
        service: DynamiteService;
        interruption: () => Interruption | null;
        historian?: Historian;
        configureHistory: (
          config: HistorianConfiguration | null,
          check: () => void,
        ) => Promise<void>;
      }
    >();
    const workbench = createDynamiteWorkbench({
      runtime,
      history(target) {
        const row = services.get(target.conversationId);
        return row && sameTarget(row.target,target) ? row.service : null;
      },
      resolve: async (target) => {
        const row = services.get(target.conversationId);
        if (!row || !sameTarget(row.target, target)) return null;
        const check = () => {
          if (
            !runtime
              .view()
              .conversations.some(ref => sameTarget(ref, target))
          )
            throw Error("Conversation binding changed");
        };
        await runtime.prepareExecution(target, check);
        const models = await runtime.modelChoices();
        check();
        return {
          service: row.service,
          interruption: row.interruption,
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
    let closed = false;
    const check = () => {
      if (closed) throw Error('Dynamite binding closed');
      if (
        !runtime
          .view()
          .conversations.some(ref => sameTarget(ref, target))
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
    let registered: { target: ConversationRef; service: DynamiteService; sidekick: DynamiteSidekick; check: () => void; invocation: (scope: ToolInvocationScope) => void } | undefined;
    let unsubscribe: (() => void) | undefined;
    // Only correlate events from this subscription. A committed input supersedes
    // the last one even when the new generation has no terminal event.
    let input: { inputId: string; entryId: string; branchId: string } | undefined;
    let interruption: Interruption | null = null;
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
        index: options.contextIndex?.(target),
        feedback: options.feedback,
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
        interruption() {
          if (!input || !interruption || closed) return null;
          const current = host.view();
          return current.sessionId === target.sessionId &&
            current.conversationId === target.conversationId &&
            current.branchId === input.branchId ? interruption : null;
        },
      });
      await configureHistory(saved.history, check);
      const sidekick = createDynamiteSidekick({records:runtime.records({namespace:'dynamite.sidekicks'}),key:JSON.stringify([target.sessionId,target.conversationId]),check,delivery:options.sidekickDelivery?.(target,check)});
      const catalog = runtime.catalog({namespace:'dynamite.invocations',maxPending:1});
      registered={target,service,sidekick,check,invocation:scope=>catalog.checkInvocation(target,scope)};
      bindings.add(registered);
      let observing = false;
      unsubscribe = host.subscribe(event => {
        if (event.type === "state") {
          input = undefined;
          interruption = null;
          return;
        }
        const { id, sessionId, entryId, branchId, state, generation } = event.receipt;
        if (sessionId === target.sessionId && state === "committed") {
          if (!generation) {
            input = entryId ? { inputId: id, entryId, branchId } : undefined;
            interruption = null;
          } else if (input && input.inputId === id && input.entryId === entryId && input.branchId === branchId) {
            interruption = {
              inputId: id, entryId, status: generation.status,
              reason: generation.reason === "dynamite:capacity-exceeded" ? "capacity-exceeded"
                : generation.reason === "dynamite:capacity-unknown" ? "capacity-unknown" : "unspecified",
            };
          }
        }
        if (observing || !service.config().sidekick || !options.materialState) return;
        observing=true;
        void (async()=>{
          await host.waitForIdle();check();
          if (!service.config().sidekick) return;
          const material=await options.materialState!(target,check);check();
          await sidekick.observe({kind:'settled',...material});
          if(options.sidekickDelivery)await sidekick.deliver();
        })().catch(()=>{/* No model replay; pending/unknown delivery remains inspectable. */}).finally(()=>{observing=false;});
      });
    } catch (error) {
      await historian?.close();
      if (historySession) await (await historySession).close();
      state.services.delete(target.conversationId);
      service!?.dispose();
      owner.deactivateStrategy(DEFAULT_STRATEGY_ID);
      throw error;
    }
    return async () => {
      closed=true;
      unsubscribe?.();
      if(registered)bindings.delete(registered);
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
        const ref = structuredClone(target);
        return get(runtime).workbench.bind(ref, person.id, (permission, dispatch) => {
          if (!dispatch) check();
          context.people.check(actor, permission, context.people.resourceId(ref));
        }, async entryId => {
          const page = await context.workspace.bind(actor).inputHistory(ref);
          check();
          return page.items.find(({ receipt }) =>
            receipt.entryId === entryId && receipt.actorId === person.id &&
            sameTarget(receipt.target, ref) && receipt.status === "unanswered" &&
            receipt.reason === "blocked"
          )?.receipt.id;
        });
      },
    };
  }
  return Object.freeze({ policies, tools, contextSource, setupConversation, service });
}
