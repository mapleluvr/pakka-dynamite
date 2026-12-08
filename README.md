# Pakka Dynamite

The [context workbench guide](docs/CONTEXT-WORKBENCH.md) covers source search/expand, direct and delegated compression, configurable application policy, optional Sidekicks and public Compiler composition. The package includes an explicitly loaded [memory skill](skills/dynamite-memory/SKILL.md).

`@pakka/dynamite` provides a headless context strategy for the governed Pakka Durable host. The [package manifest](package.json) declares its version and public peer contract. Current work and adopted expectations start at [docs/OVERVIEW.md](docs/OVERVIEW.md). It numbers effective history, queues reductions, and substitutes completed summaries in outgoing requests. Canonical session entries remain unchanged. No Pi extension registration or discovery runs from the package root.

## Install From Private Tarballs

Install **both** locally built packages in your application:

```sh
npm install --ignore-scripts /path/to/pakka-agent-0.7.0.tgz /path/to/pakka-dynamite-0.5.0.tgz

```

The host is an exact peer, not a bundled mutable session or duplicated declaration contract. Bootstrap retains endpoints, credentials, model policies and `Host`; Dynamite receives only a principal-bound `StrategyBinding`. The same service can bind a managed Conversation Host. Install one service per Conversation, never share a binding between members. See [Durable compatibility and acceptance](docs/DURABLE-COMPATIBILITY.md).

```ts
import {
  createDynamite,
  createDynamiteTools,
  DEFAULT_STRATEGY_ID,
} from "@pakka/dynamite";
import { createHost } from "@pakka/agent";

let service;
// Supply trusted cwd/dataDir/endpoint/model/apiKey and optional finite inference
// models/policies at your composition root, never to the strategy.
const host = await createHost({
  ...trustedHostOptions,
  tools: createDynamiteTools(() => service),
});
const owner = host.connect("dynamite", [
  "real_context.write",
  "context_artifacts.write",
  "model.infer",
]);
owner.activateStrategy({
  id: DEFAULT_STRATEGY_ID,
  hooks: ["real_context.write", "context_artifacts.write"],
});
service = createDynamite(owner.bindStrategy(DEFAULT_STRATEGY_ID));
await service.reduce("#1,#3-5"); // queue only; protected/newest entries wait
await service.flush(); // apply countable items and ready candidates
console.log(await service.info());
service.dispose();
await host.dispose();
```

See [`examples/local-pakka.mjs`](examples/local-pakka.mjs) for a runnable localhost-only bootstrap with no user credentials. `createDynamiteTool` produces the native `ctx_reduce` definition; its callback requires the host-issued invocation scope. Operator calls and model tools share the algorithm but not refreshable authority.

## Service And Configuration

`reduce(tags | targets)`, `flush()`, `status()`, `info()` and `recover()` are async. `config()` returns a detached normalized configuration. `configure(patch)` changes in-memory operator state and cancels the old batch. `cancelCompression()` cancels work; `dispose()` removes this installation's projector and subscription. Configuration is explicit and not written to arbitrary filesystem paths.

Automatic compression is **false by default**. To opt in, configure `autoCompress: true` and an allowlisted `compressionModel` key. `compress()` starts and awaits an opted-in batch; `waitForCompression()` waits for currently tracked background work. Completion of a batch is not proof that a summary was accepted: inspect `status()/info()` and the host binding's `audit()`. Candidates become active only after a trigger or `flush()`.

Model references are host catalog keys (`summary`, or `host/summary`), not arbitrary provider endpoints. Ordered `compressionFallbackModels` and `compressionAttemptsPerModel` use the same fixed target and previous-context framing. Session-model fallback is explicit through `compressionFallbackToSessionModel` and requires an allowlisted definition. A positive `compressionMaxOutputTokens` is consumed by actual inference; zero means no extra caller cap, never unlimited host budget.

Source/content-version edits, navigation ABA, generation/lease changes, shutdown and storage uncertainty stop later attempts. Normal unrelated tail growth is allowed. Reload/newSession rebuilds current views; trusted reopen of a Pakka-created session re-adopts checked records under new leases. It never revives persisted operation tokens. A failed or unknown artifact append stays latched per strategy/session across configuration/cancellation; it is not permission to replay a model call. Missing usage and unpriced cost remain unknown.

## Tool Calling Production

Explicitly select `compressionFormat: "tool"` to generate P1 and source-linked P2/P3/P4 in one governed auxiliary request:

```ts
service.configure({
  autoCompress: true,
  compressionModel: "summary",
  compressionFormat: "tool",
});
await service.compress();
const artifacts = await service.artifacts();
```

The `submit_compaction` declaration requires a summary, local graphs with annotations, recognition clues and unresolved information. The host binds the fixed source scope and exact inference receipt; the strategy checks graph links, source references, field bounds and total bytes before persisting the run/block together. `artifacts()` returns frozen current-branch records with original source/context fingerprints and versions, plus `sourceStatus: "current" | "stale"`; it performs no inference. Only P1 enters the next main request on trigger/flush. Reduce can remove that P1 while its sidecars remain queryable.

