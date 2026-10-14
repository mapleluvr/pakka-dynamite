# Pakka Dynamite migration — execution contract

This document records the original Pi-to-Pakka migration, including its historical lane plan. The current Durable/MAS compatibility pairing and changed storage/fixture assumptions are in [DURABLE-COMPATIBILITY.md](DURABLE-COMPATIBILITY.md); those take precedence for `dynamite@0.2.0 × agent@0.5.0`. The safety and algorithm constraints below still apply.

## Scope

Source: private pi-dynamite 49b09fc1528b451c060983b1d456ea3dc9faee7b. Destination: private mapleluvr/pakka-dynamite, package @pakka/dynamite. Host: sibling Pakka monorepo, @pakka/agent. Pi runtime cohort remains exactly 1.0.3.

Deliver a reviewed, usable headless integration: stable numbering, protected tail, reduction queue/flush, request-local summary blocks, fixed-window background compression with ordered retry/fallback and previous-context framing, scoped storage/inference, stale-result protection and actual wire output limits. Preserve native main-run steering/follow-up and existing host regression contracts.

Not this delivery: a new Pakka TUI/CLI/RPC product, automatic import/backfill of historical Pi/Kappa directories, semantic P1/P2/P3/P4 work, full legacy C2 crash durability, arbitrary Pi extension compatibility or an OS security sandbox. Preserve UI components/data where useful, but do not claim integrated interactive UI. Automatic compression stays false by default. Existing Pakka-session reopen should be supported if necessary to prove record/failed-plan recovery; it is not bulk legacy migration.

## Non-negotiable boundaries

- Only the host's internal adapter (`durable-adapter.ts` on the current path) holds mutable Pi objects/credentials. Public APIs expose frozen data and principal-bound opaque capabilities/closures.
- Supported public SDK callback slots may be configured/composed while retaining Pi's installed projection chain. This is callback configuration, not permission to replace methods, access private fields, deep-import internal modules or patch Pi source. A slot must remain installed through reload and be proven at the HTTP boundary.
- Native compaction remains disabled. Normal Dynamite operations do not append host compaction/context_edit entries; canonical raw history persists.
- An active projector is governed by the precise real_context.write lease; artifact-only ownership cannot project. Artifact writes are also enforced, not merely named.
- Reject active-projector permission/alignment/protocol/unknown-storage failures before sending an unauthorized provider request. Do not rely on a swallowed Pi context-hook exception.
- Preserve every system/loadout checkpoint in order. Treat host summary/system boundaries as protected, not ordinal targets. Preserve excluded messages and native call/result associations; reductions retain tool IDs/names/arguments, and may remove stale thought signatures.
- Async results check generation, branch-navigation/ABA, owner lease, source and previous-context content. Ordinary tail growth is allowed; whole-session epoch equality is not the async validity criterion.
- Check scope before EACH future window/attempt and after asynchronous auth/provider work. Revocation abort is best effort for sent calls, not cost rollback. Late results/usage may enter host audit/quarantine, never silently become active blocks.
- Unknown storage must not cause model replay/fallback. Failures without usage are not proof of zero cost.
- Only localhost deterministic providers and temporary isolated profiles in tests. Never read user credentials or call paid models. Final smoke installs external tarballs without ancestor workspace dependencies or root overrides.

## Shared contract direction

Host owns the public protocol, strategy owns the algorithm. Host writer publishes exact exported TypeScript interfaces and usage example in its handoff. Core writer supplies injectable ports rather than hardcoding host import paths. Integrator adapts the two without creating a second permission kernel.

Required host capabilities (names may be made idiomatic, semantics are fixed):

1. A principal that explicitly activated an existing strategy can obtain a frozen strategy binding for that strategy. Missing/wrong hook or a deactivated binding fails closed. Preserve existing Client APIs.
2. Binding reads an atomic frame: session/cwd/leaf/generation/navigation identity, raw entry IDs/parentage, effective projected entry-to-message mapping, protected boundary information, sanitized current model/usage and a scoped artifact snapshot/version. No raw session/registry.
3. Binding installs one lease-bound projector. Projector returns a typed plan with an opaque basis, per-source-entry message patches and summary-range replacements (source IDs + summary text). Host applies it over the canonical projection, validates IDs/order/protocol and rechecks lease/basis after await. Source edits outside a replacement preserve native tool identities/arguments. Replacements may not cross system/host-summary boundaries or split call/result pairs. Host must not understand Dynamite marker formats or its record schema.
4. Binding reads/appends JSON artifact records in its strategy+session namespace with expected-version receipts and physical persistence checks. Unknown/partial transactions latch failure rather than disappear under a permissive parser. Frame/request or scoped-job authority is mandatory. Configuration can initially be explicit immutable constructor config; runtime config changes, if exposed, must invalidate relevant jobs safely rather than write arbitrary paths.
5. Binding mints source-scoped job capabilities and provides a sanitized model catalog plus a real host-managed summary/inference operation. Grant model execution explicitly (for example model.infer); do not equate artifacts ownership with permission to spend. Host bootstrap owns allowed model definitions/endpoints/auth and finite per-binding/job call budgets. Auxiliary inference never goes through main Client.submit. Pass consumed public request options/model cap, not unknown preparation fields.
6. Binding offers cancellation/lifecycle notification sufficient to stop pending batches and reconstruct current views after reload/newSession without stale closures. Persisted data may be re-adopted under fresh authority; persisted operation tokens never revive.
7. Registered tools receive a host-issued invocation scope, or equivalent checked mechanism, so a late old-session tool cannot capture fresh authority and write new-session reduce state. Keep existing simple tool callbacks compatible. Direct operator service methods and model tools are distinct adapters over the same algorithm.

