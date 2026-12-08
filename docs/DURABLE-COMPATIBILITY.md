# Durable / MAS bounded compatibility

For current installation and capabilities, use the [development pairing](../integrations/pakka/pairing.json), [context workbench guide](CONTEXT-WORKBENCH.md) and its [installation verification](verification/context-workbench-2026-12-08.md). The version numbers below are shared by several different archive pairings.

## Original 0.5.0 Conversation-isolated native Compresser trial

The private library pair is `@pakka/dynamite@0.5.0` × exact peer `@pakka/agent@0.7.0`, Pi AI/Chord/Telemetry 1.4.0 and host-bundled Durable 1.4.0-pakka.1. [0.5.0-conversation-pairing.json](../integrations/pakka/0.5.0-conversation-pairing.json) pins the original host archive; [Conversation-isolated verification](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/docs/verification/COMPRESSOR-CONVERSATION-ISOLATION.md) owns source/installed results and remaining limits. The earlier aggregate-policy trial is retained in [0.4.0-pairing.json](../integrations/pakka/0.4.0-pairing.json); older pairs remain byte-identical in [0.3.0-pairing.json](../integrations/pakka/0.3.0-pairing.json) and [0.2.1-pairing.json](../integrations/pakka/0.2.1-pairing.json).

Bootstrap owns one adapter-local Compresser Session facade, shared across external Hosts. Source-job Conversations retain independent histories and original auxiliary reservations; each Conversation independently owns error counters, incidents, last error and seal. Tolerance exhaustion affects only that Conversation; independent native windows overlap model work and serialize only source-bound artifact commits/unique block allocation. Storage schema v2 rejects implicit migration of unattributed legacy aggregate counts. Unconfirmed child work is quarantined/stopped before new authorized work; true shared-storage uncertainty still closes its storage fault domain. Cross-task P2/P3 combination belongs to a separate asynchronous mechanism. Explicit compressionSession selection requires tool output and a finite request ceiling. The mature single-call and reduction/projection algorithms remain available. This library trial is separate from the historically accepted optional server product; it does not activate that product or imply its new-pair acceptance.

## Historical fixed 0.2.1 target

The original pairing `dynamite@0.1.0` at `5ff775a` with the old host was not compatible with the current Durable frame. Pakka retained its six-case real-install gate: one permission case passed; numbering, reduce, cap-64/cap-128 compression and reopen failed. That historical evidence is not replaced or renamed as a pass.

The reviewed library baseline is `@pakka/dynamite@0.2.0` at `45648f5`. Actual product execution then exposed an unreceipted-inference bookkeeping defect; the corrective private artifact is `@pakka/dynamite@0.2.1`, still with exactly `@pakka/agent@0.5.0` after Pakka M6's core acceptance (`55ccbae`, with subsequent documentation-only delivery record). Development and isolated consumers use the same audited host tarball:

```text
SHA-256 c5a7e7e1d2c9206baa67c0e0b3cbb479b991582b8e9a64803352d9efd8df3036
Durable 1.0.3-pakka.1 (bundled by the host)
Pi AI / Chord / Telemetry 1.0.3
```

This file is the compatibility contract, not final product release clearance. The complete selected compatibility review converged to OK with notes, with both opinions and the remaining classification dissent retained; see [the library acceptance record](DURABLE-LIBRARY-ACCEPTANCE.md). The separate actual product pass also converged to OK with notes; its missing-script identity was corrected before delivery. Pakka's `docs/DYNAMITE-PRODUCT-ACCEPTANCE.md` owns that bounded explicit product decision, including the P1/P2 severity dissent and positive budget-refusal observability limitation. Automatic compression remains false by default. No package is published or made public by this migration.

## Mapping and ownership

`toRuntimeFrame` extracts each entry's ordered `raw.model[]` as raw model contributions, keeps native kinds and metadata, and maps the effective projection with the host's source ID/fingerprint. It does not disguise native `pi.*` entries as old coding-agent entries. No-message entries consume no ordinal; all messages in one entry share its ordinal. System and head checkpoints remain protected. A valid native head limits active context without deleting earlier history or renumbering raw-message entries before it. In the native head regression, the invisible pre-head entries consume ordinals #1/#2, so both messages of the first visible multi-message entry are #3.

Session storage/provenance ID, Conversation ID and provider-session identity are distinct. A service receives exactly one principal-bound `StrategyBinding`; create separate services for managed members. Core v2 namespaces isolate their artifacts/projections/source jobs. Strategy `maxCalls` remains shared across the Session, not multiplied by number of Conversations. Normal close/reopen preserves entries, namespaces and consumed quota while acquiring fresh leases. Old basis/job/invocation objects cannot be refreshed.

The strategy does not manage MAS membership, worker IPC, credentials or storage writers. Unknown storage is not permission to retry inference or restore a projector; a physical managed journal fault is governed by the core Session fault domain. Native steer/follow-up and A2A admissions are not converted to serial prompts.

## Product-driven receipt correction

A governed inference job now advertises `requiresAttemptReceipt` to the host-neutral runtime. If inference supplies no exact attempt ID, the runtime stops that batch before artifact adoption. It does not manufacture an ID, switch to frame authority, append an active failure record without proof, classify the call as effect-free, refund quota or clear the host's unknown state. The original sources remain canonical; the host still controls whether future requests are allowed. A returned failed attempt with an exact ID continues through the existing audit/adoption checks.

