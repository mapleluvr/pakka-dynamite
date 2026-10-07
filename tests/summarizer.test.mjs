import assert from "node:assert/strict";
import { test } from "node:test";

import { makeSummarizer } from "./helpers/pi-summarizer.ts";

const message = { role: "user", content: [{ type: "text", text: "abcdefgh" }] };
const request = {
	messages: [message],
	anchorEntryId: "e5",
	instructions: "stay dense",
};

function deps(overrides = {}) {
	const calls = [];
	const summarizer = makeSummarizer({
		model: { provider: "anthropic", id: "claude-haiku-4-5" },
		compact: async (...args) => {
			calls.push(args);
			return {
				summary: "compressed text",
				usage: { input: 10, output: 4, cacheRead: 1, cacheWrite: 2 },
			};
		},
		getAuth: async () => ({
			ok: true,
			apiKey: "sk-test",
			headers: { "x-test": "1" },
			env: { PROXY: "http://localhost:8080" },
		}),
		compactionSettings: { reserveTokens: 1 },
		...overrides,
	});
	return { summarizer, calls };
}

test("summarizer makes one attempt and leaves retries to the runtime", async () => {
	let attempts = 0;
	const summarizer = makeSummarizer({
		model: { provider: "x", id: "y" },
		thinkingLevel: "max",
		compact: async () => {
			attempts += 1;
			throw new Error(
				"Summarization failed: generation hit the token cap and the summary is incomplete",
			);
		},
		getAuth: async () => ({ ok: true, apiKey: "k" }),
		compactionSettings: { reserveTokens: 1 },
	});
	await assert.rejects(
		() =>
			summarizer({
				messages: [message, message],
				stepRange: { from: 10, to: 12 },
				anchorEntryId: "e5",
				instructions: "stay dense",
			}),
		/generation hit the token cap/,
	);
	assert.equal(attempts, 1);
});



test("a token cap only counts when it is the provider's, not an offline budget", async () => {
	const { summarizer, calls } = deps();
	await summarizer({ ...request, maxTokens: 0 });
	assert.equal("maxTokens" in calls[0][0], false);
	await summarizer({ ...request, maxTokens: 4096 });
	assert.equal(calls[1][0].maxTokens, 4096);
});

test("the adapter forwards auth env, headers and api key to the host pipeline", async () => {
	const { summarizer, calls } = deps();
	await summarizer(request);
	const [
		preparation,
		model,
		apiKey,
		headers,
		instructions,
		signal,
		thinkingLevel,
		streamFn,
		env,
	] = calls[0];
	assert.equal(apiKey, "sk-test");
	assert.deepEqual(headers, { "x-test": "1" });
	assert.deepEqual(env, { PROXY: "http://localhost:8080" });
	// The configured focus leads the instructions; the section layout note is
	// appended after it (covered by the prompt-layout test).
	assert.ok(instructions.startsWith("stay dense\n\n"));
	assert.equal(signal, undefined);
	// Compression does not pay the session's reasoning level.
	assert.equal(thinkingLevel, undefined);
	assert.equal(streamFn, undefined);
	assert.deepEqual(model, { provider: "anthropic", id: "claude-haiku-4-5" });
	assert.equal(preparation.firstKeptEntryId, "e5");
	assert.equal(preparation.isSplitTurn, false);
	assert.deepEqual(preparation.turnPrefixMessages, []);
});

test("the configured compression thinking level reaches Pi compact", async () => {
	const { summarizer, calls } = deps({ thinkingLevel: "max" });
	await summarizer(request);
	assert.equal(calls[0][6], "max");
});

test("a resolved baseUrl patches the model, like the host does for itself", async () => {
	const { summarizer, calls } = deps({
		getAuth: async () => ({
			ok: true,
			apiKey: "sk-test",
			baseUrl: "https://proxy.internal/v1",
		}),
	});
	await summarizer(request);
	const [, model] = calls[0];
	assert.deepEqual(model, {
		provider: "anthropic",
		id: "claude-haiku-4-5",
		baseUrl: "https://proxy.internal/v1",
	});
});

test("auth failure throws before any model call", async () => {
	let called = false;
	const { summarizer } = deps({
		compact: async () => {
			called = true;
			return { summary: "x" };
		},
		getAuth: async () => ({ ok: false, error: "no credentials" }),
	});
	await assert.rejects(() => summarizer(request), /no credentials/);
	assert.equal(called, false);
});

test("headers-only auth is supported", async () => {
	const { summarizer, calls } = deps({
		getAuth: async () => ({
			ok: true,
			headers: { authorization: "Bearer proxy-token" },
			baseUrl: "https://gateway.internal/v1",
		}),
	});
	const result = await summarizer(request);
	assert.equal(result.text, "compressed text");
	const [, model, apiKey, headers] = calls[0];
	assert.equal(apiKey, undefined);
	assert.deepEqual(headers, { authorization: "Bearer proxy-token" });
	assert.equal(model.baseUrl, "https://gateway.internal/v1");
});

test("a provider that requires no key or headers is still allowed", async () => {
	const { summarizer, calls } = deps({
		getAuth: async () => ({ ok: true }),
	});
	const result = await summarizer(request);
	assert.equal(result.text, "compressed text");
	const [, , apiKey, headers] = calls[0];
	assert.equal(apiKey, undefined);
	assert.equal(headers, undefined);
});

