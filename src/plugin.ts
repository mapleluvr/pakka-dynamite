import {
  createHistorianSession,
  type RuntimeContextSource,
  type ToolInvocationScope,
  type HistorianSession,
} from "@pakka/agent";
import { join, dirname } from "node:path";
import { createHistorian, type Historian } from "./historian.ts";
import {
  historianEvidence,
  type HistorianEvidenceTarget,
} from "./historian-evidence.ts";
import { createHistoryBookService } from "./history-book.ts";
import { HistoryError, type HistoryClient } from "./history-contracts.ts";
import { digest } from "./history-tree.ts";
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
  type DynamiteAppClient,
  type DynamiteConversationListItem,
  type DynamiteSidekickBinding,
  type DynamiteWorkbenchClient,
  type Interruption,
} from "./workbench.ts";
import { normalizeConfig, type DynamiteConfig } from "./config.ts";
import { sameTarget } from "./webui/contract.ts";
import type { ContextIndex } from "./context-retrieval.ts";
import {
  createDynamiteSidekick,
  type DynamiteSidekick,
  type SidekickDelivery,
} from "./sidekick.ts";

export interface DynamitePluginOptions {
  readonly feedback?: DynamiteOptions["feedback"];
  /** Dedicated per-Conversation index, including its lifecycle, is owned by this integrator. */
  readonly contextIndex?: (target: ConversationRef) => ContextIndex;
  readonly profiles?: readonly string[];
  readonly materialState?: (
    target: ConversationRef,
    check: () => void,
  ) => Promise<{
    revision: string;
    needsAttention: boolean;
    description: string;
    taskComplete?: boolean;
  }>;
  /** Explicit host transport; omission provides passive request hints only. */
  readonly sidekickDelivery?: (
    target: ConversationRef,
    check: () => void,
  ) => SidekickDelivery;
  /** Optional independent raw-source evidence check for split-auth History Book inspection. */
  readonly checkEvidence?: (
    actorId: string,
    target: HistorianEvidenceTarget,
  ) => void;
  readonly defaults?: Partial<DynamiteConfig>;
  readonly compressionSession?: { readonly maxCalls: number };
  /** Explicit administrator restriction; omit for personal mode and unrestricted collaboration. */
  readonly modelKeys?: readonly string[];
}

function openReadOnlyBook(input: {
  readonly runtime: Runtime;
  readonly source: ConversationRef;
  readonly actorId: string;
  readonly checkRead: () => void;
  readonly checkEvidence?: (
    actorId: string,
    target: HistorianEvidenceTarget,
  ) => void;
}): HistoryClient {
  const { runtime, source, actorId, checkRead, checkEvidence } = input;
  const bookSource = {
    sessionId: source.sessionId,
    conversationId: source.conversationId,
    namespace: DEFAULT_STRATEGY_ID,
  };
  const bookId = digest([
    bookSource.sessionId,
    bookSource.conversationId,
    bookSource.namespace,
  ]);
  const prefix = "book-" + bookId + ":";
  const store = runtime.records({ namespace: "dynamite.books" });
  const guardRead = () => {
    try {
      checkRead();
    } catch {
      throw new HistoryError("denied", "History Book read authority refused");
    }
  };
  const evidence = historianEvidence({
    runtime,
    source,
    strategyId: DEFAULT_STRATEGY_ID,
    store,
    prefix,
    check: () => guardRead,
    uniform: !checkEvidence,
    checkTarget(id, target) {
      if (!checkEvidence) return;
      try {
        checkEvidence(id, Object.freeze(target));
      } catch {
        throw new HistoryError("denied", "History evidence authority refused");
      }
    },
  });
  const service = createHistoryBookService({
    records: store,
    source: bookSource,
    check(_id, action) {
      if (action !== "read" && action !== "receipt") {
        throw new HistoryError("denied", "Read-only History Book client");
      }
      guardRead();
    },
    checkEvidence: evidence.checkEvidence,
    validateEvidence: evidence.validate,
    evidenceKeys: evidence.keys,
    readEvidencePage: evidence.page,
  });
  return service.connect({ id: actorId, check: guardRead });
}

