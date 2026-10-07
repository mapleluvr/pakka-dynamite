# Historical Pi Documentation

This README below describes the pre-migration Pi extension, not the current package API. The package root now exports an import-safe headless engine with no Pi extension registration or filesystem/auth acquisition. See [Engine Port Handoff](docs/ENGINE-PORTS.md) and `examples/headless.mjs` for the current component contract. Final Pakka installation instructions belong to the integrator.

## pi-dynamite (Historical)

A Pi Coding Agent extension that projects an append-only session into a smaller request context. It asynchronously summarizes eligible history into sidecar blocks, then substitutes those blocks and applies queued reductions at the next context trigger. The original session transcript is not rewritten.

## Install

Install this package from a local checkout:

```text
pi install D:\Pi\extensions\pi-dynamite
```

For a one-invocation trial without changing package settings:

```text
pi -e D:\Pi\extensions\pi-dynamite
```

The extension imports Pi's `pi-ai` and `pi-coding-agent` APIs as peer dependencies and does not bundle them. Review [docs/ctx-runtime-model.md](docs/ctx-runtime-model.md) for the runtime contract and storage layout.

## Commands

- `/dynamite` opens the Pi UI settings dialog for projection, thresholds, protected tail, compression windows, the compressor model, per-model attempts, and ordered fallback models. The active session model is only a final fallback when explicitly enabled.
- `/ctx-info` reports the active session's projection, queue, compression, token-accounting, and model ledger state. `/ctx-info <sessionId>` reads that session's sidecar without a live session view.
- `/ctx-reduce <tags>` queues raw message ordinals (`#4`, `#2,5-7`) or completed blocks (`Compaction:2-3`) for reduction.
- `/ctx-flush` applies ready completed blocks and queued reductions immediately.

The model-side `ctx_reduce` tool shares the `/ctx-reduce` queue. Queueing does not change the current request; changes apply on a later threshold trigger or `/ctx-flush`.

## Runtime boundary

- A Pi `context` hook projects each outgoing request using the canonical session projection, including append-only context edits.
- Ordinals are assigned against the raw append-only entries, so omitted messages do not renumber later tags.
- Summaries are generated through Pi's exported `compact()` API with the selected model's Pi-resolved credentials. Compression windows are fixed before the first call; each model gets the configured number of attempts on the same window before the ordered fallback chain is tried.
- Projection and reduction affect request messages only. The plugin does not write Pi session entries, replace Pi's `/compact`, or claim ownership of host storage.
- Plugin state and JSONL run records live under `getAgentDir()/dynamite/`; source session files remain unchanged.
- If request messages cannot be aligned with the session projection, the original request passes through unchanged.

The default configuration is created at `~/.pi/agent/dynamite/config.json` (or under the active Pi agent directory). Values and constraints are documented in [docs/ctx-runtime-model.md](docs/ctx-runtime-model.md).

## Development

```text
npm test
npm run typecheck
```