A projector that commits its own trigger records must re-read/rebase its artifact version before returning the resulting plan. Do not accidentally reject every authorized trigger due to its own write, or accept unrelated concurrent artifact changes.

## Core refactoring direction

Keep algorithms and existing tests where their semantics remain valid. Separate filesystem record/config acquisition from record folding/snapshot construction; support an injected production store. Fixed plans carry target/context IDs and content fingerprints through every attempt/completion/application, not only retry restoration. Preserve target messages and range through fallback. Lifecycle/storage cancellation is not an ordinary model failure to retry.

The default Pakka entry must not load/register the old Pi ExtensionAPI, claim native ctx, read auth, call Pi compact directly, or write uncontrolled session files. Pure summarizer framing and quality verification remain in the strategy. Legacy helper tests are evidence, not permission to keep a default runtime bypass.

Public package should expose an explicit install/create service using a host strategy binding, typed reduce/flush/status/config operations as supported, and a tool adapter. Buildable declarations and an external package smoke are required. Avoid file: absolute runtime dependencies and symlink-only success.

## Lane board — multi-seam classification

This is multi-seam: host enforcement, strategy algorithm/runtime and cross-package integration have independently testable contracts. No child owns all three.

| Lane | Repo / isolated cwd | Exclusive ownership | Next gate / handoff | Why separate |
| --- | --- | --- | --- | --- |
| host-control | ../migration-worktrees/pakka-host | Pakka agent host/types/pi-adapter, new scoped services and host tests/docs | Real-Pi RED/GREEN tests + committed API contract | Generic policy/SDK seam, no Dynamite algorithm |
| dynamite-core | ../migration-worktrees/dynamite-core | Strategy runtime/projection/snapshot/store/compressor/config ports, package/build and unit tests | Regression RED/GREEN + committed injectable engine | No Pakka kernel implementation or arbitrary global grants |
| integration | ../migration-worktrees/dynamite-integration and ../migration-worktrees/pakka-integration | Cherry-pick completed component handoffs; default plugin adapter, cross-package tests, packaging/docs and narrow glue fixes | External tarball/local HTTP acceptance + commits in both trees | Starts only after component handoffs; missing major contracts escalate rather than get invented here |
| independent-review | Same integrated candidates, read-only | Inspect actual diffs, protocols and executable evidence; no implementation | Evidence-backed P0/P1/P2 findings and verdict | Fresh context; parent retains final disposition |

The parent prepares baseline commits/worktrees, owns final synthesis, acceptance and push. Writers may commit ONLY their assigned local branch and must finish with an empty index. They may not push, publish, alter sibling worktrees, change credentials, spawn agents or silently reduce scope. Reports use runtime-bound output artifacts, not repo-root scratch reports.

## Required cross-package acceptance

- Manual reduce/flush changes next localhost provider payload; prior raw entries remain untouched.
- Non-owner/artifacts-only writer cannot affect requests; copied/stale capabilities rejected.
- Leading and mid-conversation system/tool checkpoints survive; context_edit and excluded bash align; dangling or forged native tool calls rejected.
- Output caps 64 and 128 are present as actual 64/128 (or demonstrably stricter supported model caps), not 4096.
- Source edit while summarizing and after candidate completion prevents stale publication; normal tail growth succeeds.
- Shutdown/reload/owner change stops future attempts and keeps late result out of active projection; branch ABA cannot revive authorization.
- Model fallback retains exact target/previous-context and order; auxiliary attempts/usage are observable and bounded.
- Physical storage fault does not replay model calls, claim success or send unknown active projection.
- Tool invocation scope cannot be refreshed across lifecycle change; main C2/native steering/follow-up regressions stay green.
- Reopen a Pakka-created session and preserve entry/record identity under new leases if recovery is exposed. Otherwise explicitly block recovery, not silently start a new session when resume was requested.
- npm build/typecheck/tests, package external install, runtime version inventory, independent reviewer, and parent verification.

Known counterexamples and source analysis remain at D:/Projects/kappa/pakka/artifacts/pi-dynamite-analysis/ (MIGRATION.md, http-probe.mjs, runtime-probes.mjs, clean replay evidence). Do not copy credentials or full unrelated reference repositories into the package.
