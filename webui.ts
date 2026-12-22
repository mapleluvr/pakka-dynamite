import { primaryActions } from "./src/primary-actions.ts";
import { fileURLToPath } from "node:url";
import type {
  BackendModule,
  ExtensionService,
  PocketServiceContext,
} from "@pakka/webui/backend";
import { decodeValue, isRecord } from "@pakka/protocol/extensions";
import {
  createDynamiteWorkbench,
  type DynamiteAppClient,
  type DynamiteWorkbenchClient,
} from "./src/workbench.ts";
import {
  actionInput,
  actionResultSchema,
  artifactsResultSchema,
  bookEntityInput,
  bookEntitySchema,
  bookListInput,
  bookListSchema,
  bookSourceInput,
  bookSourceSchema,
  bookStatusSchema,
  changesSchema,
  conversationsInput,
  conversationsSchema,
  expandInput,
  expandResultSchema,
  nullable,
  pageInput,
  projectionSchema,
  receiptSchema,
  saveResultSchema,
  saveSchema,
  searchInput,
  searchResultSchema,
  viewSchema,
} from "./src/webui/contract.ts";
import {
  DynamiteSettingsError,
  validateDynamiteConfig,
  validateHistorianConfiguration,
} from "./src/settings.ts";
import type { HistoryEntity, HistoryEvidence } from "./src/history-contracts.ts";

export { manifest } from "./src/webui/manifest.ts";
export { assembleProduct } from "./src/product.ts";
export {
  createDynamitePlugin,
  type DynamitePluginOptions,
} from "./src/plugin.ts";
export { createDynamiteWorkbench } from "./src/workbench.ts";
export type {
  DynamiteAppClient,
  DynamiteBinding,
  DynamiteBookEntityView,
  DynamiteBookListView,
  DynamiteBookSourceView,
  DynamiteBookStatusView,
  DynamiteConversationListItem,
  DynamiteConversationListView,
  DynamiteProjectionView,
  DynamiteSidekickBinding,
  DynamiteSidekickView,
  DynamiteWorkbenchClient,
  DynamiteWorkbenchOptions,
  DynamiteWorkbenchView,
  ActionReceipt,
  FlushReceipt,
} from "./src/workbench.ts";

export const dynamiteExtensionRoot = fileURLToPath(
  new URL(".", import.meta.url),
);

export function dynamiteWorkbenchService(
  options: Pick<PocketServiceContext, "people"> &
    Partial<Pick<PocketServiceContext, "runtime" | "workspace">> & {
      readonly workbench: ReturnType<typeof createDynamiteWorkbench>;
    },
): ExtensionService<DynamiteWorkbenchClient | DynamiteAppClient> {
  return Object.freeze({
    permission: "read" as const,
    bind(
      actor: Parameters<ExtensionService["bind"]>[0],
      target: Parameters<ExtensionService["bind"]>[1],
      check: () => void,
    ) {
      if (!target) {
        return Object.freeze<DynamiteAppClient>({
          async listConversations(query = "") {
            check();
            options.people.current(actor);
            const rows = options.workspace
              ? (await options.workspace.bind(actor).navigation()).map((row) => ({
                  ref: row.ref,
                  name: row.name,
                  archived: row.archived,
                }))
              : (options.runtime?.view().conversations ?? []).map((ref) => ({
                  ref,
                  name: ref.key || ref.conversationId,
                  archived: false,
                }));
            const needle = query.trim().toLowerCase();
            const authorized = rows.filter((row) => {
              try {
                check();
                options.people.check(
                  actor,
                  "read",
                  options.people.resourceId(row.ref),
                );
              } catch {
                return false;
              }
              return (
                !needle ||
                `${row.name} ${row.ref.key} ${row.ref.conversationId} ${row.ref.sessionId}`
                  .toLowerCase()
                  .includes(needle)
              );
            });
            const items = [];
            for (const row of authorized.slice(0, 128)) {
              const info = await options.workbench.summarizeConversation(
                row.ref,
                () => {
                  check();
                  options.people.check(
                    actor,
                    "read",
                    options.people.resourceId(row.ref),
                  );
                },
              );
              items.push({
                ref: structuredClone(row.ref),
                name: row.name,
                archived: row.archived,
                available: info.available,
                summary: info.summary,
              });
            }
            // A later row can await storage while an earlier result loses access.
            for (const { ref } of items) {
              check();
              options.people.check(actor, "read", options.people.resourceId(ref));
            }
            check();
            return { items, truncated: authorized.length > 128 };
          },
        });
      }
      const person = options.people.current(actor);
      const ref = structuredClone(target);
      return options.workbench.bind(ref, person.id, (permission, dispatch) => {
        if (!dispatch) check();
        options.people.check(actor, permission, options.people.resourceId(ref));
      });
    },
  });
}

const value = (schema: Parameters<typeof decodeValue>[0], raw: unknown) =>
  decodeValue(schema, JSON.parse(JSON.stringify(raw)));

