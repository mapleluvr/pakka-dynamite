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
  const facet = createAgentFacet({id:'dynamite-context-tools',version:'1.0.0',profiles:options.profiles??['default'],tools:plugin.tools,instructions:'Leave numbering to Dynamite. Read prev assistant and call addresses from later inputs or results; never append or imitate these headers. Use ctx_expand view resume for a history sample. Page users, receipts, failures and phases with nextBefore as before. Treat tool evidence as historical; check effects without replay. Use ctx_search to find earlier work. Read a hit with ctx_expand using its id, version, readHint.offset and readHint.tokenLimit; follow nextOffset. Verify a derived clue by passing a sourceRefs id and version to ctx_expand. Batch spent tags with ctx_reduce alongside useful work. Release call arguments only when the assistant and all paired results are spent. Keep unresolved failures and needed evidence; only newly delivered review suggestions are current and all are optional; a sweep already includes the minimum. In only-force-push mode, use ctx_compress for a longer range or edit a completed pair by resultTag. Use replace with keep:true on /result to retain a needed ID. Read original fields with ctx_expand by tag and key. Automatic mode disables new ctx_compress submissions. Check compression by its original id: queued changes may still be in the request. Recheck stale summaries against current instructions and project materials. Merge Compaction:1-3 with replacementText; keep user and collaboration gaps, inspect outstanding work before widening a range; delegate only raw message tags.'});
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
