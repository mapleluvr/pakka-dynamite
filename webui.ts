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
  type DynamiteWorkbenchClient,
} from "./src/workbench.ts";
import {
  viewSchema,
  saveSchema,
  saveResultSchema,
  receiptSchema,
  nullable,
  actionInput,
  actionResultSchema,
} from "./src/webui/contract.ts";
import {
  DynamiteSettingsError,
  validateDynamiteConfig,
  validateHistorianConfiguration,
} from "./src/settings.ts";
export { manifest } from "./src/webui/manifest.ts";
export { assembleProduct } from "./src/product.ts";
export {
  createDynamitePlugin,
  type DynamitePluginOptions,
} from "./src/plugin.ts";
export { createDynamiteWorkbench } from "./src/workbench.ts";
export type {
  DynamiteWorkbenchOptions,
  DynamiteBinding,
  DynamiteWorkbenchClient,
  DynamiteWorkbenchView,
  ActionReceipt,
  FlushReceipt,
} from "./src/workbench.ts";
export const dynamiteExtensionRoot = fileURLToPath(
  new URL(".", import.meta.url),
);
export function dynamiteWorkbenchService(
  options: Pick<PocketServiceContext, "people"> & {
    readonly workbench: ReturnType<typeof createDynamiteWorkbench>;
  },
): ExtensionService<DynamiteWorkbenchClient> {
  return Object.freeze({
    permission: "read" as const,
    bind(
      actor: Parameters<ExtensionService["bind"]>[0],
      target: Parameters<ExtensionService["bind"]>[1],
      check: () => void,
    ) {
      if (!target) throw Error("Dynamite requires a Conversation target");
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
  view: async (context, input) => {
    const client = context.service<DynamiteWorkbenchClient>("dynamite");
    const snapshot = await client.read(
      isRecord(input) && typeof input.modelQuery === "string" ? input.modelQuery : "",
    );
    client.check("read");
    return value(viewSchema, snapshot);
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
