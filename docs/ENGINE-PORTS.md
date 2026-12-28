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
- `RuntimePorts.append({ basis, expectedVersion, artifactKey, records, job, attemptIds, checkpoint, retryConflict })` atomically validates authority/version and physical persistence, returning a receipt or Promise of `{ status: "committed", version }`, `failed` or `unknown`. The engine awaits confirmation; run/block, the complete P1–P4 bundle, exact adoption and the local checkpoint share one host commit. Failed/unknown receipts, exceptions, malformed records and unreadable completion data latch the engine for that namespace. They never authorize inference replay. Artifact versions are strings at this boundary; preserve a one-to-one mapping to the host version.

Only a confirmed no-commit returned as `conflict` is eligible for local rebasing with `retryConflict`. Re-read the authorized frame and check the fixed work, coverage and source versions for at most two additional attempts. Keep the model attempt and sealed output. Allocate a fresh transaction ID before each atomic submission. If a response is lost, look up that exact transaction in the authorized journal and verify the expected successor version. Missing proof keeps the write latch. Current authorized frames still serve historical search/expand; these reads never grant dispatch. On recovery, isolate uncertain reservations and overlapping windows and report the remaining work after independently recoverable windows finish.
- `RuntimePorts.audit(outcome, scope, reason)` is optional non-active quarantine for late results/usage. Failure of audit does not restore authority or create an active block. The host also records its own sent attempts.
- `config()` returns normalized config; a caller-supplied config function is rechecked between attempts. Changing config stops the old chain. `status()` and `info()` use the same artifact fold and expose unknown usage.
- `compressionFormat: "tool"` requests one declarative output tool through `InferenceRequest.outputTool` and receives `SummaryResult.toolCall`. The port forwards the host's exact `attemptId` and usage on both success and failure. `artifacts(view)` returns frozen current-branch sidecars and provenance without creating a job; [the artifact contract](state/artifacts.md) owns schema, limits and source status.
- `createReduceTool({ runtime, view })` is host-neutral. Its `view(ctx)` MUST use the host-issued invocation scope, not capture a fresh unscoped frame after an await. The integrator owns native tool registration and invocation adaptation.

## Projection Intents

`ProjectionResult` returns `{ status, basis, artifactVersion, entryPatches, summaryRanges }`. The basis is exactly the host-issued object. A trigger that writes records is followed by an atomic re-read and a check that the frame version equals the committed receipt; the returned plan uses that fresh basis. An unrelated version change is not silently accepted.

An `EntryPatch` is `{ entryId, messages, receipt? }`. Optional receipt metadata identifies the owned tool header for feedback. Do not apply it twice. Carry prose ordinals only on later eligible inputs and paired receipts. Persist new `addressBindings` (reply ID, carrier ID) together with any new prefix decisions under the current branch and expected artifact version. Recheck the source contributions and use the returned basis. These are planned addresses, not transport receipts. For standalone spent Assistant prose, include `result.omissions` as checked ranges; never change a native message role with a content patch. The integrator diffs messages against the SAME host frame by index and emits content-only host patches for changed content. Preserve native IDs/names/arguments and non-text content; do not replace system/loadout or excluded entries. A `SummaryRange` is `{ sourceEntryIds, text?, scope, job }`. `text` includes the strategy's Compaction marker. Missing `text` is explicit range omission and must not restore raw sources.

```ts
const result = await runtime.preflight(view);
const summaries = result.summaryRanges.map(range => ({
	sourceEntryIds: range.sourceEntryIds,
	summary: range.text ?? null,
	jobScope: hostJobFor(range.job).scope,
}));
const hostPlan = {
	status: result.status === "disabled" ? "disabled" : "apply",
	basis: result.basis,
	patches: contentOnlyPatchesFromSameFrame(result.entryPatches),
	replacements: orderAndCheckAgainstFrame([...summaries, ...(result.spentCalls ?? []), ...(result.omissions ?? []), ...(result.historyRanges ?? [])]),
};
```

Use the current frame's visible source order across summary and interaction ranges. Reject gaps within a range, overlapping replacements, boundaries and partial native groups. A single stage can carry several ranges with live user turns between them. Keep full evidence authorization and obtain exact authorization-only jobs for those ranges. Only the first carries text. The engine includes eligible completed `ctx_compress` interactions in `spentCalls` after adoption to omit duplicate replacement text. Live call/result pairs and the stored original are preserved. Direct submissions need no inference attempt; the adapter still checks authority for applying the range. Keep an identity map/closure from the engine's `CompressionJob` wrapper to the actual host job, preserving `jobScope` identity. The engine also exposes exact `scope` metadata for validation/audit; it is data, not a capability. Host validation remains authoritative for ID/order, boundaries, native tool protocol, owner lease and basis/job revalidation after every await. Do not implement a second permission kernel in the adapter.

`onContext()` and `preflight()` apply eligible edits before route admission. Use `preflight()` for governed installation; its basis binds the current artifact version.

