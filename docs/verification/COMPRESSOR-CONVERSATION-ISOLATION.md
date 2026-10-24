# Conversation-isolated native compression trial

2026-10-24. Explicit private library pair: `@pakka/dynamite@0.5.0` with exact peer `@pakka/agent@0.7.0`, unchanged Durable `1.4.0-pakka.1`. This corrects the agent's earlier aggregate-policy interpretation, not the operator's concurrent job design.

## Fixed pair and measured result

| Archive | SHA-256 |
| --- | --- |
| agent 0.7.0 | `c5c7fffddf9b644426ef86bba6ae03c67f813d68f10eb4f6901a052700047981` |
| dynamite 0.5.0 | `185fe5b5563e1f89834db80fcf19b29d80dfb55a32ecb9b6d41bd67b68591cdd` |

Source: **381/381**. Native production scenarios: **12/12**. Exact installed matrix: **68/68**, **436 local HTTP requests**, **0 unexpected fixture errors**, strict public declarations and dependency inventory passed. Host: **605 passed, 0 failed, 2 existing POSIX-only skips**; its native focused suite passed **31/31**. Source typecheck/build and relevant OpenSpec strict checks passed. Windows / Node 24.18.0, isolated profiles and synthetic local credentials only; no paid models.

The first successful strategy archive `b695629fcd0e68a7f7b0158f125be2b92ef05f979a58b40eee4f2aec0ef89954` preceded a packaged-document link correction. The final archive above was rebuilt and the complete installed matrix rerun. Both identities/logs are preserved; the final report is not inferred from the earlier archive.

[Summary](evidence/compressor-conversation-isolation/summary.json), [installed summary](evidence/compressor-conversation-isolation/installed-summary.json), [working-copy source hashes](evidence/compressor-conversation-isolation/source-manifest.json), [raw installed cases](evidence/compressor-conversation-isolation/installed-cases/) and [file hashes](evidence/compressor-conversation-isolation/sha256.json) bind the evidence. The packed packages' own dist files exactly match the measured compiled outputs. Consumer tests import compiled public package exports, not the sibling checkout. Host-side REDs, real source/shared storage faults and process-interruption evidence are in [the host record](../../../pakka/docs/verification/COMPRESSOR-CONVERSATION-ISOLATION.md). Per-case storage trees are losslessly archived as `storage.tar.gz` to avoid Windows Git path limits; all 908 original files across 25 host/installed cases were extracted and checked against `storage-sha256.json`. Requests, observations, frames and logs remain directly readable. Extract into a short isolated path, never treat a recorded writer claim as active authority.

## What changed

- One long-lived Compresser Session contains independent source-job Conversations. Each child has its own incident identities, tool/unresolved counters, last error and seal. A sibling's seal leaves in-flight work, existing exact adoption receipts and new independent tasks usable. Original-source authority and all auxiliary budgets remain enforced.
- Independent native windows enter real HTTP before the first response is released. Tests cover both a sealed first window and all windows succeeding. Atomic completion obtains a fresh frame/version and unique block ID, serializing only adoption, not generation. Each run/block retains its own source and exact receipt; flush preserves all accepted local graph bundles.
- Later job-admission failure still drains started native work before completing the batch. The RED with the drain removed demonstrated premature completion while HTTP was pending.
- Native repair preserves earlier drafts/results and uses the native failed-run boundary. Full-call/source/envelope validation and unknown-usage/reservation gates remain. Failed native jobs do not enter the primitive fallback chain.
- Reopen retains per-child state and stops/quarantines unconfirmed native work. Genuine shared-storage uncertainty remains a shared fault; source-local audit uncertainty does not poison an independent external source. Storage schema v2 refuses implicit aggregate-policy migration.

The initial no-overlap, duplicate-block-ID, premature-drain and version-constant failures remain in logs. Historical [0.4.0 pairing](../../integrations/pakka/0.4.0-pairing.json) retains the old aggregate-policy archive verbatim; its [trial](COMPRESSER-SESSION-TRIAL-ISOLATION.md) is not evidence for this corrected contract. No adversarial review was selected or claimed passed.

## Artifact interpretation and boundaries

Each Compressor Conversation produces local P1/P2/P3/P4 only. The business store adopts one atomic run/block: P1 is `block.text`; `block.artifacts` holds local P2 graphs, nested P3 annotations, P4 clues, unresolved items and submission identity. Identical graph IDs in different blocks remain local, not a global merged identity. Main requests project only P1.

Cross-task P2/P3 merging belongs to a separate asynchronous mechanism; this correction implements its producer boundary, not its algorithm. Four independent stores, layer decay, active retrieval and semantic quality acceptance remain outside this trial. Primitive inference behavior is preserved. Retention/GC, legacy migration, cross-store crash atomicity, unknown-effect replay and optional server/worker activation are not accepted here. The packages remain private and opt-in.

Current expectations: [artifact state](../state/artifacts.md), [host lifecycle](../../../pakka/docs/state/compressor-session.md). Full formation and remaining work: [change record](../changes/compressor-repair-session.md), [host tasks §5](../../../pakka/openspec/changes/add-compressor-repair-session/tasks.md#5-correct-conversation-isolation-and-native-concurrency). [pairing.json](../../integrations/pakka/pairing.json) fixes the development host bytes; the [host-side pair](../../../pakka/integrations/dynamite/compresser-conversation-pairing.json) records both tested archives.
