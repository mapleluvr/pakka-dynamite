import assert from "node:assert/strict";
import { createServer } from "node:http";
import { listenHttp } from "./helpers/listen-http.mjs";
import { test } from "node:test";
// Use the exact provider implementation resolved by this Host (including a nested install).
const hostEntry = import.meta.resolve("@pakka/agent");
const { createModels, createProvider } = await import(import.meta.resolve("@earendil-works/pi-ai", hostEntry));
const anthropic = await import(import.meta.resolve("@earendil-works/pi-ai/api/anthropic-messages", hostEntry));
import { fixture, install, next } from "./helpers/durable-fixture.mjs";

// Exercise the public Host, Durable replay and the actual Anthropic encoder.
// Only the localhost responder is synthetic. It never evaluates a signature.
function reply(response, n) {
  const tool = n === 4;
  const send = (type, fields) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", { message: { id: `m${n}`, type: "message", model: "strict-local", role: "assistant", content: [],
    stop_reason: null, stop_sequence: null, usage: {input_tokens: 80, output_tokens: 0} } });
  let index = 0;
  if (n <= 2) {
    const content_block = n === 1 ? {type:"thinking",thinking:"",signature:""} : {type:"redacted_thinking",data:"opaque-two"};
    send("content_block_start", { index, content_block });
    if (n === 1) send("content_block_delta", {index, delta:{type:"signature_delta",signature:"opaque-one"}});
    send("content_block_stop", {index: index++});
  }
  if (tool) {
    send("content_block_start", {index,content_block:{type:"tool_use",id:"t1",name:"stamp",input:{}}});
    send("content_block_delta", {index,delta:{type:"input_json_delta",partial_json:"{}"}});
  } else {
    send("content_block_start", {index,content_block:{type:"text",text:""}});
    send("content_block_delta", {index,delta:{type:"text_delta",text: n===1 ? "ORIGINAL [#3]" : n===2 ? "NO-ID" : "UNSIGNED"}});
  }
  send("content_block_stop", {index});
  send("message_delta", {delta:{stop_reason:tool?"tool_use":"end_turn",stop_sequence:null},usage:{output_tokens:8}});
  send("message_stop",{});
  response.end();
}

test("preserve signed prose on Anthropic HTTP; attach addresses to succeeding user turns and retire them selectively", async () => {
  const f = await fixture("signed-prose", () => { throw Error("unexpected fallback"); });
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    f.requests.push(JSON.parse(body));
    reply(response, f.requests.length);
  });
  await listenHttp(server);
  let effects = 0;
  const models = createModels();
  const api = "anthropic-messages";
  models.setProvider(createProvider({
    id:"local", name:"Local", auth:{apiKey:{name:"Local",resolve:async()=>({auth:{apiKey:"LOCAL-ONLY"}})}},
    api:{[api]:anthropic}, models:[{
      provider:"local", id:"strict-local", name:"Local", api, baseUrl:`http://127.0.0.1:${server.address().port}`,
      input:["text"], reasoning:false, cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:16000, maxTokens:512,
    }]
  }));
  const setup = { models, endpoint:undefined, apiKey:undefined, model:"local/strict-local",
    tools:[{name:"stamp",description:"One effect",parameters:{type:"object",properties:{}},
      async execute(){ effects++; return "RECEIPT:" + "x".repeat(3000); }}] };
  const config = {applicationMode:"only-force-push",autoCompress:false};
  const wire = () => JSON.stringify(f.requests.at(-1).messages);
  const replies = () => f.requests.at(-1).messages.filter(m=>m.role==="assistant").map(m=>m.content);
  try {
    const host = await f.start(setup);
    const user = host.connect("user",["input.submit"]);
    install(f,config,{feedback:{showTokenHints:true}});
    await next(host,user,"first");
    await next(host,user,"correction");
    assert.equal(f.requests.length,2);
    assert.deepEqual(replies()[0].map(p=>p.type),["thinking","text"]);
    assert.equal(replies()[0][0].signature,"opaque-one");
    assert.equal(replies()[0][1].text,"ORIGINAL [#3]");
    assert.match(wire(),/\[#3\] \[prev assistant: #2\] correction/);
    await next(host,user,"after second");
    assert.equal(replies()[1][0].data,"opaque-two");
    assert.equal(replies()[1][1].text,"NO-ID");
    assert.doesNotMatch(wire(),/prior signed assistant/);
    await next(host,user,"use tool");
    assert.equal(effects,1);
    assert.equal(f.requests.length,5);
    assert.equal(replies()[2][0].text,"UNSIGNED");
    assert.deepEqual(replies()[3].map(p=>p.type),["tool_use"]);
    assert.match(wire(),/\[#7\] \[prev assistant: #6\] use tool/);
    assert.match(wire(),/tool_result.*\[call #8\].*RECEIPT/);
    assert.match(wire(),/\[#5\] \[prev assistant: #4\] after second/);
    const reopenSessionFile = host.view().sessionFile;
    f.service.dispose();
    await host.dispose();
    const reopened = await f.start({...setup,reopenSessionFile});
    const fresh = install(f,config).service;
    const client = reopened.connect("user",["input.submit"]);
    await next(reopened,client,"replay");
    assert.equal(replies()[0][1].text,"ORIGINAL [#3]");
    assert.match(wire(),/\[#3\] \[prev assistant: #2\] correction/);
    await fresh.reduce("#2");
    await fresh.flush();
    await next(reopened,client,"withdraw");
    assert.doesNotMatch(wire(),/ORIGINAL|opaque-one|prev assistant: #2/);
    assert.match(wire(),/\[#5\] \[prev assistant: #4\]/);
    assert.match(wire(),/\[#2 omitted\]/);
    assert.doesNotMatch(JSON.stringify(replies()),/omitted|prev assistant|\[call #/);
    // #5 carried #4. After retiring that carrier #4 stays readable but its
    // address must not move forward and look like a new reply before #7.
    await fresh.reduce("#5");
    await fresh.flush();
    await next(reopened,client,"retire-carrier");
    assert.match(wire(),/\[#5 omitted\]/);
    assert.match(wire(),/NO-ID/);
    assert.match(wire(),/\[#7\] \[prev assistant: #6\] use tool/);
    assert.doesNotMatch(wire(),/prev assistant: #4/);
    assert.equal(effects,1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await f.close();
  }
});
