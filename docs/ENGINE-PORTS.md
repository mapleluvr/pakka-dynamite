# Engine Port Handoff

This guide covers `DynamiteRuntime`, the headless engine behind the [context workbench](CONTEXT-WORKBENCH.md). A custom integrator adapts a reviewed `@pakka/agent` binding to these structural ports. Most consumers can use the shipped `createDynamite(binding, options)` adapter or the optional `@pakka/dynamite/webui` product assembly. Root import registers no Pi extension. See `src/ports.ts` for the engine’s frame, job and projection declarations.

## Operations And Ports

```ts
const runtime = new DynamiteRuntime({ config, ports, now });
await runtime.reduce(parseTags("#3,5-7").targets, "user", view);
await runtime.flush(view);
const plan = await runtime.projection(view);
await runtime.startCompression(view, {
	model: { provider: "host", id: "summary-key" },
	fallbacks: [{ model: { provider: "host", id: "fallback-key" } }],
	attemptsPerModel: 2,
	signal,
});
const status = await runtime.status(view);
const sidecars = await runtime.artifacts(view);
const description = await runtime.info(view);
runtime.shutdown();
```

`autoCompress` remains false by default. Resolve config model strings/session fallback through the sanitized host catalog and pass an explicit ordered `CompressionTrigger`. The engine owns window selection. Primitive jobs use attempts per model and fallback order; a job declaring handlesCorrections delegates repair to its native driver and bypasses that outer retry/fallback chain. Independent handlesCorrections windows dispatch concurrently. Atomic artifact adoption is ordered separately with a fresh frame/version and block ID inside the completion queue; every started native job is drained before releasing batch ownership, including a later planning/admission failure. Primitive generation retains its ordered retry/fallback policy. Each native Conversation owns its tolerance counters/seal; local P2/P3 outputs are inputs to a separate asynchronous merge mechanism.

The host owns allowlists and total budgets. No credentials, endpoints or registry objects belong in a trigger.

- `HostView.readFrame()` returns an atomic `RuntimeFrame`: opaque `basis`, lifecycle `{ generation, navigation, owner }`, session/leaf identity, all raw entries/messages for numbering, effective context entries/messages, per-effective-entry `contentVersion`, protected boundaries, usage, and a namespaced artifact snapshot.

- `RuntimePorts.createJob(scope)` returns a `CompressionJob` or `Promise<CompressionJob>` with `signal`, `check()` and `infer(request)`. The engine awaits job preparation, so fixed-plan persistence completes before provider dispatch. Each scope binds one fixed target and previous context, ordered source IDs, SHA-256 fingerprints, host content versions, exact messages, model chain and finite `maxAttempts`. The engine requests one job for a window; primitive mode uses its complete retry/fallback chain, while conversational mode uses a finite request ceiling owned by the native port. It does not refresh a revoked job.
- `RuntimePorts.append({ basis, expectedVersion, artifactKey, records, job, attemptIds, checkpoint })` atomically validates authority/version and physical persistence, returning a receipt or Promise of `{ status: "committed", version }`, `failed` or `unknown`. The engine awaits confirmation; run/block, the complete P1–P4 bundle, exact adoption and the local checkpoint share one host commit. Failed/unknown receipts, exceptions, malformed records and unreadable completion data latch the engine for that namespace. They never authorize inference replay. Artifact versions are strings at this boundary; preserve a one-to-one mapping to the host version.
- `RuntimePorts.audit(outcome, scope, reason)` is optional non-active quarantine for late results/usage. Failure of audit does not restore authority or create an active block. The host also records its own sent attempts.
- `config()` returns normalized config; a caller-supplied config function is rechecked between attempts. Changing config stops the old chain. `status()` and `info()` use the same artifact fold and expose unknown usage.
- `compressionFormat: "tool"` requests one declarative output tool through `InferenceRequest.outputTool` and receives `SummaryResult.toolCall`. The port forwards the host's exact `attemptId` and usage on both success and failure. `artifacts(view)` returns frozen current-branch sidecars and provenance without creating a job; [the artifact contract](state/artifacts.md) owns schema, limits and source status.
- `createReduceTool({ runtime, view })` is host-neutral. Its `view(ctx)` MUST use the host-issued invocation scope, not capture a fresh unscoped frame after an await. The integrator owns native tool registration and invocation adaptation.

## Projection Intents