test("usage is normalized and the ledger records the configured model", async () => {
	const { summarizer } = deps({
		compact: async () => ({ summary: "text" }),
	});
	const result = await summarizer(request);
	assert.deepEqual(result.usage, {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	});
	assert.deepEqual(result.model, {
		provider: "anthropic",
		id: "claude-haiku-4-5",
	});
});

test("estimate and seams travel: tokensBefore, previousSummary and fileOps", async () => {
	const { summarizer, calls } = deps();
	const fileOps = {
		read: new Set(["a.ts"]),
		written: new Set(),
		edited: new Set(),
	};
	await summarizer({ ...request, previousSummary: "earlier", fileOps });
	const [preparation] = calls[0];
	// tokensBefore is estimated over the sections the call actually carries, tags
	// included, because those tags are part of the prompt the model reads.
	assert.equal(preparation.tokensBefore, 13);
	assert.equal(preparation.previousSummary, "earlier");
	assert.deepEqual(preparation.fileOps.read, new Set(["a.ts"]));
	assert.deepEqual(preparation.settings, { reserveTokens: 1 });
});

const AFFINITY_MODEL = {
	provider: "Mapleluv-ChatCompletions",
	id: "deepseek-flash",
	compat: { sendSessionAffinityHeaders: true, sessionAffinityFormat: "openai" },
};

// Pi's own request path sends session affinity headers from the live session id.
// `compact()` cannot: it forces cacheRetention "none", which drops that id, so the
// summarizer has to carry the routing headers itself or session-routing providers
// reject the call (MissingSessionID).
test("session affinity headers reach the provider for openai-format models", async () => {
	const { summarizer, calls } = deps({
		model: AFFINITY_MODEL,
		sessionId: "session-abc",
	});
	await summarizer(request);
	const [, , , headers] = calls[0];
	assert.deepEqual(headers, {
		"x-test": "1",
		session_id: "session-abc",
		"x-client-request-id": "session-abc",
		"x-session-affinity": "session-abc",
	});
});

test("openai-nosession omits session_id and openrouter uses x-session-id", async () => {
	const noSession = deps({
		model: {
			...AFFINITY_MODEL,
			compat: { sendSessionAffinityHeaders: true, sessionAffinityFormat: "openai-nosession" },
		},
		sessionId: "session-abc",
	});
	await noSession.summarizer(request);
	assert.deepEqual(noSession.calls[0][3], {
		"x-test": "1",
		"x-client-request-id": "session-abc",
		"x-session-affinity": "session-abc",
	});

	const openrouter = deps({
		model: {
			...AFFINITY_MODEL,
			compat: { sendSessionAffinityHeaders: true, sessionAffinityFormat: "openrouter" },
		},
		sessionId: "session-abc",
	});
	await openrouter.summarizer(request);
	assert.deepEqual(openrouter.calls[0][3], {
		"x-test": "1",
		"x-session-id": "session-abc",
	});
});

test("affinity headers stay out when the model does not ask for them", async () => {
	// No compat declaration on the model.
	const plain = deps({ sessionId: "session-abc" });
	await plain.summarizer(request);
	assert.deepEqual(plain.calls[0][3], { "x-test": "1" });

	// Declared, but no live session id to route with.
	const noSessionId = deps({ model: AFFINITY_MODEL });
	await noSessionId.summarizer(request);
	assert.deepEqual(noSessionId.calls[0][3], { "x-test": "1" });

	// Declared and off.
	const disabled = deps({
		model: {
			...AFFINITY_MODEL,
			compat: { sendSessionAffinityHeaders: false, sessionAffinityFormat: "openai" },
		},
		sessionId: "session-abc",
	});
	await disabled.summarizer(request);
	assert.deepEqual(disabled.calls[0][3], { "x-test": "1" });
});

test("the prompt marks the compression target and separates previous context", async () => {
	const { summarizer, calls } = deps();
	const earlier = {
		role: "assistant",
		content: [{ type: "text", text: "earlier answer" }],
	};
	await summarizer({
		...request,
		stepRange: { from: 9, to: 16 },
		context: { messages: [earlier], stepRange: { from: 5, to: 8 } },
	});
	const [preparation, , , , instructions] = calls[0];
	const tag = (text) => ({ role: "user", content: [{ type: "text", text }] });
	assert.deepEqual(preparation.messagesToSummarize, [
		tag('<previous-context steps="5-8" role="context-only">'),
		earlier,
		tag("</previous-context>"),
		tag('<compression-target steps="9-16">'),
		message,
		tag("</compression-target>"),
	]);
	// The instructions have to name the target, not just delimit it.
	assert.match(instructions, /<compression-target>/);
	assert.match(instructions, /<previous-context>/);
	assert.match(instructions, /stay dense/);
});

test("without previous context the prompt carries only the target section", async () => {
	const { summarizer, calls } = deps();
	await summarizer({ ...request, stepRange: { from: 1, to: 8 } });
	const [preparation] = calls[0];
	assert.deepEqual(preparation.messagesToSummarize, [
		{ role: "user", content: [{ type: "text", text: '<compression-target steps="1-8">' }] },
		message,
		{ role: "user", content: [{ type: "text", text: "</compression-target>" }] },
	]);
	assert.equal(preparation.messagesToSummarize.includes(message), true);
});

test("without fileOps the preparation still carries empty sets", async () => {
	const { summarizer, calls } = deps();
	await summarizer(request);
	const [preparation] = calls[0];
	assert.deepEqual(preparation.fileOps, {
		read: new Set(),
		written: new Set(),
		edited: new Set(),
	});
});