/** Trusted assembly of the domain service; no native model registry or credentials enter this plugin. */
export function createDynamitePlugin(options: DynamitePluginOptions = {}) {
  const domains = new WeakMap<Runtime, ReturnType<typeof domain>>();
  const bindings = new Set<{ target: ConversationRef; service: DynamiteService; sidekick: DynamiteSidekick; check: () => void; invocation: (scope: ToolInvocationScope) => void }>();
  const tools = createDynamiteTools(scope => {
    if (!scope) throw Error("Missing tool invocation scope");
    for (const row of bindings) {
      try {
        row.check();
        row.invocation(scope);
      } catch {
        continue;
      }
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
        initialConfig: DynamiteConfig;
        needsRecovery: () => boolean;
        interruption: () => Interruption | null;
        historian?: Historian;
        sidekick?: DynamiteSidekickBinding;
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
          initialConfig: row.initialConfig,
          needsRecovery: row.needsRecovery,
          interruption: row.interruption,
          historian: row.historian,
          sidekick: row.sidekick,
          openBook: (actorId, checkRead) =>
            openReadOnlyBook({
              runtime,
              source: target,
              actorId,
              checkRead: () => {
                check();
                checkRead();
              },
              checkEvidence: options.checkEvidence,
            }),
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
      if (closed) throw Error("Dynamite binding closed");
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
          checkEvidence: options.checkEvidence ?? "source-read",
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
      const binding = owner.bindStrategy(DEFAULT_STRATEGY_ID);
      const initialConfig = saved.version ? saved.config : normalizeConfig({
        autoCompress: false,
        compressionFormat: "tool",
        compressionFallbackToSessionModel: false,
        ...options.defaults,
      }).config;
      service = createDynamite(binding, {
        index: options.contextIndex?.(target),
        feedback: options.feedback,
        config: initialConfig,
        compressionSession: options.compressionSession,
      });
      // An open sealed result can block ordinary frames. Use the original work
      // port before starting Historian; reads and previews never trigger this.
      let incomplete = false;
      try {
        await service.recover({ automatic: true });
      } catch {
        // Leave the binding available for explicit reconciliation and inspection.
        incomplete = true;
      }
      check();
      const sidekick = createDynamiteSidekick({
        records: runtime.records({ namespace: "dynamite.sidekicks" }),
        key: JSON.stringify([target.sessionId, target.conversationId]),
        check,
        delivery: options.sidekickDelivery?.(target, check),
      });
      const catalog = runtime.catalog({
        namespace: "dynamite.invocations",
        maxPending: 1,
      });
      state.services.set(target.conversationId, {
        target,
        service,
        initialConfig,
        needsRecovery() {
          if (!incomplete) return false;
          check();
          return binding.pendingWork().length > 0;
        },
        sidekick: {
          settled: sidekick,
          hasMaterialState: typeof options.materialState === "function",
          hasDelivery: typeof options.sidekickDelivery === "function",
        },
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
          const material = await options.materialState!(target, check);
          check();
          await sidekick.observe({ kind: "settled", ...material });
          if (options.sidekickDelivery) await sidekick.deliver();
        })()
          .catch(() => {
            /* No model replay; pending/unknown delivery remains inspectable. */
          })
          .finally(() => {
            observing = false;
          });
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
  ): ExtensionService<DynamiteWorkbenchClient | DynamiteAppClient> {
    return {
      permission: "read",
      bind(actor, target, check) {
        if (!target) {
          return Object.freeze<DynamiteAppClient>({
            async listConversations(query = "") {
              if (typeof query !== "string" || query.length > 256)
                throw Error("Invalid conversation search");
              check();
              context.people.current(actor);
              let rows: readonly {
                readonly ref: ConversationRef;
                readonly name: string;
                readonly archived: boolean;
              }[];
              if (context.workspace) {
                const nav = await context.workspace.bind(actor).navigation();
                check();
                rows = nav.map((row) => ({
                  ref: row.ref,
                  name: row.name,
                  archived: row.archived,
                }));
              } else {
                rows = context.runtime.view().conversations.map((ref) => ({
                  ref,
                  name: ref.key || ref.conversationId,
                  archived: false,
                }));
              }
              const needle = query.trim().toLowerCase();
              const authorized: typeof rows[number][] = [];
              for (const row of rows) {
                try {
                  check();
                  context.people.check(
                    actor,
                    "read",
                    context.people.resourceId(row.ref),
                  );
                } catch {
                  continue;
                }
                if (
                  needle &&
                  !`${row.name} ${row.ref.key} ${row.ref.conversationId} ${row.ref.sessionId}`
                    .toLowerCase()
                    .includes(needle)
                ) {
                  continue;
                }
                authorized.push(row);
              }
              const truncated = authorized.length > 128;
              const items: DynamiteConversationListItem[] = [];
              for (const row of authorized.slice(0, 128)) {
                let targetRuntime: Runtime | null = null;
                try {
                  targetRuntime =
                    context.runtimeFor?.(row.ref) ?? context.runtime;
                } catch {
                  targetRuntime = null;
                }
                let available = false;
                let summary: DynamiteConversationListItem["summary"] = null;
                if (targetRuntime) {
                  try {
                    const info = await get(
                      targetRuntime,
                    ).workbench.summarizeConversation(row.ref, () => {
                      check();
                      context.people.check(
                        actor,
                        "read",
                        context.people.resourceId(row.ref),
                      );
                    });
                    available = info.available;
                    summary = info.summary;
                  } catch {
                    available = false;
                    summary = null;
                  }
                }
                items.push({
                  ref: structuredClone(row.ref),
                  name: row.name,
                  archived: row.archived,
                  available,
                  summary,
                });
              }
              check();
              return structuredClone({ items, truncated });
            },
          });
        }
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
  return Object.freeze({
    policies,
    tools,
    contextSource,
    setupConversation,
    service,
  });
}
