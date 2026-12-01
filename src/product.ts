import type { PocketProductOptions } from "@pakka/webui";
import { fileURLToPath } from "node:url";
import { createDynamitePlugin, type DynamitePluginOptions } from "./plugin.ts";

/** Optional product assembly; all Dynamite policy and service choices remain in this package. */
export function assembleProduct(
  product: PocketProductOptions,
  options: DynamitePluginOptions = {},
): PocketProductOptions {
  const models = product.runtime.models;
  if (!models)
    throw Error(
      "Dynamite product assembly requires a configured Models source",
    );
  const plugin = createDynamitePlugin(options),
    previous = product.runtime.setupConversation;
  const oldServices = product.extensionServices;
  const inference = product.runtime.inference;
  return {
    ...product,
    runtime: {
      ...product.runtime,
      inference: {
        ...inference,
        models: inference?.models ?? [],
        policies: inference?.policies ?? [],
        configured: {
          models,
          policies: [
            ...(inference?.configured?.policies ?? []),
            ...plugin.policies,
          ],
        },
      },
      setupConversation: async (context) => {
        const disposePrevious = await previous?.(context);
        try {
          const dispose = await plugin.setupConversation(context);
          return async () => {
            try {
              await dispose();
            } finally {
              await disposePrevious?.();
            }
          };
        } catch (error) {
          await disposePrevious?.();
          throw error;
        }
      },
    },
    extensions: [
      ...(product.extensions ?? []),
      {
        root: fileURLToPath(new URL("../", import.meta.url)),
        facets: ["backend", "webui"],
      },
    ],
    extensionServices: async (context) => ({
      ...(await (typeof oldServices === "function"
        ? oldServices(context)
        : oldServices)),
      dynamite: plugin.service(context),
    }),
  };
}