`ProjectionResult` returns `{ status, basis, artifactVersion, entryPatches, summaryRanges }`. The basis is exactly the host-issued object. A trigger that writes records is followed by an atomic re-read and a check that the frame version equals the committed receipt; the returned plan uses that fresh basis. An unrelated version change is not silently accepted.

An `EntryPatch` is `{ entryId, messages }`. The integrator diffs messages against the SAME host frame by index and emits content-only host patches for changed content. Preserve native IDs/names/arguments and non-text content; do not replace system/loadout or excluded entries. A `SummaryRange` is `{ sourceEntryIds, text?, scope, job }`. `text` includes the strategy's Compaction marker. Missing `text` is explicit range omission and must not restore raw sources.

```ts
const result = await runtime.projection(view);
const hostPlan = {
	status: result.status === "disabled" ? "disabled" : "apply",
	basis: result.basis,
	patches: contentOnlyPatchesFromSameFrame(result.entryPatches),
	replacements: result.summaryRanges.map((range) => ({
		sourceEntryIds: range.sourceEntryIds,
		summary: range.text ?? null, // explicit omission on the pinned host
		jobScope: hostJobFor(range.job).scope,
	})),
};
```

The pseudocode shows engine summary ranges. The shipped adapter also replaces eligible completed `ctx_compress` interactions as a whole after adoption to omit duplicate replacement text. Live call/result pairs and the stored original are preserved. Direct submissions need no inference attempt; the adapter still checks authority for applying the range. Keep an identity map/closure from the engine's `CompressionJob` wrapper to the actual host job, preserving `jobScope` identity. The engine also exposes exact `scope` metadata for validation/audit; it is data, not a capability. Host validation remains authoritative for ID/order, boundaries, native tool protocol, owner lease and basis/job revalidation after every await. Do not implement a second permission kernel in the adapter.

`onContext()` is an async message-level compatibility surface used by the migrated behavioral checklist. It checks source provenance and job authority but returns no host projection basis. Use `projection()` for governed installation, never directly install `onContext()` into a Pi slot.

## Host DTO Mapping

Against the published Strategy API snapshot:

- Preserve `ContextFrame.basis` unchanged; map lifecycle from `generation`, `navigationId`, `leaseId`.
- Map `entries[].raw` (plus IDs/parentage) into `fileEntries`, active projection in order into `contextEntries`, and `ProjectedEntryDTO.fingerprint` into `contentVersion`. On the Durable path, raw per-entry messages come from the entire ordered `raw.model[]`, not the old `message/custom_message` fields. Keep native kinds, heads, edits, metadata and original IDs unchanged. Empty/display-only entries contribute no messages; a multi-message entry keeps one ordinal. Effective edits must not renumber entries. Protect `system` and head/host-summary checkpoints explicitly.
- Map a host job using `binding.createJob(scope.basis, { planId, targetEntryIds, contextEntryIds, maxCalls: maxAttempts, metadata, requireArtifactReceipt })`, then await `prepare()` for execution plans. Metadata preserves normalized configuration, ordered model keys, fixed versions/window positions and `inputBlockId`; it carries no credentials or execution token. Forward `check`/`signal`. A completed artifact uses a fresh authorization-only job; a pending plan restores its original job and allowance through the host recovery port.
- Map inference model identity to the allowlisted `modelKey`; instructions to `systemPrompt`; framed messages to the host's supported summary prompt; `options.maxTokens` to `maxOutputTokens`; and thinking/cancellation to supported host APIs. Completed output maps to `{ text?, toolCall?, model, attemptId, usage? }`. Tool mode forwards `outputTool` to the public host and returns its detached call DTO; only one complete `submit_compaction` call is eligible. Explicit compressionSession: { maxCalls } maps to SourceJob.converse with a frozen-call validator for the complete summary, source references and persisted sidecar envelope. Its result carries all native attempt IDs and reported usage; the engine records aggregate usage only when all rounds are known, while adoption uses the final exact attempt. Bootstrap shares an adapter-owned createCompresserSession facade through each external Host; it is not passed to model tools or used as a mutable native handle. Failed/quarantined output throws with returned usage attached when known, preserving unknown spend otherwise. Do not retry a host storage/lifecycle failure as a provider error.
- Await append through the job scope when present, otherwise through the supplied frame basis. Forward exact attempt IDs and ready/finished checkpoints. A host `conflict` is a failed receipt, never a committed write. Construct finite JSON records with omitted optional undefined fields; strict domain decoding preserves known-field validation rather than repairing malformed candidates.
- On reload/navigation/newSession/revocation, call `shutdown()` on the old runtime immediately. On a fresh ready event construct a new runtime and scoped views. Never refresh an old tool invocation/frame/job.

