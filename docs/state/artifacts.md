# Tool Calling artifact production

## Generation

Explicit compressionFormat: tool declares submit_compaction as its output tool. A service without compressionSession uses governed single-call attempts; a service with compressionSession: { maxCalls } uses a source-bound native conversational job with a finite request ceiling. The engine defaults to text; a fresh `createDynamitePlugin()` configuration selects tool format unless bootstrap overrides it. Automatic background generation requires `autoCompress`; explicit delegated work uses its own bounded, authorized job.

The compressor receives the fixed target and recent raw context with host-assigned source entry IDs. A successful submission has summary (P1), graphs (P2 with P3 annotations), clues (P4), and unresolved items. Exactly one complete declared call supplies the candidate. The host binds plan, target range, fingerprints, content versions, call/attempt identity and persistence authority.

## Host-governed repair session

In native repair mode the bootstrap owns a long-lived pi-durable Compresser Session serving external business Sessions/Conversations. Each independent compression job uses its own Compressor Conversation, fixed source/context, native repair trajectory, candidate and receipts; one external Conversation may start many jobs. Independent windows generate concurrently. Each internal Conversation independently accumulates Tool_Calling_Tolerance and Unresolved_Error_Tolerance incidents and seals only itself at either configured threshold. Other Conversations retain their in-flight work, adoption authority and own allowance. Re-admission of the same job preserves its binding and counters.

Bootstrap creates and shares the adapter-owned frozen container facade via inference.compresserSession; a service selects native repair with compressionSession: { maxCalls }, tool format and one allowlisted model. Every request uses its original source auxiliary policy/reservation/completion; the final exact receipt authorizes atomic adoption. Native mutable handles stay in Pakka. Source-local failures remain with their authorized work; genuinely shared storage faults retain their storage-wide fail-closed boundary. Reopen retains each child's state and quarantines unconfirmed work without replay. [Host state](https://github.com/mapleluvr/pakka/blob/88f12e10ffa3589a086c7471c84e866776c79ce5/docs/state/compressor-session.md) and [formation/tasks](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/docs/changes/compressor-repair-session.md) own lifecycle and current implementation gaps.

## Native projection

Request projection preserves native call IDs, names, arguments and the visible call/result associations across source entries. A compaction block covers every visible entry in each association together or stays pending as `incomplete-tool-pair`; an already absent counterpart stays absent. Source and protected-tail checks precede application, and raw compressor input remains available independently of reduction. This shared engine/host boundary is exercised by [projection](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/tests/projection.test.mjs), [window](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/tests/window.test.mjs) and [runtime](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/tests/runtime.test.mjs) tests included by the default [test runner](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/scripts/test.mjs).

Agent 直接提交或外部 Compiler 的替代以稳定 change ID、摘要和固定来源保存，不附加虚构的 inference receipt 或 P2–P4。部分跨块替代退役相交旧表示，残余来源恢复原文；迟到候选与已应用主动范围冲突时不能采纳。产物仍留存供独立读取。

直接 ctx_compress 调用在成功采纳且完整交互离开保护区后，可整组替代为已完成交互的文字记录，以去掉 replacementText 的重复驻留。并列调用的参数和结果继续可读；原 native call/result 保留于历史，未完成或含非文字多模态载荷的交互保持原样。

## Representation

Each graph contains id, title, nodes, edges and annotations. Nodes contain id, label and sourceEntryIds. Edges contain from, to, label and sourceEntryIds and name existing graph-local nodes. Annotations contain nodeIds, text and sourceEntryIds; an empty nodeIds list addresses the graph as a whole. IDs are unique within their scope. Graphs may be disconnected and the graphs array may be empty.

Clues and unresolved items contain text and sourceEntryIds. At least one clue identifies the target's experience. Source lists are nonempty, unique and resolve only to the target or supplied recent context. All object fields are explicit; text must contain non-whitespace characters. P1 has 80–65536 characters. Limits per submission: 8 graphs; per graph 128 nodes, 256 edges and 128 annotations; 32 clues and 64 unresolved items. Graph IDs and node IDs have 1–64 characters, graph titles 200, labels 500, annotations 4000, clues 500, unresolved text 2000; each source list holds at most 256 IDs. The serialized candidate and the persisted bundle (including its 1–256 character toolCallId and schema version) are each bounded to 256 KiB of UTF-8 JSON before adoption.

Each job supplies local P2 graphs with P3 annotations. Cross-job P2/P3 merging is handled by a separate asynchronous mechanism; generation neither shares a global graph nor waits for another compressor's output or merge. The producer's local bundle is the input boundary, not an implementation of that merge algorithm.

The generation instructions distinguish observation, plan, inference and uncertainty. Sequence alone does not establish causation; source existence and schema validity establish mechanical provenance only. Independent semantic P1 verification follows its own contract when supplied.

## Persistence and use

P1 and the version-1 artifacts bundle are one source-bound block with its run, exact inference receipt and work checkpoint in one awaited host transaction. The bundle records tool call identity and remains separate from P1's text. Invalid, stale, revoked or uncertain results follow the existing rejection/quarantine/storage rules and retain observable usage.

A live service's artifacts query returns frozen detached records scoped to its current authorized branch, including original source/context identities, versions, fingerprints and a current-or-stale source status. Reading creates no inference call. Applied reduce state controls P1 request residency; sidecar records remain queryable with their provenance. In `automatic` mode an ordinary trigger or flush can apply ready background P1s. In `only-force-push` mode (default) they wait; an enabled Force-Compact line may apply a ready candidate in either mode. P2/P3/P4 enter only explicit query results.

Record acquisition strictly decodes any present artifacts bundle. Reopen uses fresh host authority and retains the bundle's exact contents and provenance. A complete sealed candidate supports local adoption from its original Compresser envelope. Full history remains in the host's canonical SQLite storage. Fixed work and recovery are declared in [persistence state](persistence.md).
