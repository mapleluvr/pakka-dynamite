# Runtime Model

This document records the original Pi extension behavior and its assumptions. Current Pakka contracts start at [OVERVIEW](OVERVIEW.md); the original proposals and unresolved research remain in [design notes](dynamite-design-notes.md).

## 1. Pi integration boundary

Pi owns the transcript, session tree, provider requests, model registry, credentials, and native `/compact` behavior. pi-dynamite registers a `context` hook and changes only the `messages` returned for that provider request. It does not mutate session entries, call a session commit/cut API, register a compaction strategy, or replace Pi's `/compact` command.

For each hook call the adapter reads:

- Raw append-only entries and the current leaf from `ReadonlySessionManager`.
- Pi's canonical session projection, which has already applied append-only context edits.
- The live request messages and nullable usage from `ExtensionContext`.

Pi's `context` hook removes `role: "system"` messages before handlers run and restores its prompt/tool state afterward. The adapter therefore removes system-role messages from both raw-entry and canonical-projection conversions before alignment; system prompts are never ordinal targets. Pi also passes `bashExecution.excludeFromContext` messages through the hook, then drops them before provider conversion. The adapter keeps those messages only in the alignment sequence; they receive no ordinal and do not enter token accounting, protected-tail selection, or compression windows.

Raw entries establish stable ordinals and branch anchors. Canonical projection messages establish what the request actually contains. Entries omitted by a context edit keep their raw position but contribute no projected message. If the request cannot be aligned with that projection, the hook returns the original request unchanged and reports a warning.

## 2. Request projection

A visible raw message is tagged with its stable `[#N]` ordinal. A completed and committed `Compaction:N` block can replace the raw entries that produced it. Queued reductions are applied only when a trigger commits them:

1. A committed block replaces its covered raw messages.
2. A reduced compaction block is removed as a whole.
3. A queued raw message is blanked while preserving the protocol fields Pi needs, such as tool-call pairing.

Reduction changes only this outgoing projection. Assistant text and thinking parts become the reduction marker, while Pi-native `toolCall` parts keep their `id`, `name`, their exact original `arguments`, and other metadata. Stale `thoughtSignature` values are dropped because they belong to the original model. Arguments are executable input, not recallable payload: a reduced call must still describe the same action, so the plugin never truncates, reorders, or synthesizes `arguments` — a shortened path, URL, or `edit` span would turn a reduced call into a different one. Payload reduction applies to the trajectory around calls, never inside a call. Tool results keep `toolCallId` but replace their payload with the marker. The raw session and the compressor input are unaffected.

`reduceToolCallArguments()` in `src/entries.ts` is a tested primitive for budgeted native-JSON prefix reduction. It is not called on the request path; the request path keeps tool-call arguments verbatim.

Branch summaries and Pi compaction entries are opaque boundaries. They are not numbered or reduced, compression windows do not cross them, and their contents pass through unchanged. These entries can occur in the transcript for reasons unrelated to pi-dynamite; the plugin does not create them.

A committed block must also preserve Pi-native tool associations in the current canonical projection. For every visible assistant `toolCall.id` that has one or more visible `toolResult.toolCallId` matches, the block covers every associated source entry or none of them. A legacy or otherwise partial block stays pending with `incomplete-tool-pair`; the original call and result messages remain in the request. If a context edit has already removed one side, pi-dynamite does not reconstruct it. The check compares source entry ids and uses only Pi `AgentMessage` fields; it does not depend on a provider wire format, and it does not inspect whether a call and its result share one source entry, because Pi projects one source entry to one aligned message.

All projection changes are request-local. Raw Pi session files remain available for TUI rendering, export, and later reads.

## 3. Triggers and reduce queue

A normal trigger occurs when either the configured occupancy threshold is met or the actionable queued-reduction token count reaches its threshold. Occupancy supports percentage and absolute-token modes; percentage thresholds are capped at 80%. Missing usage is not treated as an occupancy hit.

`/ctx-reduce <tags>` and the model-side `ctx_reduce` tool share the same queue. Targets are `#N` raw message ordinals or `Compaction:N` blocks; comma-separated values and ranges are supported. Queueing does not alter the current request. `/ctx-flush` forces one trigger, and can apply a reduction queue even when no compression block is ready. Targets inside the protected tail may be queued but do not count as actionable until they leave the tail.

## 4. Asynchronous compression

When `autoCompress` is enabled, each context hook may start one background compression run for the oldest eligible raw window. The window is aligned to agentic steps, excludes covered entries, opaque boundaries, and Pi-excluded bash entries, and leaves the configured protected tail untouched. One oversized step may exceed the window cap because a step is atomic.

