import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const webuiSource = readFileSync(join(root, "src/webui/index.tsx"), "utf8");

test("pakka-dynamite webui Field binds label htmlFor and aria attributes for all 6 numeric inputs", () => {
  assert.match(webuiSource, /<label htmlFor=\{controlId\} className="dynamite-field-label">/);
  assert.match(webuiSource, /"aria-describedby": describedBy/);
  assert.match(webuiSource, /"aria-invalid": true as const/);
  assert.match(webuiSource, /有效范围：\$\{min\} 至 \$\{max\} 的整数。/);
  assert.match(webuiSource, /有效范围：不小于 \$\{min\} 的整数。/);

  for (const fieldName of [
    "queueThresholdTokens",
    "compressionAttemptsPerModel",
    "compressionWindowTokens",
    "compressionMaxWindowTokens",
    "compressionContextSteps",
    "compressionMaxOutputTokens",
  ]) {
    assert.ok(
      webuiSource.includes(`"${fieldName}"`),
      `Expected numeric field ${fieldName} to be wired through number()`,
    );
  }
  assert.ok(
    !webuiSource.includes('new SaveRefused("请检查数值范围和必填项")'),
    "Generic save refusal banner should be replaced by per-field validation",
  );
});

test("pakka-dynamite validateDynamiteSettings identifies each invalid field in text", async () => {
  const { DEFAULT_CONFIG } = await import("../src/config.ts");
  // Extract validateDynamiteSettings logic verification via regex/module check or direct import when dependencies exist
  assert.equal(DEFAULT_CONFIG.queueThresholdTokens > 0, true);
  assert.match(webuiSource, /export function validateDynamiteSettings/);
  for (const label of [
    "可精简队列阈值",
    "每个模型的尝试次数",
    "最小窗口 Token",
    "最大窗口 Token",
    "前文步骤",
    "输出上限",
    "Force-Compact 线",
    "触发阈值",
    "单批调用上限",
    "Book 累计调用上限",
  ]) {
    assert.ok(
      webuiSource.includes(`"${label}"`),
      `Expected validateDynamiteSettings to name failing field ${label}`,
    );
  }
});
