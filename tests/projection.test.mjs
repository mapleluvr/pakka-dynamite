import assert from "node:assert/strict";
import { test } from "node:test";

import { blockContentMatches, blockReadiness, coveredEntryIds, orderedReplacements, project } from "../src/projection.ts";
import { visibleText } from "../src/entries.ts";

const text = (value) => [{ type: "text", text: value }];
const msg = (role, value) => ({ role, content: text(value) });

const visibleOf = (messages) =>
	messages.map((message, index) => ({
		entryId: `e${index + 1}`,
		ordinal: index + 1,
		messages: [message],
		startsStep: true,
		boundary: false,
	}));

const emptyState = {
	committedBlocks: [],
	reducedBlocks: new Set(),
	reducedEntries: new Set(),
};

function projectMessages(
	messages,
	state,
	protectedIds = new Set(),
	boundaryIds = new Set(),
) {
	return project({
		messages,
		visible: visibleOf(messages),
		state,
		protectedIds,
		boundaryIds,
	});
}

test("a previously spent call cannot also occupy its new History Cut range",()=>{
  const messages=[msg("assistant","call"),msg("toolResult","return"),msg("user","keep")];
  const sourceEntryIds=["e1","e2"];
  const projected=project({messages,visible:visibleOf(messages),protectedIds:new Set(),boundaryIds:new Set(),
    state:{...emptyState,history:{ids:new Set(sourceEntryIds),runs:[{sourceEntryIds,summary:"CUT"}]}},
    edited:[{sourceEntryIds,summary:"SPENT"}]});
  assert.equal(projected.spentCalls.length,0);
  assert.deepEqual(projected.messages.map(m=>m.content[0].text),["CUT","[#3] keep"]);
});

test("prose uses the next persistent carrier; preserve quoted tags and decline structured data", () => {
	const inputs = [
		msg("assistant","[#30] cited [#6]"),
		msg("assistant","reply\n\n[#89]"),
		msg("custom","collaboration"),
		msg("assistant",'{"key":1}'),
		msg("assistant","example:\n```\n[#8]"),
		{...msg("assistant","interrupted"),stopReason:"aborted"},
		{role:"assistant",api:"openai-responses",content:[{type:"text",text:"thinking aloud",textSignature:JSON.stringify({id:"x",v:1,phase:"commentary"})}]},
		msg("user","continue"),
	];
	const before = structuredClone(inputs);
	const projected = projectMessages(inputs,emptyState);
	assert.deepEqual(projected.messages.filter(m=>m.role==="assistant"), before.filter(m=>m.role==="assistant"));
	assert.equal(projected.messages[2].content[0].text,"[#3] [prev assistant: #1,#2; trailing #89 is stale in #2] collaboration");
	assert.equal(projected.messages[7].content[0].text,"[#8] continue");
	assert.deepEqual(inputs,before);
});

