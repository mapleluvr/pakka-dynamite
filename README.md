# Pakka Dynamite

Private `@pakka/dynamite@0.1.0`: a headless context strategy for the governed `@pakka/agent@0.1.0` host. It numbers effective history, queues reductions, and substitutes completed summaries in outgoing requests. Canonical session entries remain unchanged. No Pi extension registration or discovery runs from the package root.

## Install From Private Tarballs

Install **both** locally built packages in your application:

```sh
npm install --ignore-scripts /path/to/pakka-agent-0.1.0.tgz /path/to/pakka-dynamite-0.1.0.tgz
```

The host is an exact peer, not a bundled mutable session or duplicated declaration contract. Bootstrap retains endpoints, credentials, model policies and `Host`; Dynamite receives only a principal-bound `StrategyBinding`.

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

## Development And Verification

Node 24+ and npm are required. Use real lane-local `node_modules`, not a shared symlink. Before `npm ci` on a clean checkout, stage the unpublished host tarball using an **explicit** checkout or tarball:

```sh
npm run bootstrap:host -- /path/to/pakka-checkout
# Or: npm run bootstrap:host -- /path/to/pakka-agent-0.1.0.tgz
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run typecheck
npm run build
npm run test:integration
npm run smoke:package -- /path/to/pakka-checkout
npm run example:pakka
```

The bootstrap builds/packs a supplied checkout or inspects a supplied tarball, then stages it under ignored `artifacts/dependencies/`. `package-lock.json` pins those exact bytes. When host bytes change, intentionally refresh with `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --save-dev @pakka/agent@file:artifacts/dependencies/pakka-agent-0.1.0.tgz`, review the changed integrity, then run `npm ci`. Plain lock-only install may retain an old hash for the same file path; explicitly reinstalling the named DEV dependency reads the new bytes. A mismatch is an installation failure, not something to bypass. No migration-worktree path is committed.

The package smoke builds both packages, installs both tarballs into a separate temporary consumer with its own dependencies, compiles the real public declarations, runs the local HTTP integration matrix and the host's full native/C2 suite against installed compiled exports, and checks all eight Pi runtime packages are exactly **1.0.3**. It preserves requests, raw JSONL, journals and ownership markers in ignored/temp evidence. Package artifacts, `node_modules` and dev tarballs are never bundled. Valid devDependency metadata remains in the manifest, but consumers need only the exact peer and its normal dependencies.

The pure injected engine remains available as `DynamiteRuntime`; [`docs/ENGINE-PORTS.md`](docs/ENGINE-PORTS.md) and `examples/headless.mjs` describe that lower-level contract. Historical Pi acquisition helpers are test-only, not an installation path.

## Delivery Limits

This is a reviewed headless integration candidate, not a new TUI/CLI/RPC product. It does not bulk-import legacy Pi/Kappa directories, perform semantic verification, guarantee full durable C2 crash/multi-process admission, support arbitrary Pi extensions/providers, or provide an OS sandbox. Summary quality checks are structural. The host slice supports OpenAI-completions-compatible local providers. Abort is best effort and cannot undo sent calls or billing; fsynced journal/readback evidence is not a complete directory/crash transaction. Parent acceptance and independent review are required before any publication; both packages remain private.
