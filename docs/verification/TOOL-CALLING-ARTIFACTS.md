# Tool Calling artifact production — fixed library verification

Date: 2026-10-23. Source and final installed-consumer checks have passed; independent dual review is blocked by reviewer routing and final acceptance remains open. Current expectations are in [state/artifacts](../state/artifacts.md), with formation in [the change record](../changes/tool-calling-artifacts.md).

## Version and artifact scope

This work adds optional `compressionFormat: "tool"` to private `@pakka/dynamite@0.3.0`, exact peer `@pakka/agent@0.5.1`. The strategy source baseline is `dcc378abb839c277f78dc240035bb5c19d6ad318`; the host baseline is `9cbd1476e61dcc21c1f121acdaa58ef8e91d8168`. The current host archive SHA-256 is `a11e6a11a31eae00623747c68603349dc7751c527523390e785eb0b2926c5eed`, independently pinned by [pairing](../../integrations/pakka/pairing.json) and the package lock. Installed strategy archive SHA-256: `1edc313d857de18dbcf216ce46e406ba3493be7978adab86c53a664cec704f44`; the [public installed summary](evidence/tool-calling/summary.json) pins both archives and the production dependency inventory.

The [historical 0.2.1 pairing](../../integrations/pakka/0.2.1-pairing.json) is preserved byte-for-byte. Its accepted product scope remains version-specific. This new library result does not activate a server profile or automatic compression. Production dependencies remain Pi AI/Chord/Telemetry `1.0.3` with host-bundled Durable `1.0.3-pakka.1`.

## Executable checks

The selected runner is the real Pi/local HTTP production path, with isolated profile/storage and synthetic deterministic providers. Tests neither read user credentials nor call paid models.

| Check | Result |
| --- | --- |
| Full `npm test` consuming the final pinned host | 369/369 |
| `npm run typecheck` | Passed |
| `npm run build` inside package smoke | Passed |
| Host strategy source regressions, including strict argument-byte checks | 100/100; output-tool subset 10/10 |
| Final `npm run smoke:package -- D:/Projects/pakka` | 56/56; declarations passed; 348 local HTTP; 0 fixture errors |

The earlier installed candidate passed 56/56 public compatibility tests, declaration compilation and 348 local provider requests with 0 fixture errors. Its bytes preceded the final strict-JSON host fix; it is retained as earlier evidence and does not substitute for the final run.

`durable-artifacts.test.mjs` drives `service.compress()` through the real host job and HTTP declaration. It verifies atomic run/block receipts; frozen source-linked graphs, annotations, clues and unresolved information; next-main-request P1-only projection; reduce and normal reopen; source edit, revocation and ordinary tail growth. Explicit read calls issue no model HTTP. Malformed/prose/foreign-source/duplicate/truncated results produce no block and preserve measured usage. `engine-ports.test.mjs` verifies that failed-plan restoration retains the recent-context source labels. `artifacts.test.mjs` checks strict field/source/local-node and byte bounds plus corrupt record decoding.

## Failure-first and recovery evidence

Raw initial [schema RED](evidence/tool-calling/artifacts-red.log) and [real-production RED](evidence/tool-calling/production-red.log) were saved before implementation. Parent probes then found [failed-plan context-label loss](evidence/tool-calling/restore-red.log) and [persisted-bundle overflow](evidence/tool-calling/bundle-limit-red.log); the [artifact GREEN result](evidence/tool-calling/artifacts-green.log) and final source run include the corresponding fixes. [Full final source](evidence/tool-calling/full-tests-final.log), [installed tests](evidence/tool-calling/integration-tests.log), [types](evidence/tool-calling/typecheck-final.log), [installed declaration compile](evidence/tool-calling/declarations.log) and [the installed summary](evidence/tool-calling/summary.json) retain the exact executed results. [Original synthetic HTTP requests](evidence/tool-calling/requests.json) and [the stored product/audit record](evidence/tool-calling/tool-production.json) retain real production-path evidence.

An initial host regression invocation omitted the retention test's required `--expose-gc`; rerunning the proper runner passed. A final dependency refresh initially hit Windows EPERM on the workspace TypeScript LSP's `tsc.exe`; stopping only that confirmed workspace `--lsp --stdio` process allowed `npm ci` to restore the installation. A later source run rejected the changed archive correctly but failed its obsolete `accepted M6` error-text match; the assertion now checks the rejection reason and continues to require unchanged archive/provenance bytes. These failed runs are not counted as passes.

This evidence establishes structural submission, source provenance, persistence, frozen retrieval and failure behavior. It does not establish semantic accuracy of the local graph or summary. The optional independent P1 verifier retains its existing port; graph merge/navigation and additional evidence reads remain separate research subjects.

A subsequent [compressor retry inspection](COMPRESSOR-RETRY-BEHAVIOR.md) measured that malformed/prose/foreign-source output retries with identical initial messages and no previous assistant/tool-error feedback. It documents the proposed continuing repair trajectory without adopting or implementing it.

## Independent review

The first selected workflow failed before B could launch because its default model was absent from the registry. Retry `8c5551f6-5ed6-4ddf-ae36-d31737b40cce` used the unchanged selected workflow and registered B `Mapleluv-Main/deepseek-v4-flash:high`; A completed, but B failed before its opinion with HTTP 400 `MissingSessionID` / missing `x-opencode-session`. Both attempts' original reports and receipts, plus the parent's A-1 disposition, are preserved in [Pakka's partial-review record](../../../pakka/docs/verification/evidence/auxiliary-tool-output/review-partial/r2/parent-disposition.md). No final independent second opinion, dispute exchange or passing dual-review verdict is claimed.

[Closing identity checks](evidence/tool-calling/closing-identities.json) and [their output](evidence/tool-calling/closing-identities.log) re-hash the installed archive pair, verify selected product source/tests/manifests are unchanged since r2, and confirm historical pairing bytes. The real installed no-context record stores `contextContentVersions: []` and returns current; A-1 did not demonstrate a normal producer omitting that proof. Incomplete provenance remains conservatively stale.

The selected script has no B-only resume entry; native revival keeps the failed B model, and a full retry would repeat the completed A stage. The current no-repeat instruction blocks another full invocation pending an explicit restart. Final closing and the host OpenSpec archive remain open.
