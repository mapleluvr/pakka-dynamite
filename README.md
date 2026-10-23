# Pakka Dynamite

Private `@pakka/dynamite@0.3.0` development artifact: a headless context strategy for the governed `@pakka/agent@0.5.1` Durable host. Current work and adopted expectations start at [docs/OVERVIEW.md](docs/OVERVIEW.md). It numbers effective history, queues reductions, and substitutes completed summaries in outgoing requests. Canonical session entries remain unchanged. No Pi extension registration or discovery runs from the package root.

## Install From Private Tarballs

Install **both** locally built packages in your application:

```sh
npm install --ignore-scripts /path/to/pakka-agent-0.5.1.tgz /path/to/pakka-dynamite-0.3.0.tgz
```

The host is an exact peer, not a bundled mutable session or duplicated declaration contract. Bootstrap retains endpoints, credentials, model policies and `Host`; Dynamite receives only a principal-bound `StrategyBinding`. The same service can bind a managed Conversation Host. Install one service per Conversation, never share a binding between members. See [Durable compatibility and acceptance](docs/DURABLE-COMPATIBILITY.md).

```ts
import { createDynamite, createDynamiteTool, DEFAULT_STRATEGY_ID } from "@pakka/dynamite";
import { createHost } from "@pakka/agent";

let service;
// Supply trusted cwd/dataDir/endpoint/model/apiKey and optional finite inference
// models/policies at your composition root, never to the strategy.
const host = await createHost({ ...trustedHostOptions, tools: [createDynamiteTool(() => service)] });
const owner = host.connect("dynamite", ["real_context.write", "context_artifacts.write", "model.infer"]);
owner.activateStrategy({ id: DEFAULT_STRATEGY_ID, hooks: ["real_context.write", "context_artifacts.write"] });
service = createDynamite(owner.bindStrategy(DEFAULT_STRATEGY_ID));
await service.reduce("#1,#3-5"); // queue only; protected/newest entries wait
await service.flush();          // apply countable items and ready candidates
console.log(await service.info());
service.dispose();
await host.dispose();
```

See [`examples/local-pakka.mjs`](examples/local-pakka.mjs) for a runnable localhost-only bootstrap with no user credentials. `createDynamiteTool` produces the native `ctx_reduce` definition; its callback requires the host-issued invocation scope. Operator calls and model tools share the algorithm but not refreshable authority.

## Service And Configuration

`reduce(tags | targets)`, `flush()`, `status()` and `info()` are async. `config()` returns a detached normalized configuration. `configure(patch)` changes in-memory operator state and cancels the old batch. `cancelCompression()` cancels work; `dispose()` removes this installation's projector and subscription. Configuration is explicit and not written to arbitrary filesystem paths.

Automatic compression is **false by default**. To opt in, configure `autoCompress: true` and an allowlisted `compressionModel` key. `compress()` starts and awaits an opted-in batch; `waitForCompression()` waits for currently tracked background work. Completion of a batch is not proof that a summary was accepted: inspect `status()/info()` and the host binding's `audit()`. Candidates become active only after a trigger or `flush()`.

Model references are host catalog keys (`summary`, or `host/summary`), not arbitrary provider endpoints. Ordered `compressionFallbackModels` and `compressionAttemptsPerModel` use the same fixed target and previous-context framing. Session-model fallback is explicit through `compressionFallbackToSessionModel` and requires an allowlisted definition. A positive `compressionMaxOutputTokens` is consumed by actual inference; zero means no extra caller cap, never unlimited host budget.

Source/content-version edits, navigation ABA, generation/lease changes, shutdown and storage uncertainty stop later attempts. Normal unrelated tail growth is allowed. Reload/newSession rebuilds current views; trusted reopen of a Pakka-created session re-adopts checked records under new leases. It never revives persisted operation tokens. A failed or unknown artifact append stays latched per strategy/session across configuration/cancellation; it is not permission to replay a model call. Missing usage and unpriced cost remain unknown.

## Tool Calling Production

Explicitly select `compressionFormat: "tool"` to generate P1 and source-linked P2/P3/P4 in one governed auxiliary request:

```ts
service.configure({ autoCompress: true, compressionModel: "summary", compressionFormat: "tool" });
await service.compress();
const artifacts = await service.artifacts();
```

The `submit_compaction` declaration requires a summary, local graphs with annotations, recognition clues and unresolved information. The host binds the fixed source scope and exact inference receipt; the strategy checks graph links, source references, field bounds and total bytes before persisting the run/block together. `artifacts()` returns frozen current-branch records with original source/context fingerprints and versions, plus `sourceStatus: "current" | "stale"`; it performs no inference. Only P1 enters the next main request on trigger/flush. Reduce can remove that P1 while its sidecars remain queryable.

