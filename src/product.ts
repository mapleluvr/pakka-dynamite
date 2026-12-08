import { createAgentFacet } from "@pakka/agent";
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
  const facet = createAgentFacet({id:'dynamite-context-tools',version:'1.0.0',profiles:options.profiles??['default'],tools:plugin.tools,instructions:'Use ctx_search to find earlier work. Verify a derived clue by passing a sourceRefs id and version to ctx_expand. Use ctx_reduce for spent material; use ctx_compress to retain needed facts from a longer range. Check compression by its original id: queued changes may still be in the request. Recheck stale summaries against current instructions and project materials.'});
  facet.setEnabled(true);
  return {
    ...product,
    runtime: {
      ...product.runtime,
      agentFacets: [...(product.runtime.agentFacets??[]),facet],
      contextSources: [...(product.runtime.contextSources??[]),plugin.contextSource],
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
