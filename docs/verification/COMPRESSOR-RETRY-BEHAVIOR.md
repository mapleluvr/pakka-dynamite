# Compressor retry behavior — inspected 2026-10-23

This is an observation of `@pakka/dynamite@0.3.0` source commit `87d6fa6098df9605ff663505c1b1ea7cf4dad405`, using the pinned installed `@pakka/agent@0.5.1` archive from host commit `acf49fa6a943f15ac34b4e05e43ca3d3f08238d6`. It does not adopt a new repair-loop contract. Current expectations remain in [artifact state](../state/artifacts.md).

## Observed behavior

An invalid submission triggers a fresh request with the original system/user input. The failed assistant output, attempted tool call and validation feedback are not part of the next request. The same source job governs the retry; each request has a distinct charged attempt receipt. This proves the absence of application-level conversational continuation. It does not measure hidden model computation, provider prompt caching or reasoning-cache reuse.

Three real Pi/localhost cases used `compressionAttemptsPerModel: 2`; the first response was deliberately invalid and the second valid:

| First response | Source outcome | Auxiliary requests | Next input |
| --- | --- | --- | --- |
| Missing `clues` parameter | failed, then accepted | 2 | Identical messages, roles system/user |
| Ordinary text followed by normal stop | failed, then accepted | 2 | Identical messages, roles system/user |
| Complete schema with a foreign source reference | rejected, then accepted | 2 | Identical messages, roles system/user |

All six auxiliary requests completed through the actual host provider path. Each had reported output usage 12 in the synthetic fixture. Every case retained one accepted block, two distinct attempt receipts and one source job; fixture errors were zero. No user credentials or paid model requests were used. The driver supplied isolated HOME/USERPROFILE/PI_CODING_AGENT_DIR and PI_OFFLINE=1.

[Measured summary](evidence/compressor-retry/summary.json) records complete-message SHA-256 equality. The three `*-requests.json` files retain original HTTP payloads, and `*-observation.json` retain the journal and host audit. [Probe source](evidence/compressor-retry/probe-source.mjs.txt) and [isolating launcher](evidence/compressor-retry/launcher-source.mjs.txt) are verbatim copies of the executed temporary scripts. Execution was `node docs/.temp/run-compressor-retry-probe.mjs` from `D:/Projects/pakka-dynamite`; [stdout](evidence/compressor-retry/probe.log) is retained. These evidence-source copies document that environment-specific experiment rather than registering a product/CI entry point.

## Source explanation

- [Runtime retry loop](../../src/runtime.ts): `startCompression` constructs a new `makeSummarizer` for each attempt and re-sends the fixed window/context. The previous outcome is recorded, but never supplied to the next summarizer.
- [Summarizer framing](../../src/summarizer.ts): the request contains only framed sources plus fixed instructions and the output declaration.
- [Pakka adapter](../../src/pakka-adapter.ts): `host.infer` receives `prompt: JSON.stringify(request.messages)`; failed host results become exceptions with usage and attempt identity. The failed output body and schema diagnostic are not returned as conversation messages.
- [Host adapter](../../../pakka/packages/agent/src/durable-adapter.ts): each `infer` creates one public `streamSimple` call with a single user prompt, a fresh auxiliary session ID, no executable output-tool callback and no continuation state. Invalid tool output returns a generic failure reason. The public stream uses `done` with reason `stop` for normal text termination and an `error` event for provider error/abort.

## Operator's proposed repair behavior

The proposed normal-stop guard and full-call rewrite on tool validation errors can preserve earlier analysis and drafts only when the compressor has its own continuing message/agent trajectory. Sending a new initial prompt with a new instruction would retain the measured defect. Native steering must target that auxiliary trajectory; it must not go to the product's primary Conversation.

For a proposed loop, a normal stop without a validated complete submission should trigger a bounded correction on that same trajectory. A submission validation failure should return a call-ID-matched error result specifying the defect and requiring one full replacement call. A complete call with all fields replaces the rejected candidate; partial arguments are not silently combined. A valid explicit empty graph/annotation collection is distinguishable from a missing field under the current schema.

Provider/network failures have no ordinary executed-tool result to return. Cancellation, source/lease drift and unknown persistence remain terminal authority/storage boundaries. Every continuation must stay within host call/output/time budgets and preserve individual usage/receipts. Preserving messages does not guarantee that a provider preserves hidden reasoning state.

These are feasibility findings for the user's mechanism, not an implementation of it. Production code and public APIs were unchanged in this inspection.