The default `compressionFormat: "text"` retains text-only generation. A Tool Calling submission demonstrates mechanical production, provenance and persistence; it does not prove semantic summary quality or graph causality. The opt-in Historian can propose evidence-linked Book changes; free-form semantic quality and causal correctness remain separate evaluation questions. Exact fields and limits are in [the artifact contract](docs/state/artifacts.md).

## Independent History Book And Opt-in Historian

Dynamite owns the History Book read/edit service and ordinary Agent tools. Book roots, immutable entity/provenance indexes, old revisions, annotations and receipts stay in the source business SQLite. It works without Memo or a running Historian. Run `npm run example:history` for a local passive edit/reopen example.

`createHistorian` explicitly consumes committed structured P2/P3/P4 bundles through the paged artifact feed. It uses a separate host-owned `createHistorianSession`, one finite native Conversation per merge, and original-result reconciliation. Agent edits win version conflicts; an unknown result is never replaced by a fresh submission. A fixed source provider exposes Book and original entry ranges to optional Memo/Patchouli consumers. See [History Book usage and resource contracts](docs/HISTORY-BOOK.md).

## Native Compresser Trial

The native driver is an explicit alternative to primitive single-call attempts. Bootstrap owns one long-lived container and may share it across external Hosts:

```ts
import { createCompresserSession, createHost } from "@pakka/agent";

const compresser = await createCompresserSession({
  storageDir: "/absolute/path/to/compresser",
  toolCallingTolerance: 3,
  unresolvedErrorTolerance: 4,
});
const host = await createHost({
  ...trustedHostOptions,
  inference: { ...trustedHostOptions.inference, compresserSession: compresser },
});
const owner = host.connect("dynamite", [
  "real_context.write",
  "context_artifacts.write",
  "model.infer",
]);
owner.activateStrategy({
  id: DEFAULT_STRATEGY_ID,
  hooks: ["real_context.write", "context_artifacts.write"],
});
const binding = owner.bindStrategy(DEFAULT_STRATEGY_ID);
const service = createDynamite(binding, {
  config: {
    autoCompress: true,
    compressionModel: "summary",
    compressionFormat: "tool",
  },
  compressionSession: { maxCalls: 8 },
});
// After the business history contains an eligible compression window:
await service.compress();
console.log(await compresser.snapshot());
service.dispose();
await host.dispose();
await compresser.close(); // Bootstrap closes only after all participating Hosts/services.
```

Tolerances are required, not defaults; 3/4 are example inputs. Host model/policy allowlists and per-job/Session budgets also cap every request. Each source job gets its own internal Conversation; the same external Conversation can trigger several. There is no container Conversation-count setting. Native corrections retain prior drafts and failed tool results and require complete replacement submissions. Each Compressor Conversation independently owns both cumulative counters and its seal/last error; reaching a tolerance leaves other jobs and their returned candidates usable. Independent native windows generate concurrently; only atomic artifact adoption and block-ID allocation are serialized. Local P2/P3 outputs feed a separate asynchronous merge mechanism, not shared compressor history.

This mode requires tool format and one fixed allowlisted model; legacy fallback configuration is rejected. A native job bypasses the primitive retry/fallback chain; re-admitting the same source job retains its Conversation and seal. Every continuation is independently audited against its external source; successful artifact adoption remains separate. Incomplete interrupted work is quarantined on trusted reopen, not automatically replayed. A stale writer claim requires the trusted host `recoverStorageWriter({ storageDir, expectedClaim: { pid, nonce } })` command first. Planned work, sealed results and confirmed retry positions are persisted in SQLite; recreate the service with its saved configuration and call `await service.recover()` under fresh authority. Unknown model effects retain their original reservation and are not replayed. See [persistence state](docs/state/persistence.md) and [the SQLite change](docs/changes/sqlite-persistence.md).

New Session storage is `main.sqlite`, with an explicit backend/schema descriptor, product identity and WAL/FULL policy. Conversation policy retains schema v2 and independent cumulative counts. Current development creates fresh storage; format or identity mismatches are rejected before initialization.

Read [Conversation isolation evidence and remaining scope](docs/verification/COMPRESSOR-CONVERSATION-ISOLATION.md) and [current state](docs/state/artifacts.md). The existing single-call/text path and default autoCompress=false remain available.

## Development And Verification

The exact Agent source, archive and Durable version are fixed in [pairing.json](integrations/pakka/pairing.json); package-lock pins the installation bytes. For a historical reproduction, use the revisions, environment and pair recorded by that verification, with `git -c core.autocrlf=false worktree add --detach <new-path> <commit>`. Previous pairs remain in [integrations/pakka](integrations/pakka/). Stage the unpublished host tarball from an explicit checkout with lane-local dependencies, or supply the matching archive:

```sh
npm run bootstrap:host -- /path/to/pakka-checkout
# Or: npm run bootstrap:host -- /path/to/pakka-agent-0.7.0.tgz

npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run typecheck
npm run build
npm run test:integration
npm run smoke:package -- /path/to/pakka-checkout
npm run example:pakka
```