The default `compressionFormat: "text"` retains text-only generation. A Tool Calling submission demonstrates mechanical production, provenance and persistence; it does not prove semantic summary quality or graph causality. Graph merging, autonomous navigation and semantic validation have their own research scope. Exact fields and limits are in [the artifact contract](docs/state/artifacts.md).

## Development And Verification

Node 24+ and npm are required. Use real lane-local `node_modules`, not a shared symlink. Before `npm ci` on a clean checkout, stage the unpublished host tarball using an **explicit** checkout or tarball:

```sh
npm run bootstrap:host -- /path/to/pakka-checkout
# Or: npm run bootstrap:host -- /path/to/pakka-agent-0.5.0.tgz
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run typecheck
npm run build
npm run test:integration
npm run smoke:package -- /path/to/pakka-checkout
npm run example:pakka
```

The bootstrap uses Pakka's audited `pack:agent` staging for a supplied checkout, or inspects a supplied audited tarball, then stages it under ignored `artifacts/dependencies/`. A direct workspace pack bypassing the guard is rejected because its Durable dependency is a build-only `file:` input. [The development pairing](integrations/pakka/pairing.json) pins this new host SHA; the accepted `0.2.1 × 0.5.0` pair is retained unchanged in [0.2.1-pairing.json](integrations/pakka/0.2.1-pairing.json). A new host archive must be explicitly rebased with evidence; a different archive is rejected before staged evidence is overwritten. `package-lock.json` independently pins those exact bytes. When intentionally accepting new host bytes, first rebase the pairing with new acceptance evidence while retaining the historical pair, then refresh with `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --save-dev @pakka/agent@file:artifacts/dependencies/pakka-agent-0.5.1.tgz`, review the changed integrity, then run `npm ci`. Plain lock-only install may retain an old hash for the same file path; explicitly reinstalling the named DEV dependency reads the new bytes. A mismatch is an installation failure, not something to bypass. No migration-worktree path is committed.

The package smoke builds Dynamite and consumes the exact audited host tarball used by development (SHA-256 must match both pairing and staging provenance), installs both into a separate temporary consumer with its own dependencies, compiles real public declarations, and runs the complete local HTTP Dynamite integration matrix against installed compiled exports plus the host's independent cut/artifact/inference smoke. The unchanged core's full acceptance is recorded at Pakka's `docs/MIGRATION-M6-ACCEPTANCE.md`, not duplicated here. Production must contain only Pi AI/Chord/Telemetry **1.0.3** and the bundled **pi-durable 1.0.3-pakka.1**; the old pi-coding-agent oracle and its agent-core/TUI/MCP/Codemode cohort must be absent. It preserves requests, raw JSONL, journals and ownership markers in ignored/temp evidence. Package artifacts, `node_modules` and dev tarballs are never bundled. Valid devDependency metadata remains in the manifest, but consumers need only the exact peer and its normal dependencies.

The pure injected engine remains available as `DynamiteRuntime`; [`docs/ENGINE-PORTS.md`](docs/ENGINE-PORTS.md) and `examples/headless.mjs` describe that lower-level contract. Historical Pi acquisition helpers are test-only, not an installation path.

## Delivery Limits

This is a headless compatibility artifact. The new Tool Calling library evidence is tracked in [its change record](docs/changes/tool-calling-artifacts.md). The historical 0.2.0 library baseline and the corrective 0.2.1 optional product seam each completed the selected adversarial protocol with OK with notes. The product review's missing-script source identity was corrected before delivery; a product-only positive budget-refusal observer remains an explicit evidence limit. Pakka's `docs/DYNAMITE-PRODUCT-ACCEPTANCE.md` and exact `integrations/dynamite/core-m6-pairing.json` own the bounded server@0.5.0 product decision; this library does not activate itself. It is not a new TUI/CLI/RPC product. [The library acceptance record](docs/DURABLE-LIBRARY-ACCEPTANCE.md) retains both opinions, the remaining classification dissent and gate evidence. It does not bulk-import legacy Pi/Kappa directories, perform semantic verification, add its own cross-Session delivery/recovery, support arbitrary Pi extensions/providers, or provide an OS sandbox. Core MAS persistence and fault boundaries remain those of the exact accepted host. Durable entries retain native kinds and `raw.model[]`; the adapter does not rewrite them to legacy records. Summary quality checks are structural. The host slice supports OpenAI-completions-compatible local providers. Abort is best effort and cannot undo sent calls or billing; fsynced journal/readback evidence is not a complete directory/crash transaction. Parent acceptance and independent review are required before any publication; both packages remain private.