test("native calls get their addresses from verified results, including reversed and reduced results", () => {
	const call = {role:"assistant",stopReason:"toolUse",content:["a","b"].map(id=>({type:"toolCall",id,name:"read",arguments:{id}}))};
	const result = id => ({...msg("toolResult","evidence"),toolName:"read",toolCallId:id,isError:false});
	const inputs = [msg("assistant","ready"),call,result("b"),result("a")];
	const out = projectMessages(inputs,emptyState).messages;
	assert.deepEqual(out[1],call);
	assert.equal(out[2].content[0].text,"[#3] [call #2/2] [prev assistant: #1] evidence");
	assert.equal(out[3].content[0].text,"[#4] [call #2/1] evidence");
	const reduced=projectMessages(inputs,{...emptyState,reducedEntries:new Set(["e2","e3"])}).messages;
	assert.deepEqual(reduced[1].content,call.content);
	assert.equal(reduced[2].content[0].text,"[#3 omitted] [call #2/2]");
	assert.equal(reduced[3].content[0].text,"[#4] [call #2/1] [prev assistant: #1] evidence");
	for(const end of [[result("b")],[result("b"), result("b")],[result("b"),{...result("a"),toolName:"other"}]]) {
		const broken=projectMessages([...inputs.slice(0,2),...end,msg("user","carry")],emptyState).messages;
		assert.doesNotMatch(JSON.stringify(broken.slice(2,-1)),/\[call |prev assistant/);
		assert.equal(broken.at(-1).content[0].text.includes("[prev assistant: #1]"),true);
	}
});

test("an explicit reduction cannot inject an ordinal into a native signed tool turn or its original commentary", () => {
	const call = {role:"assistant",api:"anthropic-messages",stopReason:"toolUse",content:[
		{type:"thinking",thinking:"",thinkingSignature:"opaque"},
		{type:"text",text:"[#1 omitted]"},
		{type:"toolCall",id:"a",name:"read",arguments:{key:"x"}},
	]};
	const receipt={...msg("toolResult","[#2] real output"),toolName:"read",toolCallId:"a"};
	const signed=projectMessages([call,receipt],{...emptyState,reducedEntries:new Set(["e1"])});
	assert.deepEqual(signed.messages[0],call);
	assert.equal(signed.messages[1].content[0].text,"[#2] [call #1] [#2] real output");
	const plain = {...call,content:call.content.slice(1)};
	const hidden=projectMessages([plain,receipt],{...emptyState,reducedEntries:new Set(["e1"])});
	assert.deepEqual(hidden.messages[0].content,[call.content[2]]);
	assert.equal(hidden.omissions.length,0);
});

test("a new protected tail or a compound source cannot be silently replaced as one spent reply", () => {
	const state = {...emptyState,reducedEntries:new Set(["e1"])};
	const answer = msg("assistant","keep this");
	const safe=projectMessages([answer],state,new Set(["e1"]));
	assert.deepEqual(safe.messages,[answer]);
	assert.deepEqual(safe.omittedEntries,[]);
	const messages=[answer,msg("assistant","same entry")];
	const [entry]=visibleOf(messages);
	const multi=project({messages,visible:[{...entry,messages}],state,protectedIds:new Set(),boundaryIds:new Set()});
	assert.deepEqual(multi.messages,messages);
	assert.deepEqual(multi.omissions,[]);
});

test("spent prose leaves a separate history marker, never a synthetic assistant", () => {
	const p = projectMessages([msg("assistant","old"),msg("user","new")],{...emptyState,reducedEntries:new Set(["e1"])});
	assert.equal(p.messages[0].role,"user");
	assert.equal(p.messages[0].content[0].text,"[#1 omitted]");
	assert.equal(p.messages[1].content[0].text,"[#2] new");
	assert.deepEqual(p.entryPatches.map(e=>e.entryId),["e2"]);
	assert.deepEqual(p.omissions,[{sourceEntryIds:["e1"],summary:"[#1 omitted]"}]);
});

test("signed and unsigned prose are immutable; a persistent user precedes the next complete tool group", () => {
  for (const suffix of ["", " [#2]"]) {
    const signed = {role:"assistant", api:"anthropic-messages", stopReason:"stop",
      content:[{type:"thinking",thinking:"",thinkingSignature:"TEST"},...text("Answer"+suffix)]};
    const follow = msg("user","keep this");
    const call = {role:"assistant",stopReason:"toolUse",content:[{type:"toolCall",id:"t",name:"read",arguments:{}}]};
    const result = {...msg("toolResult","original"),toolCallId:"t",toolName:"read"};
    const before = structuredClone(signed);
    const messages = [signed,follow,call,result];
    const p = projectMessages(messages,emptyState);
    assert.deepEqual(p.messages[0],before);
    assert.equal(p.messages[1].content[0].text,"[#2] [prev assistant: #1] keep this");
    assert.equal(p.messages[3].content[0].text,"[#4] [call #3] original");
    assert.deepEqual(projectMessages(messages,emptyState).messages,p.messages);
    for (const group of [[signed,follow,result],[signed,follow,call,{...result, toolName:"wrong"}]])
      assert.doesNotMatch(projectMessages(group,emptyState).messages.at(-1).content[0].text,/assistant.*#1/i);
    const reduced = projectMessages(messages,{...emptyState,reducedEntries:new Set(["e1"])});
    assert.doesNotMatch(reduced.messages.at(-1).content[0].text,/assistant.*#1/i);
    const unsigned = {...signed,content:text("Answer")};
    assert.deepEqual(projectMessages([unsigned],emptyState).messages[0],unsigned);
  }
});

test("a preserved user entry cannot split a call from its result", () => {
  const entries = visibleOf([
    {role:"assistant",stopReason:"toolUse",content:[{type:"toolCall",id:"p",name:"read",arguments:{}}]},
    msg("user","correction"),
    {...msg("toolResult","ok"),toolCallId:"p",toolName:"read"},
  ]);
  const ids = entries.map(e=>e.entryId);
  const block = {originalBlockIds:ids,verified:true,change:{preservedUserIds:["e2"]}};
  assert.deepEqual(blockReadiness(block,new Set(ids),new Set(),new Set(),entries),{ready:false,reason:"incomplete-tool-pair"});
});

test("source validation scans a span once and rejects gaps, stale proofs and overlapping writes", () => {
  const entries = visibleOf(Array.from({length:400},()=>msg("assistant","stable")));
  const ids = entries.map(e=>e.entryId);
  let visits = 0;
  const visible = entries.map((e,i)=>({...e,get entryId(){visits++;return ids[i]},contentVersion:ids[i]}));
  const block = {originalBlockIds:ids,sourceContentVersions:ids};
  assert.equal(blockContentMatches(block,visible),true);
  assert.ok(visits <= 4*ids.length,"rescan per source id: "+visits);
  visible.at(-1).contentVersion = "changed";
  assert.equal(blockContentMatches(block,visible),false);
  const run = (...sourceEntryIds)=>({sourceEntryIds});
  for (const invalid of [[run("e2","e4")],[run("e1","e2"),run("e2")],[run("e9")],[run("missing")]])
    assert.throws(()=>orderedReplacements(entries,invalid,new Set(["e9"])),/replacement/i);
});

test("user turns carry their own ordinal and the preceding prose address", () => {
	const messages = [
		msg("user", "hi"),
		msg("assistant", "hello"),
		msg("user", "again"),
	];
	const outcome = projectMessages(messages, emptyState);
	assert.equal(outcome.aligned, true);
	assert.deepEqual(
		outcome.messages.map((message) => message.content[0].text),
		["[#1] hi", "hello", "[#3] [prev assistant: #2] again"],
	);
	assert.equal(outcome.tagged, 2);
});

test("projection is idempotent: an already tagged message is not tagged twice", () => {
	const messages = [msg("user", "hi")];
	const first = projectMessages(messages, emptyState);
	const second = projectMessages(first.messages, emptyState);
	assert.deepEqual(second.messages, first.messages);
});

test("alignment failure leaves the request untouched", () => {
	const messages = [msg("user", "hi")];
	const visible = visibleOf([msg("user", "something else")]);
	const outcome = project({
		messages,
		visible,
		state: emptyState,
		protectedIds: new Set(),
	});
	assert.equal(outcome.aligned, false);
	assert.deepEqual(outcome.messages, messages);
	assert.equal(outcome.tagged, 0);
});

test("a committed block replaces the messages it was generated from", () => {
	const messages = [
		msg("user", "one"),
		msg("assistant", "two"),
		msg("user", "three"),
	];
	const state = {
		...emptyState,
		committedBlocks: [
			{
				blockId: 1,
				originalBlockIds: ["e1", "e2"],
				text: "summary",
				verified: true,
			},
		],
	};
	const outcome = projectMessages(messages, state);
	assert.equal(outcome.appliedBlockIds.length, 1);
	assert.deepEqual(
		outcome.messages.map((message) => [message.role, message.content[0].text]),
		[
			["user", "[Compaction:1]\nsummary"],
			["user", "[#3] three"],
		],
	);
});

test("a committed block replaces visible sources across a provider-excluded entry", () => {
	const first = msg("user", "one");
	const excluded = {
		role: "bashExecution",
		command: "secret command",
		output: "secret output",
		exitCode: 0,
		cancelled: false,
		truncated: false,
		excludeFromContext: true,
	};
	const last = msg("assistant", "three");
	const visible = [
		{ entryId: "e1", ordinal: 1, messages: [first], startsStep: true, boundary: false },
		{ entryId: "e3", ordinal: 2, messages: [last], startsStep: true, boundary: false },
	];
	const state = {
		...emptyState,
		committedBlocks: [
			{
				blockId: 1,
				originalBlockIds: ["e1", "e3"],
				text: "summary",
				verified: true,
			},
		],
	};
	const outcome = project({
		messages: [first, excluded, last],
		visible,
		alignmentEntries: [
			...visible.slice(0, 1),
			{ entryId: "e2", ordinal: undefined, messages: [excluded], startsStep: false, boundary: false },
			...visible.slice(1),
		],
		state,
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});

	assert.equal(outcome.aligned, true);
	assert.equal(outcome.appliedBlockIds[0], 1);
	assert.equal(outcome.messages[0].content[0].text, "[Compaction:1]\nsummary");
	assert.strictEqual(outcome.messages[1], excluded);
	assert.equal(outcome.messages.length, 2);
});

test("candidates that no trigger committed stay out of the request", () => {
	const messages = [msg("user", "one"), msg("assistant", "two")];
	const outcome = projectMessages(messages, emptyState);
	assert.deepEqual(
		outcome.messages.map((message) => message.content[0].text),
		["[#1] one", "two"],
	);
});

function nativePair() {
	const call = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/runtime.ts" } },
		],
	};
	const result = {
		role: "toolResult",
		toolCallId: "call-1",
		content: text("large native result"),
	};
	const visible = [
		{ entryId: "call", ordinal: 1, messages: [call], startsStep: true, boundary: false },
		{ entryId: "result", ordinal: 2, messages: [result], startsStep: false, boundary: false },
	];
	return { call, result, visible };
}

test("a legacy block covering only a native tool call stays pending", () => {
	const { call, result, visible } = nativePair();
	const outcome = project({
		messages: [call, result],
		visible,
		state: {
			...emptyState,
			committedBlocks: [
				{ blockId: 1, originalBlockIds: ["call"], text: "summary", verified: true },
			],
		},
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.deepEqual(outcome.appliedBlockIds, []);
	assert.deepEqual(outcome.pendingBlocks, [{ blockId: 1, reason: "incomplete-tool-pair" }]);
	assert.equal(outcome.messages[1].role, "toolResult");
	assert.equal(outcome.messages[1].toolCallId, "call-1");
	assert.equal(outcome.messages[0].content.at(-1).type, "toolCall");
	assert.equal(outcome.messages[0].content.at(-1).id, "call-1");
});

test("a legacy block covering only a native tool result stays pending", () => {
	const { call, result, visible } = nativePair();
	const outcome = project({
		messages: [call, result],
		visible,
		state: {
			...emptyState,
			committedBlocks: [
				{ blockId: 1, originalBlockIds: ["result"], text: "summary", verified: true },
			],
		},
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.deepEqual(outcome.pendingBlocks, [{ blockId: 1, reason: "incomplete-tool-pair" }]);
	assert.equal(outcome.messages[0].content.at(-1).id, "call-1");
	assert.equal(outcome.messages[1].toolCallId, "call-1");
});

test("a block covering a complete native tool pair applies together", () => {
	const { call, result, visible } = nativePair();
	const outcome = project({
		messages: [call, result],
		visible,
		state: {
			...emptyState,
			committedBlocks: [
				{ blockId: 1, originalBlockIds: ["call", "result"], text: "summary", verified: true },
			],
		},
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.deepEqual(outcome.appliedBlockIds, [1]);
	assert.equal(outcome.messages.length, 1);
	assert.equal(outcome.messages[0].role, "user");
});

test("multiple native calls cannot be partially covered", () => {
	const assistant = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
			{ type: "toolCall", id: "call-2", name: "read", arguments: { path: "b.ts" } },
		],
	};
	const first = { role: "toolResult", toolCallId: "call-1", content: text("a") };
	const second = { role: "toolResult", toolCallId: "call-2", content: text("b") };
	const visible = [
		{ entryId: "call", ordinal: 1, messages: [assistant], startsStep: true, boundary: false },
		{ entryId: "result-1", ordinal: 2, messages: [first], startsStep: false, boundary: false },
		{ entryId: "result-2", ordinal: 3, messages: [second], startsStep: false, boundary: false },
	];
	const readiness = blockReadiness(
		{ blockId: 1, originalBlockIds: ["call", "result-1"], text: "summary", verified: true },
		new Set(visible.map((entry) => entry.entryId)),
		new Set(),
		new Set(),
		visible,
	);
	assert.deepEqual(readiness, { ready: false, reason: "incomplete-tool-pair" });
});

test("a context-edited-out native counterpart is not reconstructed", () => {
	const result = { role: "toolResult", toolCallId: "call-1", content: text("visible result") };
	const visible = [
		{ entryId: "result", ordinal: 1, messages: [result], startsStep: false, boundary: false },
	];
	const readiness = blockReadiness(
		{ blockId: 1, originalBlockIds: ["result"], text: "summary", verified: true },
		new Set(["result"]),
		new Set(),
		new Set(),
		visible,
	);
	assert.deepEqual(readiness, { ready: true });
});

test("a block whose source is gone is reported, not applied", () => {
	const messages = [msg("user", "one")];
	const state = {
		...emptyState,
		committedBlocks: [
			{
				blockId: 1,
				originalBlockIds: ["e1", "e404"],
				text: "summary",
				verified: true,
			},
		],
	};
	const outcome = projectMessages(messages, state);
	assert.deepEqual(outcome.appliedBlockIds, []);
	assert.deepEqual(outcome.pendingBlocks, [
		{ blockId: 1, reason: "missing-source" },
	]);
	assert.deepEqual(
		outcome.messages.map((message) => message.content[0].text),
		["[#1] one"],
	);
});

test("a block overlapping the protected tail waits", () => {
	const messages = [msg("user", "one"), msg("assistant", "two")];
	const state = {
		...emptyState,
		committedBlocks: [
			{
				blockId: 1,
				originalBlockIds: ["e1", "e2"],
				text: "summary",
				verified: true,
			},
		],
	};
	const outcome = projectMessages(messages, state, new Set(["e2"]));
	assert.deepEqual(outcome.appliedBlockIds, []);
	assert.deepEqual(outcome.pendingBlocks, [{ blockId: 1, reason: "protected" }]);
});

test("a reduce mark blanks the message in place, keeping its shape", () => {
	const messages = [
		{ role: "tool", toolCallId: "call-1", content: text("tool output") },
	];
	const state = { ...emptyState, reducedEntries: new Set(["e1"]) };
	const outcome = projectMessages(messages, state);
	assert.deepEqual(outcome.omittedEntries, ["e1"]);
	assert.equal(outcome.messages[0].role, "tool");
	assert.equal(outcome.messages[0].toolCallId, "call-1");
	assert.deepEqual(outcome.messages[0].content, [
		{ type: "text", text: "[#1 omitted]" },
	]);
});

test("blanking is idempotent too", () => {
	const messages = [msg("user", "hi")];
	const state = { ...emptyState, reducedEntries: new Set(["e1"]) };
	const first = projectMessages(messages, state);
	const second = projectMessages(first.messages, state);
	assert.deepEqual(second.messages, first.messages);
});

test("a reduced compaction block disappears entirely", () => {
	const messages = [
		msg("user", "one"),
		msg("assistant", "two"),
		msg("user", "three"),
	];
	const state = {
		committedBlocks: [
			{
				blockId: 2,
				originalBlockIds: ["e1", "e2"],
				text: "summary",
				verified: true,
			},
		],
		reducedBlocks: new Set([2]),
		reducedEntries: new Set(),
	};
	const outcome = projectMessages(messages, state);
	assert.deepEqual(
		outcome.messages.map((message) => message.content[0].text),
		["[#3] three"],
	);
});

test("messages without a backing entry pass through untagged", () => {
	const messages = [msg("user", "one"), msg("assistant", "in-flight")];
	const visible = [{ entryId: "e1", ordinal: 1, messages: [messages[0]] }];
	const outcome = project({
		messages,
		visible,
		state: emptyState,
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.deepEqual(
		outcome.messages.map((message) => message.content[0].text),
		["[#1] one", "in-flight"],
	);
});

test("coveredEntryIds is the union of committed block sources", () => {
	const covered = coveredEntryIds([
		{ blockId: 1, originalBlockIds: ["e1", "e2"], text: "", verified: true },
		{ blockId: 2, originalBlockIds: ["e2", "e3"], text: "", verified: true },
	]);
	assert.deepEqual([...covered].sort(), ["e1", "e2", "e3"]);
});

// ------------------------------------------------- host roles without `content`
// convertToLlm rebuilds these from their own fields and ignores `content`, so a
// marker has to land in the field the provider renders from.

function projectOne(message, state = emptyState, boundaryIds = new Set()) {
	const visible = [{ entryId: "e1", ordinal: 1, messages: [message] }];
	return project({
		messages: [message],
		visible,
		state,
		protectedIds: new Set(),
		boundaryIds,
	});
}

test("a bash execution is tagged through its command field", () => {
	const message = {
		role: "bashExecution",
		command: "pnpm test",
		output: "42 passing",
		exitCode: 0,
		cancelled: false,
		truncated: false,
		timestamp: 1,
	};
	const first = projectOne(message);
	assert.equal(first.messages[0].command, "[#1] pnpm test");
	assert.equal(first.messages[0].output, "42 passing");

	// Idempotent across requests.
	const second = project({
		messages: first.messages,
		visible: [{ entryId: "e1", ordinal: 1, messages: [message] }],
		state: emptyState,
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.equal(second.messages[0].command, "[#1] pnpm test");
});

test("a host summary boundary is never tagged, omitted or replaced", () => {
	// `/tree` navigation summaries and compaction entries are summarized by
	// another writer: dynamite leaves every byte of them alone, even when a reduce
	// mark from an older build still points at one.
	for (const role of ["branchSummary", "compactionSummary"]) {
		const message = { role, summary: "earlier work", fromId: null };
		const outcome = projectOne(
			message,
			{ ...emptyState, reducedEntries: new Set(["e1"]) },
			new Set(["e1"]),
		);
		assert.equal(outcome.messages[0].summary, "earlier work", role);
		assert.deepEqual(outcome.omittedEntries, [], role);
		assert.equal(outcome.tagged, 0, role);
	}
});

test("a block that claims a host summary as its source never applies", () => {
	const messages = [
		msg("user", "kept"),
		{ role: "branchSummary", summary: "old branch" },
	];
	const outcome = project({
		messages,
		visible: [
			{
				entryId: "e1",
				ordinal: 1,
				messages: [messages[0]],
				startsStep: true,
				boundary: false,
			},
			{
				entryId: "e2",
				ordinal: 2,
				messages: [messages[1]],
				startsStep: true,
				boundary: true,
			},
		],
		state: {
			committedBlocks: [
				{
					blockId: 1,
					originalBlockIds: ["e1", "e2"],
					text: "summary of both",
					verified: true,
				},
			],
			reducedBlocks: new Set(),
			reducedEntries: new Set(),
		},
		protectedIds: new Set(),
		boundaryIds: new Set(["e2"]),
	});
	assert.deepEqual(outcome.appliedBlockIds, []);
	assert.deepEqual(outcome.pendingBlocks, [
		{ blockId: 1, reason: "boundary-source" },
	]);
	assert.equal(outcome.messages[0].content[0].text, "[#1] kept");
	assert.equal(outcome.messages[1].summary, "old branch");
});

test("blanking a bash execution removes its command and output", () => {
	const message = {
		role: "bashExecution",
		command: "cat huge.log",
		output: "…".repeat(50),
		exitCode: 0,
		cancelled: false,
		truncated: true,
		fullOutputPath: "/tmp/out",
	};
	const outcome = projectOne(message, {
		...emptyState,
		reducedEntries: new Set(["e1"]),
	});
	const blanked = outcome.messages[0];
	assert.equal(blanked.command, "[#1 omitted]");
	assert.equal(blanked.output, "");
	assert.equal(blanked.truncated, false);
	assert.equal(blanked.fullOutputPath, "/tmp/out");

	const again = project({
		messages: [blanked],
		visible: [{ entryId: "e1", ordinal: 1, messages: [message] }],
		state: { ...emptyState, reducedEntries: new Set(["e1"]) },
		protectedIds: new Set(),
		boundaryIds: new Set(),
	});
	assert.equal(again.messages[0].command, "[#1 omitted]");
});

test("blanking drops every part except the ones that keep the request valid", () => {
	const assistant = {
		role: "assistant",
		content: [
			{ type: "text", text: "long answer" },
			{ type: "text", text: "second paragraph" },
			{ type: "thinking", thinking: "internal reasoning" },
			{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
		],
	};
	const outcome = projectOne(assistant, {
		...emptyState,
		reducedEntries: new Set(["e1"]),
	});
	const content = outcome.messages[0].content;
	assert.deepEqual(content, [assistant.content[3]]);
});

test("blanking a tool result keeps its pairing id but drops images", () => {
	const toolResult = {
		role: "toolResult",
		toolCallId: "call-9",
		toolName: "read",
		content: [
			{ type: "text", text: "file body" },
			{ type: "image", data: "base64…", mimeType: "image/png" },
		],
	};
	const outcome = projectOne(toolResult, {
		...emptyState,
		reducedEntries: new Set(["e1"]),
	});
	assert.equal(outcome.messages[0].toolCallId, "call-9");
	assert.deepEqual(outcome.messages[0].content, [
		{ type: "text", text: "[#1 omitted]" },
	]);
});

test("visibleText matches the host rendering for bash executions", () => {
	const message = {
		role: "bashExecution",
		command: "pnpm test",
		output: "ok",
		exitCode: 2,
		cancelled: false,
		truncated: false,
	};
	assert.equal(
		visibleText(message),
		"Ran `pnpm test`\n```\nok\n```\n\nCommand exited with code 2",
	);
	assert.equal(visibleText({ role: "branchSummary", summary: "ctx" }), "ctx");
});