The bootstrap uses Pakka's audited `pack:agent` staging for a supplied checkout, or inspects a supplied audited tarball, then stages it under ignored `artifacts/dependencies/`. A direct workspace pack bypassing the guard is rejected because its Durable dependency is a build-only `file:` input. [The development pairing](integrations/pakka/pairing.json) pins this new host SHA; the historical `0.2.1 × 0.5.0` and `0.3.0 × 0.5.1` pairs are retained unchanged in [0.2.1-pairing.json](integrations/pakka/0.2.1-pairing.json) and [0.3.0-pairing.json](integrations/pakka/0.3.0-pairing.json); the earlier aggregate-policy trial remains in [0.4.0-pairing.json](integrations/pakka/0.4.0-pairing.json), and the original 0.5.0 Conversation trial is fixed in [0.5.0-conversation-pairing.json](integrations/pakka/0.5.0-conversation-pairing.json). A new host archive must be explicitly rebased with evidence; a different archive is rejected before staged evidence is overwritten. `package-lock.json` independently pins those exact bytes. When intentionally accepting new host bytes, first rebase the pairing with new acceptance evidence while retaining the historical pair, then refresh with `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --save-dev @pakka/agent@file:artifacts/dependencies/pakka-agent-0.7.0.tgz`, review the changed integrity, then run `npm ci`. Plain lock-only install may retain an old hash for the same file path; explicitly reinstalling the named DEV dependency reads the new bytes. A mismatch is an installation failure, not something to bypass. No migration-worktree path is committed.

The package smoke builds Dynamite and consumes the exact audited host tarball used by development (SHA-256 must match both pairing and staging provenance), installs both into a separate temporary consumer with its own dependencies, compiles real public declarations, and runs the complete local HTTP Dynamite integration matrix against installed compiled exports plus the host's independent cut/artifact/inference smoke. [The Conversation-isolated trial](docs/verification/COMPRESSOR-CONVERSATION-ISOLATION.md) records its historical cohort. The current production cohort comes from the selected Agent archive; [pairing.json](integrations/pakka/pairing.json) and the lockfile are its version authorities. The pi-coding-agent oracle, pi-agent-core, pi-tui and pi-mcp must be absent; the Compresser declares only its controlled submission tool. It preserves requests, SQLite/WAL, storage descriptors and writer evidence in ignored/temp artifacts; logical record assertions use public Storage and consistent backup rather than raw main-file bytes. Package artifacts, `node_modules` and dev tarballs are never bundled. Valid devDependency metadata remains in the manifest, but consumers need only the exact peer and its normal dependencies.

For the installed Book path, take the two `tarballs[].path` entries in `artifacts/package-smoke/summary.json` from a successful package smoke and run `npm run smoke:history -- <agent.tgz> <dynamite.tgz>` here. It installs only these public packages outside the repository and checks production, reading, editing, annotations and original Session reopen without Memo. [pakka-memo](https://github.com/mapleluvr/pakka-memo) owns its Compresser → Historian → Book → Patchouli consumer in `consumer/history` and runs it from that repository with `npm run smoke:history -- --agent <agent.tgz> --dynamite <dynamite.tgz> --mas <mas.tgz>`. Keep archive hashes alongside tested revisions; shared package versions alone do not identify a pair. The previous combined-runner result remains tied to Pakka `624756f185d438a75371c4061e5e670b92cdfc31`.

The pure injected engine remains available as `DynamiteRuntime`; [`docs/ENGINE-PORTS.md`](docs/ENGINE-PORTS.md) and `examples/headless.mjs` describe that lower-level contract. Historical Pi acquisition helpers are test-only, not an installation path.

## Delivery Limits

This is a headless compatibility artifact. The new Tool Calling library evidence is tracked in [its change record](docs/changes/tool-calling-artifacts.md). The historical 0.2.0 library baseline and the corrective 0.2.1 optional product seam each completed the selected adversarial protocol with OK with notes. The product review's missing-script source identity was corrected before delivery; a product-only positive budget-refusal observer remains an explicit evidence limit. Pakka's [historical acceptance](../pakka/docs/verification/DYNAMITE-PRODUCT-ACCEPTANCE.md) and [original pair](../pakka/docs/archive/integrations/dynamite/core-m6-pairing.json) own the bounded server@0.5.0 product decision; this library does not activate itself. It is not a new TUI/CLI/RPC product. [The library acceptance record](docs/DURABLE-LIBRARY-ACCEPTANCE.md) retains both opinions, the remaining classification dissent and gate evidence. It does not bulk-import legacy Pi/Kappa directories, perform semantic verification, add its own cross-Session delivery/recovery, support arbitrary Pi extensions/providers, or provide an OS sandbox. Core MAS persistence and fault boundaries remain those of the exact accepted host. Durable entries retain native kinds and `raw.model[]`; the adapter does not rewrite them to legacy records. Summary quality checks are structural. The host slice supports OpenAI-completions-compatible local providers. Abort is best effort and cannot undo sent calls or billing; local commit/readback and process-interruption evidence is not a power-loss or cross-resource atomicity guarantee. The operator authorized public GitHub source delivery after the 2026-12-01 domain extraction checks. npm packages remain private; npm publication is a separate operator decision.