export const actions: BackendModule["actions"] = Object.freeze({
  conversations: async (context, raw) => {
    const input = decodeValue(conversationsInput, raw ?? {});
    const query =
      isRecord(input) && typeof input.query === "string" ? input.query : "";
    return value(
      conversationsSchema,
      await context
        .service<DynamiteAppClient>("dynamite")
        .listConversations(query),
    );
  },
  view: async (context, input) => {
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    const snapshot = await client.read(
      isRecord(input) && typeof input.modelQuery === "string" ? input.modelQuery : "",
    );
    client.check("read");
    return value(viewSchema, snapshot);
  },
  projection: async (context, raw) => {
    const input = decodeValue(pageInput, raw ?? {});
    const page = isRecord(input)
      ? {
          ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
        }
      : {};
    return value(
      projectionSchema,
      await context
        .service<DynamiteWorkbenchClient>("dynamite")
        .projection(page),
    );
  },
  changes: async (context) =>
    value(
      changesSchema,
      await context.service<DynamiteWorkbenchClient>("dynamite").changes(),
    ),
  search: async (context, raw) => {
    const input = decodeValue(searchInput, raw);
    if (!isRecord(input) || typeof input.query !== "string")
      throw Error("Invalid search input");
    return value(
      searchResultSchema,
      await context.service<DynamiteWorkbenchClient>("dynamite").search({
        query: input.query,
        ...(input.mode === "lexical" || input.mode === "exact"
          ? { mode: input.mode }
          : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
        ...(typeof input.maxChars === "number"
          ? { maxChars: input.maxChars }
          : {}),
        ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
        ...(typeof input.includeResident === "boolean"
          ? { includeResident: input.includeResident }
          : {}),
      }),
    );
  },
  expand: async (context, raw) => {
    const input = decodeValue(expandInput, raw);
    if (
      !isRecord(input) ||
      typeof input.id !== "string" ||
      typeof input.version !== "string"
    )
      throw Error("Invalid expand input");
    return value(
      expandResultSchema,
      await context.service<DynamiteWorkbenchClient>("dynamite").expand({
        id: input.id,
        version: input.version,
        ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      }),
    );
  },
  artifacts: async (context, raw) => {
    const input = decodeValue(pageInput, raw ?? {});
    const page = isRecord(input)
      ? {
          ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
        }
      : {};
    return value(
      artifactsResultSchema,
      await context
        .service<DynamiteWorkbenchClient>("dynamite")
        .artifacts(page),
    );
  },
  "book-status": async (context) =>
    value(
      bookStatusSchema,
      await context.service<DynamiteWorkbenchClient>("dynamite").bookStatus(),
    ),
  "book-list": async (context, raw) => {
    const input = decodeValue(bookListInput, raw ?? {});
    const query = isRecord(input)
      ? {
          ...(typeof input.revision === "number"
            ? { revision: input.revision }
            : {}),
          ...(typeof input.kind === "string"
            ? { kind: input.kind as HistoryEntity["kind"] }
            : {}),
          ...(typeof input.query === "string" ? { query: input.query } : {}),
          ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
        }
      : {};
    return value(
      bookListSchema,
      await context
        .service<DynamiteWorkbenchClient>("dynamite")
        .bookList(query),
    );
  },
  "book-entity": async (context, raw) => {
    const input = decodeValue(bookEntityInput, raw);
    if (
      !isRecord(input) ||
      typeof input.revision !== "number" ||
      typeof input.id !== "string"
    )
      throw Error("Invalid book entity input");
    return value(
      bookEntitySchema,
      await context
        .service<DynamiteWorkbenchClient>("dynamite")
        .bookEntity({ revision: input.revision, id: input.id }),
    );
  },
  "book-source": async (context, raw) => {
    const input = decodeValue(bookSourceInput, raw);
    if (!isRecord(input) || !isRecord(input.ref))
      throw Error("Invalid book source input");
    const ref: HistoryEvidence = {
      artifactId: String(input.ref.artifactId),
      version: Number(input.ref.version),
      ...(typeof input.ref.locator === "string"
        ? { locator: input.ref.locator }
        : {}),
    };
    return value(
      bookSourceSchema,
      await context.service<DynamiteWorkbenchClient>("dynamite").bookSource({
        ref,
        ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      }),
    );
  },
  save: async (context, raw) => {
    const input = decodeValue(saveSchema, raw);
    if (!isRecord(input) || typeof input.expectedVersion !== "number")
      throw Error("Invalid save input");
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    try {
      const receipt = await client.save({
        requestId: context.requestId,
        expectedVersion: input.expectedVersion,
        config: validateDynamiteConfig(input.config),
        history: validateHistorianConfiguration(input.history),
      });
      client.check("manage");
      return value(saveResultSchema, { kind: "saved", receipt });
    } catch (error) {
      client.check("manage");
      if (error instanceof DynamiteSettingsError && error.code !== "unknown")
        return value(saveResultSchema, {
          kind: "rejected",
          code: error.code,
          message: error.message,
        });
      throw error;
    }
  },
  ...primaryActions,
  receipt: async (context, input) => {
    if (!isRecord(input) || typeof input.requestId !== "string")
      throw Error("Invalid original request");
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    const receipt = await client.receipt(input.requestId);
    client.check("read");
    return value(nullable(receiptSchema), receipt);
  },
  reconcile: async (context, input) => {
    if (!isRecord(input) || typeof input.requestId !== "string")
      throw Error("Invalid original request");
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    const receipt = await client.reconcile(input.requestId);
    client.check("manage");
    return value(nullable(receiptSchema), receipt);
  },
  run: async (context, raw) => {
    const input = decodeValue(actionInput, raw);
    if (!isRecord(input)) throw Error("Invalid action input");
    const kind = input.kind;
    if (
      kind !== "compress" &&
      kind !== "flush" &&
      kind !== "cancel" &&
      kind !== "recover" &&
      kind !== "history-enable" &&
      kind !== "history-pause" &&
      kind !== "history-disable"
    )
      throw Error("Invalid Dynamite action");
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    const result = await client.action(kind);
    client.check("manage");
    if (result.kind !== "flush") return value(actionResultSchema, result);
    const { ok, message, artifactVersion, applied, remaining } = result.flush;
    return value(actionResultSchema, {
      target: result.target,
      kind: result.kind,
      flush: {
        ok,
        message: message.length > 4096 ? message.slice(0, 4095) + "…" : message,
        artifactVersion,
        applied: applied && { ...applied, blockIds: applied.blockIds.slice(0, 128) },
        remaining,
      },
    });
  },
});
