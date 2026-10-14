# Durable / MAS compatibility candidate

## Fixed target and current state

The original pairing `dynamite@0.1.0` at `5ff775a` with the old host was not compatible with the current Durable frame. Pakka retained its six-case real-install gate: one permission case passed; numbering, reduce, cap-64/cap-128 compression and reopen failed. That historical evidence is not replaced or renamed as a pass.

The new candidate is `@pakka/dynamite@0.2.0` with exactly `@pakka/agent@0.5.0`, after Pakka M6's core acceptance (`55ccbae`, with subsequent documentation-only delivery record). Development and isolated consumers use the same audited host tarball:

```text
SHA-256 c5a7e7e1d2c9206baa67c0e0b3cbb479b991582b8e9a64803352d9efd8df3036
Durable 1.0.3-pakka.1 (bundled by the host)
Pi AI / Chord / Telemetry 1.0.3
```

This file is the compatibility contract, not final product release clearance. The complete selected compatibility review converged to OK with notes, with both opinions and the remaining classification dissent retained; see [the library acceptance record](DURABLE-LIBRARY-ACCEPTANCE.md). Source and installed gates and actual product composition must be recorded before changing Pakka's deferred status. Automatic compression remains false by default. No package is published or made public by this migration.

## Mapping and ownership

`toRuntimeFrame` extracts each entry's ordered `raw.model[]` as raw model contributions, keeps native kinds and metadata, and maps the effective projection with the host's source ID/fingerprint. It does not disguise native `pi.*` entries as old coding-agent entries. No-message entries consume no ordinal; all messages in one entry share its ordinal. System and head checkpoints remain protected. A valid native head limits active context without deleting earlier history or renumbering raw-message entries before it. In the native head regression, the invisible pre-head entries consume ordinals #1/#2, so both messages of the first visible multi-message entry are #3.

Session storage/provenance ID, Conversation ID and provider-session identity are distinct. A service receives exactly one principal-bound `StrategyBinding`; create separate services for managed members. Core v2 namespaces isolate their artifacts/projections/source jobs. Strategy `maxCalls` remains shared across the Session, not multiplied by number of Conversations. Normal close/reopen preserves entries, namespaces and consumed quota while acquiring fresh leases. Old basis/job/invocation objects cannot be refreshed.

The strategy does not manage MAS membership, worker IPC, credentials or storage writers. Unknown storage is not permission to retry inference or restore a projector; a physical managed journal fault is governed by the core Session fault domain. Native steer/follow-up and A2A admissions are not converted to serial prompts.

## Real regression matrix

The authoritative functional goals remain Pakka's `docs/DEFERRED-DYNAMITE-COMPATIBILITY.md` DC-01–DC-12. This checkout exercises the compatibility slice below through the installed host and deterministic loopback providers; pure/legacy oracle tests remain algorithm characterization, not Durable delivery evidence.

| Goal | Current acceptance subjects |
| --- | --- |
| DC-01 frame mapping | `durable.test.mjs`: untouched native kinds/model arrays, a real head checkpoint, a multi-message entry and original raw provenance |
| DC-02 numbering | Native and managed tests: same-entry ordinal, independent per-Conversation ordinals, system/head exclusion |
| DC-03 reduce/flush | Native next payload changes, raw source entries and original storage retained |
| DC-04 mixed context | `pakka-boundaries.test.mjs`: genuine native model/data split for included/excluded execution metadata, mid-system checkpoint, native effective edit and no sentinel execution |
| DC-05 native protocol | Real tool requests preserve IDs/names/arguments/results/declarations. The actual public projection plan retains both identical image payloads; raw native entries are unchanged. The core's text-only model then downgrades consecutive images to one pi-ai placeholder on HTTP. This is not base64/vision transport acceptance. |
| DC-06 compression/cap | Installed main/summary HTTP, exact 64/128 limits, source-bound adoption and later projected summary |
| DC-07 source validity | Real in-flight target edit/ABA, later candidate edits and lifecycle changes reject late use; ordinary tail growth succeeds |
| DC-08 recovery | Closed native reopen and managed reopen preserve record/reference identity with fresh capability objects |
| DC-09 scope isolation | Managed members use identical principal/strategy names with separate records/projections; foreign basis rejects; A's revocation leaves B's actual request unchanged |
| DC-10 budgets/permissions | Artifact-only projection denies; one shared strategy+Session call budget cannot be reset by another member or a fresh plan after reopen |
| DC-11 unknown/failure | Physical artifact faults, malformed records and known conflicts prevent replay; invocation expiry and late results remain fail-closed |
| DC-12 delivery | `smoke:package`: audited host + real strategy tarballs, compiled public declarations, full integration matrix, no workspace links/root overrides/oracle production dependency. Product bootstrap pairing is a separate remaining gate. |

## Changed historical test assumptions

1. Durable normally appends its first positional system checkpoint after the first user. That preceding partial step stays raw; tests assert the actual checked post-system range is summarized instead of asking the engine to compress across a protected boundary. They retain next-wire summary, no-source-resurrection and raw-history assertions.
2. Old source-edit cases selected that pre-system user, which is not a compression target in this native history. They now select the first eligible assistant contribution; the controlled callback edits the actual target or context, not an unrelated entry.
3. `SessionManager` cannot read/write Durable JSONL. Mixed-history tests close the governed host, confirm its writer claim is gone, seed genuine entries using that host's public Durable dependency, close that fixture writer, and reopen the governed production host. Native mutable objects stay in a test-only helper and are never shipped.
4. Native `model` is the pi-ai `Message` union, not coding-agent `AgentMessage`. Directly seeding legacy `bashExecution` there caused a real `message.content is not iterable` provider failure. Execution metadata now stays in entry `data`; its rendered user contribution goes into `model`, while an excluded execution contributes no model messages. The test still verifies numbering, omission, metadata equality and zero sentinel file creation. No production coercion was added.
5. A raw workspace pack bypassing Pakka's guard contains a build-only `file:` Durable dependency, not the audited release. `bootstrap:host` uses `pack:agent`; the consumer reuses the SHA-pinned audited tarball and asserts the bundled public version. Never repair an install by adding a second Durable implementation or root override.

## Remaining scope

No arbitrary legacy directory import, Pi-native default extension, user-auth discovery, paid model test, TUI/GUI, semantic summary-quality guarantee or OS isolation is introduced. The exact core controls still define provider and worker support. This candidate does not automatically install itself in server/worker profiles; actual optional product installation and its configuration/revocation/reopen gates follow package compatibility acceptance. Do not declare DC-12 or the whole compatibility migration complete from source tests alone.
