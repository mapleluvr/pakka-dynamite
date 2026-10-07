import { createHash } from "node:crypto";
import { DynamiteRuntime as Engine } from "../../src/runtime.ts";
import { buildSnapshot as calculateSnapshot } from "../../src/snapshot.ts";
import { readConfig } from "./fs-config.ts";
import { appendRecords, readRecords, storePathFor, makeHeader, findStoreFiles, dynamiteSessionsRoot } from "./fs-store.ts";
import { describeStore } from "./store-report.ts";

/** Acquisition adapter for the historical behavioral checklist; never packaged. */
export function legacyFrame(view, agentDir) {
	const session = view.session();
	const entries = view.contextEntries();
	const fileEntries = view.fileEntries();
	const key = storePathFor({ agentDir, ...session });
	const records = readRecords(key);
	return {
		basis: { session, key }, lifecycle: { generation: 0, navigation: "legacy-fixture", owner: "test-only" }, session, leafId: view.leafId(), fileEntries,
		rawMessages: fileEntries.map((entry) => ({ entryId: entry.id, messages: view.toMessages(entry) })),
		contextEntries: entries.map((entry) => {
			const messages = view.toContextMessages?.(entry) ?? view.toMessages(entry);
			return { entry, messages, contentVersion: createHash("sha256").update(JSON.stringify({ entry, messages })).digest("hex") };
		}),
		usage: view.usage?.(), artifacts: { key, version: String(records.length), records },
	};
}
export function buildSnapshot(input) {
	const view = { session: () => input.session, leafId: () => input.leafId, fileEntries: () => input.fileEntries, contextEntries: () => input.contextEntries, toMessages: input.toMessages, toContextMessages: input.toContextMessages };
	return calculateSnapshot({ frame: legacyFrame(view, input.agentDir), protectedTail: input.protectedTail });
}
export class DynamiteRuntime extends Engine {
	constructor(base) {
		const state = { trigger: undefined, audit: [] };
		super({ config: () => readConfig(base.agentDir).config, now: base.now, ports: {
			append: ({ basis, expectedVersion, artifactKey, records }) => {
				try {
					if (String(readRecords(artifactKey).length) !== expectedVersion) return { status: "failed", error: "test artifact version conflict" };
					appendRecords(artifactKey, records, { header: makeHeader({ agentDir: base.agentDir, ...basis.session }, base.version, base.now?.() ?? new Date().toISOString()) });
					return { status: "committed", version: String(readRecords(artifactKey).length) };
				} catch (error) { return { status: "unknown", error: error.message }; }
			},
			createJob: (scope) => {
				const trigger = state.trigger;
				return { signal: new AbortController().signal, check() {}, infer: (request) => {
					const candidate = [trigger, ...(trigger?.fallbacks ?? [])].find((entry) => entry?.model.provider === request.model.provider && entry?.model.id === request.model.id);
					if (!candidate?.summarize) throw new Error("no deterministic test summarizer supplied");
					return candidate.summarize({ messages: structuredClone(scope.targetMessages), stepRange: scope.stepRange,
						context: scope.contextEntryIds.length ? { messages: structuredClone(scope.contextMessages), entryIds: [...scope.contextEntryIds], stepRange: scope.contextStepRange } : undefined,
						instructions: request.instructions, anchorEntryId: scope.anchorEntryId, maxTokens: request.options.maxTokens, signal: request.options.signal,
						planId: request.planId, attemptIndex: request.attemptIndex });
				} };
			},
			audit: (outcome, scope, reason) => { state.audit.push({ outcome, scope, reason }); },
		} });
		this.agentDir = base.agentDir;
		this.testState = state;
	}
	adapt(view) { return view.readFrame ? view : { readFrame: () => legacyFrame(view, this.agentDir), notify: view.notify }; }
	onContext(messages, view, starter) { return super.onContext(messages, this.adapt(view), starter); }
	reduce(targets, source, view) { return super.reduce(targets, source, this.adapt(view)); }
	flush(view) { return super.flush(this.adapt(view)); }
	info(view) { return super.info(this.adapt(view)); }
	status(view) { return super.status(this.adapt(view)); }
	projection(view) { return super.projection(this.adapt(view)); }
	startCompression(view, trigger, snapshot) { this.testState.trigger = trigger; return super.startCompression(this.adapt(view), trigger, snapshot); }
	storeReport(sessionId) {
		const files = findStoreFiles(this.agentDir, sessionId);
		return files.length ? files.map(describeStore).join("\n\n") : `no dynamite store for session ${sessionId} under ${dynamiteSessionsRoot(this.agentDir)}`;
	}
}