The summarizer uses Pi's exported `compact()` function with Pi's default compaction settings and the selected model. Credentials, headers, base URL, and provider environment are resolved through `ctx.modelRegistry`; no credentials are stored in the sidecar. Compression instructions are appended to Pi's summarization template. The default model is the session model; an optional `provider/model` override can be configured. If an explicit compressor model is unavailable or fails, pi-dynamite retries that fixed window with the configured fallback models in order. The active session model is appended last only when `compressionFallbackToSessionModel` is enabled. `compressionThinkingLevel` is passed independently to `compact()`; when no model override is configured and no level override is set, the current session thinking level is inherited.

A summary is a one-off call, so Pi asks the provider not to use prompt caching (`cacheRetention: "none"`) — and that drops the session id before Pi builds its session affinity headers. Providers that route by session reject such a call (`400 MissingSessionID`). The summarizer therefore sends the affinity headers itself, from the live Pi session id, using exactly Pi's own rules: `x-client-request-id` and `x-session-affinity` always, plus `session_id` for `openai`, plus `x-session-id` for `openrouter`, and none at all when the model does not set `compat.sendSessionAffinityHeaders`. Caller headers from the registry win over these defaults, as they do on Pi's own request path.

### What the compressor is sent

One call carries two sections, delimited inside the prompt:

```text
<previous-context steps="5-8" role="context-only">
… the last `compressionContextSteps` steps before the window …
</previous-context>
<compression-target steps="9-16">
… the raw window the block will cover …
</compression-target>
```

The previous context is read-only continuity material: those steps are already covered by stored blocks, so the prompt says to read them and not to summarize, restate, or merge them into the new checkpoint. It is the last `compressionContextSteps` step-aligned entries before the window; the selection always opens on a step start (a tool result never arrives without the call that asked for it), never crosses a host summary boundary, and is absent on the first compression of a session or when the setting is `0`.

Both sections are taken from the raw canonical trajectory. A reduction that has already blanked the main model's outgoing request does not blank, prefix, or otherwise transform the compressor's target or previous context; the compressor continues to see the original tool-call arguments and tool-result payloads.

A result is accepted only after the existing structural summary checks pass. This is not an independent semantic verifier. The accepted block remains a candidate until a later trigger commits it to request projection. Failed and rejected runs are recorded with the provider error or the verification reason, and `/ctx-info` reports the newest one, so a window that keeps failing is diagnosable from the store instead of only from a transient notification.

### Fixed windows, retries, and fallback

The runtime plans every eligible compression window before making the first model call. Each planned window keeps the same target entries, step range, and previous-context messages for every attempt; a large target is never split or shrunk in response to a provider error. Windows are processed in order, and failure in one window does not change the boundaries of the others.

For each window, `compressionAttemptsPerModel` calls are made to the primary compressor. If all fail or return structurally rejected summaries, the same window is sent to each `compressionFallbackModels` entry in order, with the same number of calls per model. The session model is the final fallback only when `compressionFallbackToSessionModel` is enabled. If every model exhausts its attempts, the window is left uncompressed and the user receives a non-blocking error notification; other already-planned windows still run.

Failed windows retain their original plan across later context-hook retries and runtime restarts: each failed run persists the target and previous-context entry IDs plus fingerprints in the sidecar, and a new runtime restores those fixed plans before planning new windows. Successfully stored windows are removed from that pending plan. A plan is discarded and rebuilt only if one of its target entries leaves the current projection, its canonical messages change, or a boundary is inserted inside the target. Later growth of the protected tail, new host boundaries after the target, and newly appended steps do not alter a cached target. The existing per-session circuit breaker pauses repeated fully failed batches after three batches for ten minutes; it does not alter a window or skip the model fallback chain.

Each model call has a five-minute timeout, and only one compression batch runs per session at a time. The `autoCompress` default is off. Request projection, occupancy-triggered application of already committed blocks, and queued reductions remain available independently of background summary generation.

A run finishes after the hook that started it has returned, so the completion path never assumes a live host context. Notifications are best-effort — Pi rejects a captured extension context once the session is shut down, replaced, or reloaded, and the plugin must not throw there, because that path is asynchronous and an escape would become an unhandled rejection. The host's `session_shutdown` marks the runtime stopped: no new run starts and nothing is notified afterwards, while a run already in flight still writes its block, since the model call is already paid for. The sidecar record, not the notification, is the durable evidence of an outcome.

## 5. Defaults and configuration

The default file is `<Pi agent directory>/dynamite/config.json`, where the agent directory comes from Pi's `getAgentDir()` API.

