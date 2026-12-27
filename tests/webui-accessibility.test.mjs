import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { decodeValue } from "@pakka/protocol/extensions";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { validateDynamiteConfig, validateHistorianConfiguration } from "../src/settings.ts";
import { saveSchema } from "../src/webui/contract.ts";
import { diffSettings } from "../src/webui/client.ts";
import { inspectPolicy, readPolicyInputs } from "../src/webui/policyFields.ts";

const history = { modelKey: "local/model", maxCalls: 4, maxAttempts: 16 };
const config = { ...DEFAULT_CONFIG, forceThresholdPercentage: 90 };
const loader = registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { DynamitePolicyEditor } = await import("../src/webui/DynamitePolicyEditor.tsx");
loader.deregister();

function render(policy) {
  const work = {
    draft: policy.config, history: policy.history, policy, editable: true,
    view: { config, history, canConfigure: true, models: [], version: 1 },
  };
  return renderToStaticMarkup(createElement(DynamitePolicyEditor, { work }));
}

test("the policy editor names and describes all twelve numbers and the summary instructions", () => {
  const html = render(inspectPolicy(config, history, {}));
  const fields = html.match(/<(?:input|textarea)\b[^>]*>/g).filter(tag =>
    !/type="(?:search|checkbox|hidden|button)"/.test(tag));
  assert.equal(fields.length, 13);
  // Astryx also hides the description when its label is visually hidden.
  const visible = [...html.matchAll(/<p class="dyn-field-desc">([^<]+)<\/p>/g)].map(m => m[1]).join(" ");
  assert.match(visible, /80\.001–99\.999%/);
  assert.match(visible, /0\.0001–80%/);
  assert.match(visible, /16384/);
  for (const field of fields) {
    const id = field.match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id && html.includes(`for="${id}"`), field);
    const refs = field.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(refs && refs.split(" ").every(ref => html.includes(`id="${ref}"`)), field);
  }
});

test("invalid text survives a draft round trip and is described at the control, not previewed as the old value", () => {
  const inputs = {
    forceThresholdPercentage: "80", threshold: "81", "protectedTail.steps": "2.5",
    "protectedTail.tokens": "", queueThresholdTokens: "0", compressionWindowTokens: "-1",
    compressionMaxWindowTokens: "1.2", compressionMaxOutputTokens: " ",
    compressionContextSteps: "9007199254740992", compressionAttemptsPerModel: "129",
    compressionInstructions: " ", "history.maxCalls": "33", "history.maxAttempts": "0",
  };
  const restored = readPolicyInputs(JSON.parse(JSON.stringify({ ...inputs, pending: {}, enabled: "false" })));
  assert.deepEqual(restored, inputs);
  const result = inspectPolicy(config, history, restored);
  assert.deepEqual(result.invalid.toSorted(), Object.keys(inputs).sort());
  const html = render(result);
  assert.equal(html.match(/aria-invalid="true"/g)?.length, 13);
  for (const key of result.invalid) {
    const field = result.props(key);
    assert.equal(field.value, inputs[key]);
    assert.ok(field.status?.message && html.includes(field.status.message), key);
  }
  const rows = diffSettings(config, history, result.config, result.history, result.invalid);
  assert.equal(rows.length, 12, "protected tail is a single diff");
  assert.ok(rows.every(row => row.after === "待修正"));
});

test("window and historian constraints follow both operands; correction never increases another budget", () => {
  const edits = { compressionWindowTokens: "70000", "history.maxCalls": "20" };
  const result = inspectPolicy(config, history, edits);
  assert.deepEqual(result.invalid, ["compressionMaxWindowTokens", "history.maxAttempts"]);
  assert.equal(result.history.maxAttempts, 16);
  const fixed = inspectPolicy(config, history, { ...edits, compressionMaxWindowTokens: "70000", "history.maxAttempts": "20" });
  assert.deepEqual(fixed.invalid, []);
  assert.equal(fixed.config.compressionMaxWindowTokens, 70000);
  assert.equal(fixed.history.maxAttempts, 20);
  assert.equal(history.maxCalls, 4);
  const inactive = inspectPolicy({ ...config, forceThresholdPercentage: null }, null,
    { forceThresholdPercentage: "9", "history.maxCalls": "111" });
  assert.deepEqual(inactive.invalid, []);
  assert.equal(inactive.config.forceThresholdPercentage, null);
  assert.equal(inactive.history, null);
});

test("decimal and integer boundaries match the public save schema and domain validators", () => {
  for (const pct of ["80.001", "99.999"]) {
    const result = inspectPolicy(config, history, {
      forceThresholdPercentage: pct, threshold: "0.0001", "protectedTail.steps": "2",
      compressionContextSteps: "0", compressionMaxOutputTokens: "0", compressionAttemptsPerModel: "128",
      "history.maxCalls": "32", "history.maxAttempts": "32",
    });
    assert.deepEqual(result.invalid, []);
    const input = decodeValue(saveSchema, { config: result.config, history: result.history, expectedVersion: 1 });
    assert.equal(validateDynamiteConfig(input.config).forceThresholdPercentage, Number(pct));
    assert.equal(validateHistorianConfiguration(input.history).maxCalls, 32);
  }
  assert.deepEqual(inspectPolicy(config, history, { threshold: "0.00001", forceThresholdPercentage: "99.9999" }).invalid,
    ["forceThresholdPercentage", "threshold"]);
  const tokens = { ...config, threshold: { mode: "tokens", tokens: 30000 } };
  assert.deepEqual(inspectPolicy(tokens, null, { threshold: "1.1" }).invalid, ["threshold"]);
  assert.equal(inspectPolicy(tokens, null, { threshold: "1" }).config.threshold.tokens, 1);
  for (const text of ["a".repeat(16385), "字".repeat(12000)]) {
    assert.deepEqual(inspectPolicy(config, null, { compressionInstructions: text }).invalid, ["compressionInstructions"]);
  }
});
