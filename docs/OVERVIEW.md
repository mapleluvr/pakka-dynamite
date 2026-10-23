# Pakka Dynamite

Pakka Dynamite is a private, host-governed strategy for context reduction, compression and source-linked P1/P2/P3/P4 artifacts.

The first native Compresser trial uses `@pakka/dynamite@0.4.0` with exact peer `@pakka/agent@0.6.0` and bundled Durable `1.4.0-pakka.1`. One long-lived Compresser Session serves external business Sessions/Conversations through independent source-job Conversations; one external Conversation may start several. Session-wide cumulative tolerances seal all children at the configured boundary. Explicit `compressionSession: { maxCalls }` selects native repair; text/single-call operation and automatic compression defaults remain available.

Read [current artifact/service state](state/artifacts.md), [realized host lifecycle](../../pakka/docs/state/compressor-session.md), [formation](changes/compressor-repair-session.md), [source-isolated trial verification](verification/COMPRESSER-SESSION-TRIAL-ISOLATION.md), [public ports](ENGINE-PORTS.md) and [fixed pairing](../integrations/pakka/pairing.json). Native handles stay in Pakka's adapter; Dynamite validates output and adopts the external source-bound artifact.

The first trial covers real localhost source and installed-library paths. Its P1 is block.text; P2/P3/P4 remain one versioned block.artifacts bundle (P3 is nested in graphs). Four independent stores, per-layer decay and active retrieval are not implemented by this trial. Remaining work concerns operational retention/inspection, deliberately authorized recovery/replacement and separate optional product assembly; it is not default server activation or an acceptance of every storage/provider combination. [Host tasks](../../pakka/openspec/changes/add-compressor-repair-session/tasks.md) own the gaps; local execution is in docs/.temp/active-plan.md.

The [initial tool-output record](verification/TOOL-CALLING-ARTIFACTS.md), [retry observation](verification/COMPRESSOR-RETRY-BEHAVIOR.md) and [original design notes](dynamite-design-notes.md) retain their version-scoped meaning. Historical partial reviews retain their failed status; adversarial review is no longer selected under the operator instruction.