The decisive regression is `tests/durable-inference-boundary.test.mjs`: consume the real host policy, create a fresh plan, observe no further auxiliary HTTP, no artifact mutation and a still-usable main Conversation. The old implementation failed with `Artifact adoption requires exact attempt IDs`; the corrective implementation passes without changing the host archive or mature window/reduce/projection algorithms. The corrective source gate is 345/345 and the real installed matrix is 47/47 with 299 loopback requests and zero fixture errors. Product bootstrap verification remains a separate gate, not implied by these counts.

## Real regression matrix

The authoritative functional goals remain Pakka's `docs/DEFERRED-DYNAMITE-COMPATIBILITY.md` DC-01–DC-12. This checkout exercises the compatibility slice below through the installed host and deterministic loopback providers; pure/legacy oracle tests remain algorithm characterization, not Durable delivery evidence.

| Goal | Current acceptance subjects |
| --- | --- |
| DC-01 frame mapping | `durable.test.mjs`: untouched native kinds/model arrays, a real head checkpoint, a multi-message entry and original raw provenance |
| DC-02 numbering | Native and managed tests: same-entry ordinal, independent per-Conversation ordinals, system/head exclusion |
| DC-03 context boundaries | Native head/positional system checkpoints and effective edits constrain the active range; `pakka-boundaries.test.mjs` seeds genuine native model/data splits for included/excluded execution metadata and verifies no sentinel execution. Product fork/dynamic-child strategy provisioning is not enabled. |
| DC-04 reduce/flush | Native next payload changes, raw source entries and original storage retained |
| DC-05 compression/cap | Installed main/summary HTTP, exact 64/128 limits, source-bound adoption and later projected summary |
| DC-06 native protocol | Real tool requests preserve IDs/names/arguments/results/declarations. The actual public projection plan retains both identical image payloads; raw native entries are unchanged. The core's text-only model then downgrades consecutive images to one pi-ai placeholder on HTTP. This is not base64/vision transport acceptance. |
| DC-07 source validity | Real in-flight target edit/ABA, later candidate edits and lifecycle changes reject late use; ordinary tail growth succeeds |
| DC-08 recovery | Closed native reopen and managed reopen preserve record/reference identity with fresh capability objects |
| DC-09 scope isolation | Managed members use identical principal/strategy names with separate records/projections; foreign basis rejects; A's revocation leaves B's actual request unchanged |
| DC-10 unknown/failure | Physical artifact faults, malformed records and known conflicts prevent replay; invocation expiry and late results remain fail-closed; missing inference receipts cannot be laundered into adoption or apparent storage failure |
| DC-11 budgets/permissions | Artifact-only projection denies; one shared strategy+Session call budget cannot be reset by another member or a fresh plan after reopen |
| DC-12 delivery | `smoke:package`: audited host + real strategy tarballs, compiled public declarations, full integration matrix, no workspace links/root overrides/oracle production dependency. Actual optional product bootstrap is separately accepted only within Pakka's fixed pairing/support record; library counts alone do not accept it. |

## Changed historical test assumptions

1. Durable normally appends its first positional system checkpoint after the first user. That preceding partial step stays raw; tests assert the actual checked post-system range is summarized instead of asking the engine to compress across a protected boundary. They retain next-wire summary, no-source-resurrection and raw-history assertions.
2. Old source-edit cases selected that pre-system user, which is not a compression target in this native history. They now select the first eligible assistant contribution; the controlled callback edits the actual target or context, not an unrelated entry.
3. `SessionManager` cannot read/write Durable JSONL. Mixed-history tests close the governed host, confirm its writer claim is gone, seed genuine entries using that host's public Durable dependency, close that fixture writer, and reopen the governed production host. Native mutable objects stay in a test-only helper and are never shipped.
4. Native `model` is the pi-ai `Message` union, not coding-agent `AgentMessage`. Directly seeding legacy `bashExecution` there caused a real `message.content is not iterable` provider failure. Execution metadata now stays in entry `data`; its rendered user contribution goes into `model`, while an excluded execution contributes no model messages. The test still verifies numbering, omission, metadata equality and zero sentinel file creation. No production coercion was added.
5. A raw workspace pack bypassing Pakka's guard contains a build-only `file:` Durable dependency, not the audited release. `bootstrap:host` uses `pack:agent`; the consumer reuses the SHA-pinned audited tarball and asserts the bundled public version. Never repair an install by adding a second Durable implementation or root override.

## Scope of the historical compatibility trial

The trial covered headless compatibility with the fixed host. Arbitrary legacy directory import, default Pi extension registration, user-auth discovery, paid model testing, TUI/GUI, semantic quality guarantees and OS isolation were outside its scope. The exact core controls still define provider and worker support. This artifact does not automatically install itself in server/worker profiles. The separate approved product selects initial persistent members only; it excludes worker/dynamic-child provisioning and default activation. Do not declare DC-12 or the whole compatibility migration complete from source tests alone.

## SQLite work and checkpoint development pair

The current [development pairing](../integrations/pakka/pairing.json) identifies the audited SQLite host archive explicitly; original trial hashes above remain historical identities. [Persistence state](state/persistence.md), [port mapping](ENGINE-PORTS.md) and [formation/tasks](changes/sqlite-persistence.md) define the adopted work contract.

Session and Compresser use SQLite/WAL/FULL. Promise-based append confirms run/block, P1–P4, exact adoption and checkpoint atomically. Fixed configuration, source versions, model position and finite allowance survive restart. Complete sealed results resume local work; unknown requests keep their original reservation. Source-local authority, Conversation-local counters and seals, window HTTP overlap and batch close responsibility are retained.

The new library tests cover actual SQLite commit delay, fixed-plan preparation, sealed-result adoption, exact fallback continuation and native P1–P4 envelope recovery. The complete independent installation matrix is version/hash scoped in the pairing and host tasks; source tests are not substituted for it.
