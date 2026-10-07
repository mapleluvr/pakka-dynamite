# Pi-native Tool Call/Tool Result Integrity Proposal

**Status:** proposed
**Scope:** pi-dynamite request projection and compaction-block readiness
**Primary boundary:** Pi `SessionEntry` and `AgentMessage` semantics

## Problem

Pi persists an assistant response and each tool result as separate message entries.
A native assistant message stores tool calls in `message.content` as
`{ type: "toolCall", id, name, arguments }` parts. A native tool-result message
stores the association as `role: "toolResult"` and `toolCallId`.

Dynamite normally selects compression windows on assistant-step boundaries, so a
normal window includes an assistant tool call together with the tool-result
entries it opened. That is a preventative rule, not a complete invariant. A
committed block can also come from an older sidecar, a changed canonical
projection, or a plan that no longer has the same visible entries. If such a
block replaces only the assistant entry while leaving its tool result visible,
the outgoing Pi context contains a result whose originating call was removed.

The validation must therefore be defined at the Pi-native message layer. It must
not depend on OpenAI Responses, Chat Completions, Anthropic, Google, or any other
provider wire representation.

## Goals

1. Never apply a Dynamite compaction block that would remove one side of a
   currently visible native tool-call/tool-result association.
2. Keep the existing step-aligned window selection as the first prevention
   layer.
3. Add a final projection-layer readiness check for committed and legacy blocks.
4. Fail open when the invariant cannot be proven: keep the host-derived native
   messages unchanged and leave the block pending.
5. Preserve Pi's raw session entries and avoid generating synthetic tool results,
   deleting tool results, or changing tool-call identifiers.
6. Keep the rule host/provider-neutral and testable with plain structural
   `AgentMessage` values.

## Non-goals

- Do not change Pi's session file or append a host compaction entry.
- Do not define provider-specific serialization or validate a provider request.
- Do not repair an already malformed host projection by inventing a call/result
  pair.
- Do not make ordinary reduce depend on a provider wire format.
- Do not change the compressor input: the compressor still receives raw canonical
  trajectory messages, independently of the reduced outgoing projection.

## Native integrity rule

For each `toolCall` part with id `callId` in a visible assistant message, find
visible `toolResult` messages whose `toolCallId` is `callId`.

Pi projects one source entry to one aligned message, so the check is defined over
source entry ids: a call and its result always live in different entries. Two
results produced by two parallel calls can share one assistant entry, and that is
the case the rule has to catch.

- If both sides are present in the current canonical visible projection, a
  compaction block must cover the assistant source entry and every matching
  tool-result source entry together, or cover none of them.
- A block covering only the assistant side is not ready.
- A block covering only a result side is not ready.
- With multiple tool calls in one assistant message, the block must preserve the
  completeness rule independently for every call id: covering the shared
  assistant entry plus only one of two matching result entries is a partial
  cover and is not ready.
- If context editing has removed one side from the current canonical projection,
  the integrity check does not reconstruct it. The host's current projection is
  the input being protected; the block must not introduce a new split in the
  entries that are actually present.

The check is based on source entry ids and native fields, not on message array
position. A result may be separated from its call by other results or metadata.

## Readiness and fail-open behavior

`blockReadiness()` gains a native pair-integrity check after source, boundary, and
protected-tail checks. A failed check returns a distinct pending reason such as
`incomplete-tool-pair`.

When a block is not ready:

- it is excluded from the applied prefix;
- the incoming messages are projected without that block;
- the original call and result messages remain available and are tagged normally;
- no result is deleted or rewritten into a user message;
- no synthetic call/result is created;
- the sidecar record remains available for later diagnosis or a later valid
  projection.

The same readiness rule is used by request projection and candidate selection so
an invalid block cannot be committed as a ready candidate through a second path.

## Implementation shape

1. Add a small native helper that extracts tool-call ids from an assistant
   `content` array and tool-call ids from `toolResult` messages.
2. Extend `blockReadiness()` with the visible-entry collection needed to compare
   covered source ids for each native association.
3. Pass the same canonical `visible` entries from both `projection.ts` and
   `snapshot.ts` candidate selection.
4. Keep `window.ts` step alignment unchanged except for regression coverage that
   confirms a protected-tail cut cannot leave a tool result without its call.
5. Keep `entries.ts` free of Pi runtime imports; use the existing structural
   message types.

## Test plan

### Projection

- A block covering an assistant tool call but not its visible result remains
  pending with `incomplete-tool-pair`.
- A block covering a visible result but not its assistant call remains pending.
- A block covering the complete call/result pair applies as one compaction user
  message.
- An assistant with two calls cannot be partially covered: every visible result
  associated with a covered call must be covered.
- A context-edited-out counterpart is not reconstructed by the checker.
- A legacy committed block cannot create an orphan result in the projected
  request.

### Window/runtime

- A normal step window contains the assistant call and all following native
  results it opened.
- A protected-tail boundary beginning at a tool result prevents selecting the
  preceding assistant call as a standalone window.
- Candidate selection and projection report the same pending reason.

### Regression boundary

- Raw compressor messages remain unchanged when the outgoing projection has
  reduce markers.
- Native tool-call arguments remain structured values in the compressor input;
  no provider-specific JSON serialization is introduced.

## Acceptance criteria

- The focused native projection/window tests pass.
- The full test suite and strict TypeScript check pass.
- Isolated Pi loader smoke passes.
- A sidecar containing a partial legacy block cannot produce an outgoing request
  with a removed call and a visible matching result.
- The implementation and documentation contain no provider-specific protocol
  requirement for this invariant.
