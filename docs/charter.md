# pi-dynamite

This is the original Pi Coding Agent extension charter, paired with the historical [runtime model](ctx-runtime-model.md). Current Pakka contracts start at [OVERVIEW](OVERVIEW.md). The historical product-design discussion is kept separately in [dynamite-design-notes.md](dynamite-design-notes.md); proposals there are not promises about the current runtime.

## Runtime ownership

- Pi owns the session tree, append-only JSONL transcript, model registry, provider auth, UI, and native compaction behavior.
- pi-dynamite reads the current session through Pi's `ReadonlySessionManager` projection and replaces only the message array returned by the `context` extension hook.
- The plugin never appends session entries and does not override `/compact` or write Pi compaction entries.
- Plugin configuration, queued reductions, compression runs, and completed blocks are stored in a separate append-only sidecar under the Pi agent directory.

## Implemented features

- Stable `#N` message ordinals, queued reduction, completed-block replacement, and hidden host-summary boundaries.
- Trigger evaluation from context occupancy or the queued-reduction threshold, plus `/ctx-flush` for immediate application.
- Optional asynchronous, step-aligned P1 summarization through Pi's exported `compact()` pipeline.
- Billed usage accounting with a heuristic estimate for entries that do not have provider usage.
- `/ctx-info`, `/ctx-reduce`, `/ctx-flush`, `/dynamite`, and a model-side `ctx_reduce` tool.

The plugin does not currently generate or merge P2/P3 graphs, produce P4 navigation hints, run an independent semantic validator, offer retrieval tools for historical raw entries, or perform an automatic cold-start backfill. The design note records these as unimplemented directions.

## Verification

The core runtime and Pi session adapter are covered by the Node test suite. `npm run typecheck` checks the integration against the Pi API types.
