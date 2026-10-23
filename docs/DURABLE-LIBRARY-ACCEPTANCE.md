# Durable library compatibility acceptance

## Scope and fixed identities

This record accepts the **library compatibility slice**, not the still-pending optional server/worker product composition. Both packages remain private; no publish or push is part of this acceptance. Pakka's historical Dynamite deferral and original failures remain intact until the actual product gate is completed.

- External source baseline: `5ff775a` (`feat/durable-mas-compatibility`).
- Candidate: `@pakka/dynamite@0.2.0`, exact peer `@pakka/agent@0.5.0`.
- Core implementation acceptance: Pakka `55ccbae`, documentation correction `4f4b1ad`.
- Host archive SHA-256: `c5a7e7e1d2c9206baa67c0e0b3cbb479b991582b8e9a64803352d9efd8df3036`.
- Production cohort: Pi AI / Chord / Telemetry `1.0.3`, host-bundled Durable `1.0.3-pakka.1`. No coding-agent oracle in the installed production graph.
- Fixed cross-repository pairing: [`integrations/pakka/0.2.1-pairing.json`](../integrations/pakka/0.2.1-pairing.json).

The production delta is the ordered native `raw.model[]` mapping and version only. Native kinds, provenance, storage, ownership and mature compression/reduction algorithms are not rewritten. Legacy acquisition remains test-only.

## Executable evidence

The final gates are run through this repository's actual `scripts/test.mjs`, declared typecheck/build and isolated package smoke. The smoke consumes the audited M6 host archive, the built strategy tarball and compiled public exports in a fresh consumer with its own storage and deterministic HTTP providers. It does not execute the host's internal full suite; that unchanged-core gate is separately recorded in Pakka's `docs/MIGRATION-M6-ACCEPTANCE.md`.

The reviewed matrix was **344/344 source tests**, **46/46 installed compatibility tests**, **288 local provider requests**, **0 fixture errors**. After the complete review, affected assertion regressions passed **36/36**. Final archive hashes, exact rerun counts, original HTTP/storage and dependency inventory are preserved in `artifacts/durable-migration/review/` and `artifacts/package-smoke/`; these local artifact paths are evidence, not bundled runtime dependencies.

Checked behavior includes native numbering and head boundaries, ordered multi-message contributions, reduce/flush only on the next wire, exact cap 64/128, source-bound summary/adoption, edit/ABA/lifecycle rejection, native tool IDs/results, unchanged repeated non-text parts at the real projection port, same-strategy multi-Conversation isolation and Session-wide quota after reopen with a brand-new Conversation/plan. Corrupt records and unknown journals do not authorize retry.

The current host declares a **text-only model**. The real projection plan preserves both identical images, then pi-ai collapses them into a non-vision placeholder on HTTP. Neither that placeholder nor retained raw history is claimed as base64/vision transport acceptance.

## Independent review and retained dissent

One complete selected adversarial review converged, run `d72df225-bb83-4cd3-a827-42e934ce537c`, with a 90-minute parent deadline. Both structured opinions and closing: **OK with notes**; no P0/P1 or unparsed verdict. Eight full child reports, workflow receipt/trace, original frozen source identity and tracked diff are preserved under `artifacts/durable-migration/review/pass1-complete/`. A preceding 30-minute timeout is kept under `partial-pass1/` and is not counted as a complete passing review.

| Report-only item | Final disposition |
| --- | --- |
| Vacuous source/system disjunctions | Split into independent strict source and system assertions. |
| Repeated image test strength | Assert exact duplicated parts in the real unchanged projector result, provider placeholder, source omission and original native entry; no fabricated vision capability. |
| Visible head numbering | Literal #3 assertions and explanation of retained pre-head #1/#2. |
| Host smoke documentation | Distinguish external consumer smoke from the separate full core gate. |
| Redundant deep clone | Accepted without an unmeasured production micro-optimization. |

B explicitly dissents from counting the baseline image assertion gap as **caused by this candidate**; A includes it in the target inventory. That classification dissent is preserved, not collapsed into structured `disputed: none`. Both agree on its narrowed meaning and nonblocking status. The reviewers inspected source and existing execution evidence; they did not independently re-execute the full matrices. Post-review changes are tests/documentation only, with production code unchanged, and no additional review is launched just to chase residual notes.

## Remaining product gate

Library compatibility does not install Dynamite in product profiles, expose remote strategy controls, turn on automatic compression by default or permit the model to choose credentials/endpoints. The next gate must use the actual compiled product startup and tarballs to verify host-approved per-Conversation installation, lease revocation, two same-named strategies, reopen and real next HTTP. Only after that separate feature acceptance may Pakka change Dynamite from `deferred` to supported optional pairing. See [the compatibility contract](DURABLE-COMPATIBILITY.md).