Force allows one extra application of ready edits, including background summaries. An unavailable window skips the percentage comparison. Check the explicit route limit against the encoded request separately. Propagate authority, cancellation, storage and version failures at their own boundaries.

Store the exact records received by `append`. For a split stage the stored source proof includes the ordered coverage as well as the original content hash. Decoded artifact views and inference scopes retain the content hash. A host must not replace the stored proof with that hash. See the [storage contract](state/persistence.md#存储与提交).

### Optional primary request ports

A projector can accept a third argument, an async preview of an apply plan. The host binds each preview to one request, work, protected entries, route, model policy and artifact basis. It returns a fingerprint, protocol coverage, measured input, reliable lower bound, native output, explicit input limit and optional one-use Cut target. No preview dispatches or adopts a Cut. After any new ordinary adoption, re-encode against its confirmed basis. Native output may change when Pi recalculates its clamp. The host rechecks the final payload and route before committing the selected `adoption` against the current journal version. A refusal retains the whole plan for the native gate and an optional `projectionReason`. Hosts without preview use ordinary projection and Force; they receive no new automatic Cut.

The Conversation actions are version 1. `primary-work` takes zero or more of `workId`, `receiptId`, `continuationId` (all supplied IDs must match). With no IDs it asks for the latest work. Distinguish unavailable, available with null work, and a work with optional per-list `omitted` counts. `history` independently addresses the current branch. `history-source` reads `{version, tag, offset?}` with a UTF-16 offset; follow `nextOffset` until null. Use the passive `prepareHistory` port when available. `continue-primary` takes `{workId, revision, continuationId, cut?:true}`. Keep the original continuation ID for read-only reconciliation. Work visibility does not grant execution authority. Recheck read, send and (for Cut) manage against the target before publication and dispatch; the host owns exclusive admission. See [action schemas](../src/primary-contract.ts).

## Host DTO Mapping

Against the published Strategy API snapshot:

- Preserve `ContextFrame.basis` unchanged; map lifecycle from `generation`, `navigationId`, `leaseId`.
- Map `entries[].raw` (plus IDs/parentage) into `fileEntries`, active projection in order into `contextEntries`, and `ProjectedEntryDTO.fingerprint` into `contentVersion`. On the Durable path, raw per-entry messages come from the entire ordered `raw.model[]`, not the old `message/custom_message` fields. Keep native kinds, heads, edits, metadata and original IDs unchanged. Empty/display-only entries contribute no messages; a multi-message entry keeps one ordinal. Effective edits must not renumber entries. Protect `system` and head/host-summary checkpoints explicitly.
- Map a host job using `binding.createJob(scope.basis, { planId, targetEntryIds, contextEntryIds, maxCalls: maxAttempts, metadata, requireArtifactReceipt })`, then await `prepare()` for execution plans. Metadata preserves normalized configuration, ordered model keys, fixed versions/window positions and `inputBlockId`; it carries no credentials or execution token. Forward `check`/`signal`. A completed artifact uses a fresh authorization-only job; a pending plan restores its original job and allowance through the host recovery port.
- Map inference model identity to the allowlisted `modelKey`; instructions to `systemPrompt`; framed messages to the host's supported summary prompt; `options.maxTokens` to `maxOutputTokens`; and thinking/cancellation to supported host APIs. Completed output maps to `{ text?, toolCall?, model, attemptId, usage? }`. Tool mode forwards `outputTool` to the public host and returns its detached call DTO; only one complete `submit_compaction` call is eligible. Explicit compressionSession: { maxCalls } maps to SourceJob.converse with a frozen-call validator for the complete summary, source references and persisted sidecar envelope. Its result carries all native attempt IDs and reported usage; the engine records aggregate usage only when all rounds are known, while adoption uses the final exact attempt. Bootstrap shares an adapter-owned createCompresserSession facade through each external Host; it is not passed to model tools or used as a mutable native handle. Failed/quarantined output throws with returned usage attached when known, preserving unknown spend otherwise. Do not retry a host storage/lifecycle failure as a provider error.
- Await append through the job scope when present, otherwise through the supplied frame basis. Forward exact attempt IDs and ready/finished checkpoints. A host `conflict` is a failed receipt, never a committed write. Construct finite JSON records with omitted optional undefined fields; strict domain decoding preserves known-field validation rather than repairing malformed candidates.
- On reload/navigation/newSession/revocation, call `shutdown()` on the old runtime immediately. On a fresh ready event construct a new runtime and scoped views. Never refresh an old tool invocation/frame/job.

The exact effective cap must be enforced by the host provider option/model cap, not by a Pi compact preparation field. Component tests verify 64/128 enter `options.maxTokens`; actual localhost wire enforcement is the host/integrator acceptance responsibility.

## Standalone step feedback

`@pakka/dynamite/step-feedback` exports `createStepFeedback`, `planReduction`, `reductionText` and `REDUCE_GUIDANCE`. The same subpath provides `argumentText`, `queueTokenWeights` and `spentCallRanges`. The compiled module depends only on Node built-ins. The package still has its existing host peers.

Create one renderer per active conversation. Feed it ordered effective entries at the final request projection, including the unchanged prefix. Supply a scope that changes with session/lifecycle, model, known prompt, tool and encoder changes and summary substitutions. A supplied contentVersion must cover the full effective contribution. Pass hidden and pending **entry IDs**, never user-supplied ordinals in their place. Keep forecasts and status reads off this path. Add the returned labels to the corresponding tool text in the request only. A renderer observes local projections; opt in to usage only when the host can vouch for comparable accounting. A host or downstream provider can still alter the final wire representation.

Resolve and validate targets against the host snapshot before calling `planReduction`. Append only its newly accepted targets under the original host authority and basis, then format the receipt after a successful write. An unchanged target needs no write. The helper issues no authority and does not infer storage success.

Pass the full alignment sequence as the final argument to `planReduction` to support completed interactions. Persist the returned message target including its optional `callGroup` digest through queue and apply. Legacy targets carry no proof. Keep `argumentText` local to request estimation and use `queueTokenWeights` with actual pending/applied targets, protection and coverage to avoid crediting retained inputs. A local encoder can see private arguments; it must never send or log them.

For an aligned request, `spentCallRanges` checks applied marks, the exact current group and protection/coverage. `ProjectionResult.spentCalls` supplies the resulting disjoint `{sourceEntryIds, summary}` replacements to the Pakka adapter. An adapter with atomic replacement support must use **one** replacement per group and suppress the fallback entry patches for those IDs. Otherwise keep the native fallback intact. Never splice a placeholder into executable arguments or quote plugin payloads in a spent-call marker. Recheck against actual hook messages if earlier extensions can change them.

## Standalone evidence reads and edited interactions

`@pakka/dynamite/context-retrieval` exports `createContextIndex(db)`, `rawContextText` and `createContextReader(index, data, entries, countText?, sourceScope?)`. Use the current authorized path only. Pass the stable session/conversation identity as sourceScope and bind document versions to their source. Refresh the reader at each invocation. Synchronize first; for an immediate continuation pass `continuation: true` and `filterResident: true` when excluding resident entries. These checks keep the existing rank view while revalidating its sources. A read grants no continuing authority.

`@pakka/dynamite/tool-pairs` provides `pairView`, `pairProjection`, `decodePairRecord` and `originalField`. Fold only on-path records. Persist the returned record once, associate applied keys with the host trigger, and re-project from a fresh snapshot. An edited interaction is explicitly labelled JSON history containing the retained data, including unselected siblings. Deliver each complete group via a single checked range (`spentCalls` in the Pakka plan); never emit an executable call with projected arguments. If the host cannot carry the group atomically, keep the original messages. The fallback used by simple whole-group reductions still contains labels only.

## Request-bound application scheduling

`@pakka/dynamite/application-policy` provides the standalone `createRequestPlanner()` adapter, lower-level `createApplicationPlanner()` and `pressureFor()`. Use one instance per conversation, at the primary request boundary only. Compute current and candidate projections from the same authorized frame, selected ready blocks and countable targets. Include the cost of whole retained calls, replacement text, placeholders and restored residual sources. Pass model-visible material text, a fallback weight and optionally a local counter. Keys and counts cache one frame; the planner stores no raw bodies. A decision confers no authority. The host must still revalidate and commit via the ordinary writer before using the projected saving.

`status({application:true})` uses the same material rules with a fresh local cache. The optional `feedback.countText` is a host-supplied SDK callback; default product assembly keeps heuristic weights. Route admission measures the final encoding separately. Never subtract an estimated saving from an already re-encoded request.

`RuntimeFrame.planning` may supply a route scope, prompt-only usage flag and local counting/trust callbacks. Change scope on host-visible route, policy, deployment or loadout changes. `requestEvidence(entries, trustUsage)` on the feedback subpath reports the latest successful assistant identity even when accounting is unavailable. Only explicitly trusted complete prompt usage may calibrate a declared window; two or more recent comparable differences enable growth forecasting. Do not pass secrets as scope labels or send material to a remote counter. Recreate observations after lifecycle replacement.

`ProjectionResult.pressure` is optional and uses the same horizon for estimated occupancy, scheduled net savings, minimum gap and recommended sweep. Pass it with `residentTokens`, `protectedIds`, hidden and pending targets to the request-only renderer. Set `resume: true` to baseline historical backlog on initial observation. A later short receipt can carry one old-material review. Keep explicit Force checks independent of these estimates and optional annotations.

Pass `ProjectionResult.targetReview` through to the same renderer, including observations with `imminent: false`. It reports a pending batch with positive net savings, current occupancy, effective target and the upper bound for that target. `ready` still occupies the request. The renderer uses `imminent` for an advisory before ordinary application and uses relief observations to re-arm. A transient forecast dip as occupancy rises does not invite another warning. A suitable receipt may carry the advisory alone even when no further reductions are needed. The host keeps ownership of settings and applies any user change on a subsequent plan. No extra turn, approval gate or settings authority is created.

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
