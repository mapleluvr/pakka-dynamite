import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamite, createDynamiteTools } from "../index.ts";
import { fixture, activate, smallConfig, raw, wireText } from "./helpers/pakka-fixture.mjs";

test("application preview uses this route's counter once per distinct material and never consumes the batch", async () => {
  const f = await fixture("preview-counter", (_p,n) => ({text: n === 1 ? "证据".repeat(400) : "done"}));
  let service;
  try {
    const host = await f.start();
    const ui = host.connect("ui", ["input.submit"]);
    for (let i = 0; i < 4; i++) {
      await ui.submit({key:"u"+i, text:"question"+i});
      await host.waitForIdle();
    }
    let model = "route-A";
    const {binding} = activate(host);
    const counted = [];
    service = createDynamite({...binding, readFrame(...args) {
      const frame = binding.readFrame(...args);
      return {...frame, model:{...frame.model,model}};
    }}, {
      config:{...smallConfig,protectedTail:{steps:1,tokens:1}},
      feedback:{countText(text,route) {
        counted.push([text, route.model]);
        if (route.model === "missing") throw Error("counter offline");
        return text.includes("证据") ? (route.model === "route-A" ? 1200 : 2000) : 10;
      }},
    });
    await service.submitCompression({id:"preview",tags:"#2",replacementText:"done"});
    async function preview() { return (await service.status({application:true})).application; }
    const first = await preview();
    assert.equal(first.estimatedNetTokens,1190);
    assert.equal(counted.filter(([text]) => text.includes("question3")).length,1);
    model = "route-B";
    const second = await preview();
    assert.equal(second.estimatedNetTokens,1990);
    assert.equal(first.artifactVersion,second.artifactVersion);
    model = "missing";
    const fallback = await preview();
    assert.ok(fallback.estimatedNetTokens > 100 && fallback.estimatedNetTokens < 220);
    assert.equal((await service.flush()).applied.blockCount,1);
    assert.equal((await preview()).estimatedNetTokens,0);
    assert.equal(f.requests.length,4);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("HTTP: custom plugin arguments leave only as a spent group; raw arguments remain searchable on reopen", async () => {
  const payload = "unique-graph-input-" + "data".repeat(8500);
  const f = await fixture("plugin-group", (_p, n) => {
    if (n === 1)
      return {
        tool: "graph_form",
        args: { recipe: { parts: [payload] } },
        usage: { prompt_tokens: 1000, completion_tokens: 8700, total_tokens: 9700 },
      };
    if (n === 2) return { tool: "ctx_reduce", args: { tags: "#2-3" } };
    return { text: "done" };
  });
  let service,
    executions = 0;
  const tools = [
    ...createDynamiteTools(() => service),
    {
      name: "graph_form",
      description: "compile",
      parameters: { type: "object", properties: { recipe: { type: "object" } }, required: ["recipe"] },
      execute: async (args) => {
        executions++;
        assert.equal(args.recipe.parts[0], payload);
        return "graph-id";
      },
    },
  ];
  const options = {
    config: { ...smallConfig, sidekick: true, threshold: { mode: "tokens", tokens: 1000 }, queueThresholdTokens: 1 },
    feedback: { trustUsage: () => true },
  };
  try {
    const host = await f.start({ tools });
    service = createDynamite(activate(host).binding, options);
    const user = host.connect("ui", ["input.submit"]);
    await user.submit({ key: "plugin", text: "compile" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    const immediate = wireText(f.requests[1]);
    assert.match(immediate, /args #2\/1 ~85\d\d tok.*assistant #2 output 8700 tok/);
    assert.doesNotMatch(immediate, /review group/);
    assert.ok(JSON.stringify(f.requests[2]).includes(payload));
    await user.submit({ key: "next", text: "continue" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    const check = () => {
      const req = f.requests.at(-1);
      assert.match(wireText(req), /completed tools #2.*graph_form.*#3/);
      assert.doesNotMatch(JSON.stringify(req), /unique-graph-input|graph-id|"call-1"/);
      assert.equal(executions, 1);
      const hit = service
        .search({ query: "unique-graph-input", mode: "exact" })
        .hits.find((h) => h.kind === "raw");
      assert.equal(hit.resident, false);
      assert.match(service.expand({ id: hit.id, version: hit.version }).text, /unique-graph-input/);
    };
    check();
    assert.ok((await raw(host)).includes(payload));
    const reopenSessionFile = host.view().sessionFile;
    service.dispose();
    await host.dispose();
    const next = await f.start({ reopenSessionFile, tools });
    service = createDynamite(activate(next).binding, options);
    await next.connect("ui", ["input.submit"]).submit({ key: "again", text: "continue" });
    await next.waitForIdle();
    assert.equal(next.view().phase, "ready", next.view().lastError);
    check();
  } finally {
    service?.dispose();
    await f.close();
  }
});

for (const raise of [false, true]) {
  test("HTTP: a user can change the target between notice and projection; raise=" + raise, async () => {
    const f = await fixture("target-" + raise, (_payload, n) => {
      const prompt_tokens = [1000, 10300, 10600, 10900, 11200][n - 1];
      const usage = { prompt_tokens, completion_tokens: 200, total_tokens: prompt_tokens + 200 };
      if (n === 2) return { tool: "ctx_reduce", args: { tags: "#3" }, usage };
      return n <= 4 ? { tool: "lookup", args: { id: n }, usage } : { text: "done", usage };
    });
    let service;
    const payload = "old-log " + "data".repeat(9000);
    try {
      const host = await f.start({
        tools: [
          ...createDynamiteTools(() => service),
          {
            name: "lookup", description: "lookup",
            parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
            execute: async ({ id }) => {
              // Simulate an external settings change after request 4, never an Agent capability.
              if (id === 4 && raise) service.configure({ threshold: { mode: "tokens", tokens: 16000 } });
              return id === 1 ? payload : "short";
            },
          },
        ],
      });
      service = createDynamite(activate(host).binding, {
        config: { ...smallConfig, sidekick: true, threshold: { mode: "tokens", tokens: 12300 } },
        feedback: { trustUsage: () => true },
      });
      await host.connect("ui", ["input.submit"]).submit({ key: "target", text: "inspect" });
      await host.waitForIdle();
      assert.equal(host.view().phase, "ready", host.view().lastError);
      assert.equal(f.requests.length, 5);
      const sent = f.requests.map(wireText);
      assert.deepEqual(sent.map(s => s.includes(payload)), [false, true, true, true, raise]);
      assert.deepEqual(sent.map(s => s.includes("higher target")), [false, false, false, true, raise]);
      const last = f.requests[4].messages.filter(m => m.role === "tool");
      assert.doesNotMatch(last.at(-1).content, /higher target/);
      if (raise) assert.equal(last.at(-2).content, f.requests[3].messages.filter(m => m.role === "tool").at(-1).content);
      const receipt = f.requests[3].messages.filter(m => m.role === "tool").at(-1).content;
      assert.match(receipt, /review target:.*12300.*ready.*higher target.*short/);
      assert.doesNotMatch(receipt, /minimum|ctx_reduce/);
      assert.equal(service.config().threshold.tokens, raise ? 16000 : 12300);
      assert.doesNotMatch(await raw(host), /higher target/);
    } finally {
      service?.dispose();
      await f.close();
    }
  });
}

for (const pressure of [false, true])
  test("HTTP: one older eligible suggestion on a short receipt; pressure=" + pressure, async () => {
    const f = await fixture("old-feedback-" + pressure, (_payload, n) => {
      const prompt_tokens = [1000, 10200, pressure ? 19000 : 10500, 10900][n - 1];
      const usage = { prompt_tokens, completion_tokens: 200, total_tokens: prompt_tokens + 200 };
      return n <= 3 ? { tool: "lookup", args: { id: n }, usage } : { text: "ok", usage };
    });
    let service;
    try {
      const host = await f.start({
        tools: [
          ...createDynamiteTools(() => service),
          {
            name: "lookup",
            description: "lookup",
            parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
            execute: async (args) => (args.id === 1 ? "data".repeat(9000) : "short"),
          },
        ],
      });
      service = createDynamite(activate(host).binding, {
        config: { ...smallConfig, sidekick: true, threshold: { mode: "tokens", tokens: 15000 } },
      });
      await host.connect("ui", ["input.submit"]).submit({ key: "later", text: "inspect" });
      await host.waitForIdle();
      assert.equal(host.view().phase, "ready", host.view().lastError);
      assert.equal(f.requests.length, 4);
      const results = f.requests.map((r) =>
        r.messages.filter((m) => m.role === "tool").map((m) => m.content),
      );
      assert.doesNotMatch(results[1][0].slice(0, 250), /review #/);
      assert.doesNotMatch(results[2].join("").slice(0, 250), /review #/);
      assert.match(results[3].at(-1), /review #3:.*ctx_reduce/);
      if (pressure)
        assert.match(results[3].at(-1), /pressure; now ~19\d{3} \/ 15000; scheduled 0; minimum 4\d{3}/);
      else assert.match(results[3].at(-1), /gentle/);
      assert.equal((results[3].join("").match(/\[review /g) ?? []).length, 1);
      assert.doesNotMatch(await raw(host), /review #3/);
    } finally {
      service?.dispose();
      await f.close();
    }
  });

test("HTTP: reopen preserves old review, sizes and silence while only new results use current preferences", async () => {
  const f = await fixture("durable-feedback", (_request, n) =>
    [1, 2, 3, 5].includes(n) ? { tool: "lookup", args: { id: n } } : { text: "ok" });
  const tools = [{
    name: "lookup", description: "lookup",
    parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    execute: async ({ id }) => id === 1 || id === 5 ? "data".repeat(9000) : "short",
  }];
  const receipts = () => f.requests.at(-1).messages.filter(m => m.role === "tool").map(m => m.content);
  const turn = async (host, key) => {
    await host.connect("ui", ["input.submit"]).submit({ key, text: "inspect" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
  };
  let service;
  try {
    const host = await f.start({ tools });
    const config = { ...smallConfig, sidekick: true, threshold: { mode: "tokens", tokens: 40000 },
      protectedTail: { steps: 2, tokens: 1 } };
    service = createDynamite(activate(host).binding, { config });
    await turn(host, "inspect");
    const first = receipts();
    assert.match(first[0], /text ~9000 tok/);
    assert.match(first.at(-1), /review #3/);
    const reopenSessionFile = host.view().sessionFile;
    service.dispose();
    await host.dispose();
    const next = await f.start({ tools, reopenSessionFile });
    service = createDynamite(activate(next).binding, {
      config: { ...config, sidekick: false }, feedback: { showTokenHints: false },
    });
    await turn(next, "continue");
    const later = receipts();
    assert.equal(later.length, 4);
    assert.deepEqual(later.slice(0, 3).map(s => s.slice(0, 256)), first.map(s => s.slice(0, 256)));
    assert.ok(first.every((s, i) => s === later[i]));
    assert.doesNotMatch(later[3], /text ~|review /);
    assert.doesNotMatch(await raw(next), /text ~9000 tok|review #3/);
  } finally {
    service?.dispose();
    await f.close();
  }
});

test("HTTP: per-result weight, delayed growth and one low-cost reduce go only into the intended places", async () => {
  const f = await fixture("step-feedback", (_payload, n) => {
    const prompt_tokens = [1000, 10200, 10500, 10700][n - 1];
    const usage = { prompt_tokens, completion_tokens: 200, total_tokens: prompt_tokens + 200 };
    if (n <= 2) return { tool: "lookup", args: { id: n }, usage };
    if (n === 3) return { tool: "ctx_reduce", args: { tags: "#3,3" }, usage };
    return { text: "ok", usage };
  });
  let service, route;
  try {
    const host = await f.start({
      tools: [
        ...createDynamiteTools(() => service),
        {
          name: "lookup",
          description: "lookup",
          parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
          execute: async (args) => (args.id === 1 ? "data".repeat(9000) : "short"),
        },
      ],
    });
    const { binding } = activate(host);
    service = createDynamite(binding, {
      config: { ...smallConfig, sidekick: true, protectedTail: { steps: 10, tokens: 1 } },
      feedback: {
        trustUsage: () => true,
        countText: (_text, active) => {
          route = active;
        },
      },
    });
    const user = host.connect("ui", ["input.submit"]);
    await user.submit({ key: "feedback", text: "inspect" });
    await host.waitForIdle();
    assert.equal(host.view().phase, "ready", host.view().lastError);
    assert.equal(f.requests.length, 4);
    assert.equal(route?.model, "main-local");
    assert.deepEqual(Object.keys(route).sort(), ["key", "model", "provider"]);
    const [, b, c, d] = f.requests.map(wireText);
    assert.match(b, /\[#3\] \[call #2\] \[text ~9000 tok\]/);
    assert.doesNotMatch(b, /review #3/);
    assert.doesNotMatch(b, /step #/);
    assert.match(c, /step #2 \+9200 tok; output 200; results #3 ~9000/);
    assert.match(d, /queued 1 item\(s\): #3.*protected/);
    assert.doesNotMatch(d, /review #3/);
    assert.equal(f.requests[2].messages.filter((m) => m.role === "tool").length, 2);
    const before = binding.readFrame().artifacts.records.filter((r) => r.type === "reduce").length;
    assert.equal(before, 1);
    assert.equal((await service.reduce("#3")).accepted.length, 0);
    assert.equal(binding.readFrame().artifacts.records.filter((r) => r.type === "reduce").length, before);
    assert.doesNotMatch(await raw(host), /text ~9000 tok|step #2|review #3/);
  } finally {
    service?.dispose();
    await f.close();
  }
});