The exact effective cap must be enforced by the host provider option/model cap, not by a Pi compact preparation field. Component tests verify 64/128 enter `options.maxTokens`; actual localhost wire enforcement is the host/integrator acceptance responsibility.

## Provenance, Recovery And Failure

Run/block records retain ordered source IDs, target/previous-context fingerprints and content versions. Both completion and later application compare effective content AND versions. Ordinary tail growth remains valid. Source edits (including edit-back ABA), branch navigation/ABA, generation/owner changes, abort/shutdown and unknown storage cannot activate late results. In-memory completed job authority is tied to its lifecycle; a new runtime may re-adopt validated records using a fresh host job. Persisted operation tokens are never revived.

`decodeRecord()` is a pure diagnostic optional decoder. Active acquisition MUST use `decodeRecords()`, which rejects malformed/partial known fields instead of silently dropping them. New active/recovered blocks require complete source/previous-context proof. Header/fold compatibility is retained for the checklist, not permission for automatic legacy directory import. `DynamiteService.recover()` reauthorizes the fixed persisted work, configuration and source proof. A planned job can issue its first request; a confirmed failure uses the saved next-model position and absolute retry time; a sealed result performs local validation/adoption without new HTTP. Unknown requests retain their original reservation. Compresser/source completion gaps reconcile the original child and request digest, not a replacement inference. Details are declared in [persistence state](state/persistence.md).

Usage absent from failures/successes is `unknown`, not confirmed zero. Numeric totals are reported lower bounds when unknown runs exist. Late or revoked results can enter the audit port only; shutdown suppresses notification and active writes. The host must keep unknown storage latched across runtime reconstruction/reopen; constructing a new engine is not a recovery protocol for an unknown physical transaction.

## Preserved And Changed Coverage

The original 255 behavioral cases remain. Window selection, canonical/excluded mapping, protected tails, queued reductions, native tool identity, triggers, framing, retry/fallback and durable failed-plan coverage are retained. FS/Pi acquisition is moved to `tests/helpers`, exercising the same production engine asynchronously. Historical Pi auth/compact characterizations remain test-only, not production cap evidence.

Three old expectations intentionally change: misaligned messages now reject; post-shutdown completion is quarantined rather than stored as an active block; malformed JSONL rejects rather than skipping records. Two hand-written candidate fixtures gained independently computed provenance so their existing flush/trigger assertions stay meaningful. No baseline case is deleted/skipped. Pi UI components/data remain in source and tests but are not built/auto-installed as a Pakka TUI.

## Build And Integration Checks

```text
# Run from this checkout; the host checkout/tarball is intentionally explicit.
npm run bootstrap:host -- /path/to/pakka-integration
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run typecheck
npm run build
npm run test:integration
npm run smoke:package -- /path/to/pakka-integration
npm run example:pakka
```

`bootstrap:host` builds and stages the unpublished `@pakka/agent` tarball under ignored `artifacts/dependencies/`; use the explicit host argument even when the package-lock already names that path. If the host bytes change, refresh the lockfile with the named DEV dependency command documented in the root README, then run `npm ci`. A lock integrity mismatch is an installation failure, not something to bypass.

The source checks exercise the engine and adapter in this checkout. `smoke:package` is the shipped integration gate: it builds/packs Dynamite and consumes the SHA-256-pinned, audited host tarball prepared by `bootstrap:host`, installs both into an isolated external consumer with no workspace links, compiles public declarations, runs the deterministic example and complete local HTTP Dynamite matrix including Durable multi-Conversation and review regressions, plus the installed host's independent smoke. Use the [current pairing](../integrations/pakka/pairing.json) and [workbench verification](verification/context-workbench-2026-12-08.md) for the selected host. The earlier Conversation-isolated trial used Pi AI/Chord/Telemetry `1.4.0`, bundled Durable `1.4.0-pakka.1` and pi-codemode `1.4.0`; its counts belong to that cohort. The coding-agent oracle, agent-core, TUI and MCP must be absent; package presence does not grant additional model tools. Preserve its requests and SQLite/WAL/storage-descriptor evidence from the isolated consumer; query committed records through public Storage using a consistent snapshot. Do not use shared symlinked dependencies or a migration-worktree path in a package.

The lower-level `DynamiteRuntime` example remains useful for port-only consumers, but it is not a substitute for the explicit two-package smoke. Any older handoff text that calls verification "component-only" describes the pre-integration state and is historical.