| Setting                             |       Default | Constraint / meaning                                                                                                     |
| ----------------------------------- | ------------: | ------------------------------------------------------------------------------------------------------------------------ |
| `enabled`                           |        `true` | Disable to leave the request untouched.                                                                                  |
| `autoCompress`                      |       `false` | Opt-in background summarization.                                                                                         |
| Occupancy threshold                 |           65% | Percentage mode; clamped to 80%.                                                                                         |
| `protectedTail.steps`               |            10 | Recent agentic steps; minimum 2.                                                                                         |
| `protectedTail.tokens`              |        20,000 | Recent estimated/measured prompt tokens; either tail rule protects.                                                      |
| `compressionWindowTokens`           |        20,000 | Minimum worthwhile raw window.                                                                                           |
| `compressionMaxWindowTokens`        |        60,000 | Maximum window, except for one oversized atomic step.                                                                    |
| `compressionContextSteps`           |             4 | Assistant steps of earlier, already-compressed context sent before the target; 0 sends the target alone.                 |
| `compressionMaxOutputTokens`        |           `0` | Provider `maxTokens` override; 0 leaves the cap to the model/provider.                                                   |
| `compressionAttemptsPerModel`       |           `3` | Calls for each fixed window on each model before moving to the next fallback.                                            |
| `compressionFallbackModels`         |          `[]` | Ordered `provider/model` fallback chain after the configured primary.                                                    |
| `compressionFallbackToSessionModel` |       `false` | Append the active session model after configured fallbacks.                                                              |
| `compressionModel`                  | session model | Optional `provider/model` primary override for background summaries.                                                     |
| `compressionThinkingLevel`          |         unset | Optional Pi thinking level (`off` through `max`); when using the session model, unset inherits the active session level. |
| `queueThresholdTokens`              |        30,000 | Actionable queued raw-region tokens for a normal trigger.                                                                |

`/dynamite` opens a two-pane settings panel in TUI hosts: categories on the left, that category's fields and current values on the right. Settings are grouped into General, Trigger, Protected tail, Compression window, Compressor, and Status & actions. The panel is a Pi custom component, so it is TUI-only; RPC, JSON, and print hosts keep the plain select/input dialog path, and a UI-less execution reports the configuration path instead of rendering a terminal component.

The panel is I/O-free and reports a semantic outcome plus its own state; the command loop closes it before opening any value dialog and reopens it at that state, so a change lands the user back on the same category and field. Focus is signalled textually (`>` selected and focused, `*` selected in the other pane), never by color alone. The footer is built from Pi's injected keybindings, so it shows the user's real bindings. `/` searches every field and jumps to it. The inactive threshold row is marked `(inactive)` rather than showing a blank value, because an empty value alone reads as unset.

The Status & actions category is read-only apart from its action rows: it reports occupancy, committed blocks, the reduce queue, whether a compression batch is in flight, the last run, and the last failure, and it carries `Trigger compression now` (the `/ctx-flush` path), `Reduce messages…` (the `/ctx-reduce` path), and `Reset to defaults…`.

`Compression model` and `Fallback models` are searchable selectors, not text entry. Both offer only models whose provider has configured credentials (`ModelRegistry.getAvailable()`); `getAll()` also lists providers that cannot authenticate, so it must not be used. A model that is already configured stays listed even when it is no longer available, so an existing setting never silently disappears. The fallback row is an ordered multi-select — the order values are chosen in is the chain order — and an empty selection clears the chain. Select-all and clear are `Ctrl+A`/`Ctrl+N` rather than bare `a`/`n`, because a bare letter would be swallowed before the filter and could never be typed into the search box.

## 6. Usage accounting

For assistant messages with provider usage, prompt tokens are `input + cacheRead + cacheWrite`. Positive differences between adjacent measurements estimate newly introduced prompt work; a prompt decrease starts a new projection phase. The first measurement establishes a baseline and is not charged to individual entries. The built-in `len/4` heuristic estimates unmeasured messages and apportions measured groups; it is an estimate, not a provider token count.

`/ctx-info` reports the active session projection, protected tail, blocks, queue, compression activity, accounting, and per-model run ledger. `/ctx-info <sessionId>` reads the matching sidecar without requiring that session to be active.

## 7. Sidecar storage

All plugin-owned state lives under:

```text
<Pi agent directory>/dynamite/
  config.json
  sessions/<encoded cwd>/<Pi session filename>
```

Session sidecars are append-only JSONL. Each begins with a `dynamite-header`, followed by run, block, reduce, and cursor records. Records are anchored to the Pi leaf entry that was current when written. On a branch, only records whose anchor is on the current leaf path are active. A block stores its monotone block ID, source entry IDs, summary text, run ID, and structural-verification flag.

Sidecar I/O never writes to Pi's session file. A read-only command does not create an empty sidecar.

## 8. Commands and tool

| Interface               | Behavior                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `/ctx-info [sessionId]` | Show active state or a sidecar-only report.                                          |
| `/ctx-reduce <tags>`    | Queue message or block targets.                                                      |
| `/ctx-flush`            | Apply a trigger immediately.                                                         |
| `/dynamite`             | Open the settings panel (two-pane TUI; select/input dialogs on other hosts).         |
| `ctx_reduce`            | Model-callable equivalent of queueing reductions; invalid tags fail as a tool error. |

Pi retains control of `/compact`, native context display, session export, and transcript persistence.
