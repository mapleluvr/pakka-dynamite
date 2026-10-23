# Tool Calling artifact production

## Generation

An explicitly configured compressionFormat: tool performs one governed source-job inference per attempt and declares submit_compaction as its output tool. The default format is text. Automatic compression requires the existing autoCompress opt-in.

The compressor receives the fixed target and recent raw context with host-assigned source entry IDs. A successful submission has summary (P1), graphs (P2 with P3 annotations), clues (P4), and unresolved items. Exactly one complete declared call supplies the candidate. The host binds plan, target range, fingerprints, content versions, call/attempt identity and persistence authority.

## Host-governed repair session

Pakka-dynamite maintains one long-lived pi-durable Compresser Session whose internal Conversations serve business Sessions and Conversations outside that container. One external Conversation can trigger multiple Compresser Conversations; each retains its own fixed source job/context, prior assistant/tool trajectory, candidate and receipts. There is no preset Conversation-count limit. Independent cumulative Tool_Calling_Tolerance and Unresolved_Error_Tolerance counters belong to the Compresser Session and seal that container as soon as either configured value is reached. Tool errors require a complete replacement in the originating Conversation; the retained terminal result reports both counts, the last error and its originating job. Job completion belongs to the child Conversation, while the Session is the service container. The lifecycle conditions are owned by [host session state](../../../pakka/docs/state/compressor-session.md); formation and unfinished host integration are linked from [the repair record](../changes/compressor-repair-session.md). The operator-selected 1.4.0 assessment recommends native hooks/inbox/scheduling; the [version-scoped evidence](../../../pakka/docs/verification/COMPRESSOR-SESSION-1.4-FEASIBILITY.md) is not a production implementation or dependency promotion.

## Representation

Each graph contains id, title, nodes, edges and annotations. Nodes contain id, label and sourceEntryIds. Edges contain from, to, label and sourceEntryIds and name existing graph-local nodes. Annotations contain nodeIds, text and sourceEntryIds; an empty nodeIds list addresses the graph as a whole. IDs are unique within their scope. Graphs may be disconnected and the graphs array may be empty.

Clues and unresolved items contain text and sourceEntryIds. At least one clue identifies the target's experience. Source lists are nonempty, unique and resolve only to the target or supplied recent context. All object fields are explicit; text must contain non-whitespace characters. P1 has 80–65536 characters. Limits per submission: 8 graphs; per graph 128 nodes, 256 edges and 128 annotations; 32 clues and 64 unresolved items. Graph IDs and node IDs have 1–64 characters, graph titles 200, labels 500, annotations 4000, clues 500, unresolved text 2000; each source list holds at most 256 IDs. The serialized candidate and the persisted bundle (including its 1–256 character toolCallId and schema version) are each bounded to 256 KiB of UTF-8 JSON before adoption.

The generation instructions distinguish observation, plan, inference and uncertainty. Sequence alone does not establish causation; source existence and schema validity establish mechanical provenance only. Independent semantic P1 verification follows its own contract when supplied.

## Persistence and use

P1 and the version-1 artifacts bundle are one source-bound block with its run and exact inference receipt in one host artifact append. The bundle records tool call identity and remains separate from P1's text. Invalid, stale, revoked or uncertain results follow the existing rejection/quarantine/storage rules and retain observable usage.

A live service's artifacts query returns frozen detached records scoped to its current authorized branch, including original source/context identities, versions, fingerprints and a current-or-stale source status. Reading creates no inference call. Applied reduce state controls P1 request residency; sidecar records remain queryable with their provenance. Main requests receive P1 through the ordinary trigger/flush projection. P2/P3/P4 enter only explicit query results.

Record acquisition strictly decodes any present artifacts bundle. Reopen uses fresh host authority and retains the bundle's exact contents and provenance. Full history remains in the host's canonical storage.
