# Pakka Dynamite

Dynamite is a context workbench for a Pakka Conversation. An Agent can find an earlier exchange, read its source, and decide what to keep in the next model request. Reductions and replacements change the request projection; the host retains the original conversation. Dynamite also provides a separately editable History Book. Project files stay with the project that owns them.

| What you want to do | Start here |
| --- | --- |
| Change a Conversation’s compression settings | In a product with Dynamite installed, open **⋯ → 上下文与压缩** or `/dynamite`. The [settings guide](docs/CONTEXT-WORKBENCH.md#conversation-设置) explains when changes take effect. |
| Resume a task or free context for the next step | Use `ctx_search` / `ctx_expand` to recover evidence, then `ctx_reduce` or `ctx_compress` for material that can leave the request. The [memory skill](skills/dynamite-memory/SKILL.md) is optional and loaded explicitly. |
| Use the headless service or supply a Compiler | See the bootstrap below and the [service and Compiler guide](docs/CONTEXT-WORKBENCH.md). |
| Browse or edit history | Connect a [History Book client or `history_*` tools](docs/HISTORY-BOOK.md). Book access works independently of Memo and of automatic history production. |

## Install and bind

Install matching **private tarballs** into your application. The [manifest](package.json) pins the required Agent peer and lists the optional UI peers; [pairing.json](integrations/pakka/pairing.json) identifies the audited host bytes. A matching version number alone does not identify a tested archive.

```sh
npm install --ignore-scripts /path/to/pakka-agent-0.7.0.tgz /path/to/pakka-dynamite-0.5.0.tgz
```

For a single headless Conversation, register its tools when creating the host. Bootstrap supplies trusted host configuration and retains the host, model catalog and credentials. Give only the principal-bound strategy binding to Dynamite:

```ts
import { createHost } from "@pakka/agent";
import { createDynamite, createDynamiteTools, DEFAULT_STRATEGY_ID, type DynamiteService } from "@pakka/dynamite";

let service: DynamiteService | undefined;
const host = await createHost({ ...trustedHostOptions, tools: createDynamiteTools(() => service) });
try {
  const owner = host.connect("dynamite", ["real_context.write", "context_artifacts.write", "model.infer"]);
  owner.activateStrategy({ id: DEFAULT_STRATEGY_ID, hooks: ["real_context.write", "context_artifacts.write"] });
  service = createDynamite(owner.bindStrategy(DEFAULT_STRATEGY_ID));
  // After the Conversation has history:
  const page = service.search({ query: "failed to reopen", mode: "exact", kinds: ["raw"] });
  const hit = page.hits[0];
  if (hit) console.log(service.expand({ id: hit.id, version: hit.version, offset: hit.offset }).text);
} finally {
  service?.dispose();
  await host.dispose();
}
```

Use one service per Conversation; a multi-Conversation tool resolver must use the original host-issued invocation scope. `createDynamiteTool` (singular) registers only `ctx_reduce`, as in the [loopback example](examples/local-pakka.mjs). For Pocket, install the matching optional peers and pass `assembleProduct(product, options)` from `@pakka/dynamite/webui` to `startPocket`; the product needs `runtime.models`. This installs the Conversation indicator, inspector, workbench, settings page, scoped tool facet (profile `default` unless `options.profiles` is set), and passive hint source. Headless use needs no WebUI install or Pi extension discovery.

## Generation, application and history

- **Make a change without a second model.** Submit a contiguous range and `replacementText` to `ctx_compress`, or queue dispensable material with `ctx_reduce`. A submitted replacement has an operation ID: pass that ID alone to check its receipt. Protected content can remain queued after a trigger.
- **Generate candidates.** Background generation (`autoCompress`) defaults to off. To enable it, select an allowlisted `compressionModel` at bootstrap or in Conversation settings. Text format generates a P1 summary. Tool format validates a structured submission containing P1, local graphs (P2), annotations (P3) and clues (P4). P2–P4 are available for analysis and retrieval; generation does not establish the truth of a claim. See the [artifact contract](docs/state/artifacts.md).
- **Apply candidates.** At an ordinary trigger or explicit flush, `only-force-push` (default) applies eligible active changes and reductions. `automatic` also admits ready background P1s and disables new `ctx_compress` submissions while retaining receipt lookup. Force-Compact (90% by default, `null` to disable) can try an extra round of ready candidates. It does not veto a request. Sidekick reminders default to off. Neither enabling background generation nor receiving a reminder guarantees adoption.
- **Run finite inference.** `ctx_compress` with `instructions` delegates to the configured model instead of supplying replacement text. Direct host integration defaults to text format; fresh product-plugin configurations use tool format unless bootstrap overrides it. A native Compresser Session requires explicit tolerances, tool format, one allowlisted model and a finite per-job budget. Bootstrap owns and closes that Session after participating services stop. [Engine ports](docs/ENGINE-PORTS.md) and [persistence](docs/state/persistence.md) cover retries, leases, recovery and unknown effects.
- **Maintain a Book.** An explicitly enabled Historian consumes verified structured bundles and proposes versioned edits. Stopping automatic history production preserves the published Book. Actual source reads check the target’s current authority and version. Use the [Book guide](docs/HISTORY-BOOK.md) for installation and recovery.

Search currently ranks available raw and derived materials together by default. Use an original entry to verify what actually happened. Separate raw-first ranking with bounded derived navigation is a [measured recommendation](docs/CONTEXT-RETRIEVAL.md), not a shipped default. The fixed host still loads a complete frame before incremental indexing.

## Develop and verify from source

Use a lane-local checkout and dependencies. Stage the **private archives referenced by `devDependencies`** under their exact `artifacts/dependencies/` filenames. These include Agent, Client, MAS, Protocol, Server, WebUI and WebUI SDK; `bootstrap:host` verifies/stages the Agent archive only. From the release selected by `pairing.host.sourceBase`, take Agent, Client, MAS, Protocol, Server and WebUI from the audited `pack:release` output. Take WebUI SDK from the same checkout’s `product/vendor/`. The CLI is a separate consumer. `npm ci` checks all seven file dependencies against the lockfile.

```sh
npm run bootstrap:host -- /path/to/pakka-agent-0.7.0.tgz
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run typecheck
npm run build
npm run example:pakka
npm run smoke:package -- /path/to/pakka-checkout
```

`bootstrap:host` also accepts an explicit Pakka checkout and uses its audited `pack:agent`. `smoke:package` needs a checkout containing the host’s recorded source baseline and its `consumer/smoke.mjs` and `consumer/native-storage.mjs` probes; it installs the pinned host archive and locally packed Dynamite outside the repository, checks declarations and exercises the integration matrix with a loopback provider. For an independent Book consumer, run `npm run smoke:history -- <agent.tgz> <dynamite.tgz>` using the two tarball paths from its `artifacts/package-smoke/summary.json`. Memo owns its downstream adaptation and separate consumer.

When changing host bytes, preserve the prior pairing, record the new acceptance evidence, then refresh the named file dependency with `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --save-dev @pakka/agent@file:artifacts/dependencies/pakka-agent-0.7.0.tgz`, repeat the named refresh for all changed files, review the integrity and dependency changes and use `npm ci`. The WebUI test input may itself embed an earlier product bundle. Exercise the new `@pakka/dynamite/webui` export directly; the host independently pins and tests its final product bundle. `sourceRecord` paths refer to the corresponding Git repositories. Fixed verification records describe their original cohorts. [Overview](docs/OVERVIEW.md) links the current contracts; [Durable compatibility](docs/DURABLE-COMPATIBILITY.md) records earlier accepted boundaries. A source merge changes neither a downstream product pin nor npm publication status.
