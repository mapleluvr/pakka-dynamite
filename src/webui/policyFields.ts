import type { DynamiteConfig } from "../config.ts";
import type { HistorianConfiguration } from "../settings.ts";
import { instructionLimit, policyRanges as ranges } from "./contract.ts";

const labels = {
  forceThresholdPercentage: "Force-Compact 百分比",
  threshold: "水位线数值",
  "protectedTail.steps": "保护步数",
  "protectedTail.tokens": "保护 tokens",
  compressionWindowTokens: "目标窗口",
  compressionMaxWindowTokens: "单窗上限",
  compressionMaxOutputTokens: "输出上限",
  queueThresholdTokens: "队列阈值",
  compressionContextSteps: "前文步数",
  compressionAttemptsPerModel: "最大尝试",
  compressionInstructions: "压缩补充指令",
  "history.maxCalls": "单批调用",
  "history.maxAttempts": "总尝试上限",
};
export type PolicyKey = keyof typeof labels;
export type PolicyInputs = Partial<Record<PolicyKey, string>>;
type Field = { value: string; description: string; error?: string };
type Range = (typeof ranges)[keyof typeof ranges];

// Only accept editable text, never extra configuration or request properties.
export function readPolicyInputs(raw: unknown): PolicyInputs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([key, value]) =>
    Object.hasOwn(labels, key) && typeof value === "string"));
}

/** Keep intermediate text separate from the typed draft, including across a tab switch. */
export function inspectPolicy(base: DynamiteConfig, book: HistorianConfiguration | null, inputs: PolicyInputs) {
  const fields: Partial<Record<PolicyKey, Field>> = {};
  function number(key: PolicyKey, initial: number, range: Range = ranges.positive) {
    const { minimum, maximum, type } = range;
    const integer = type === "integer";
    const value = inputs[key] ?? String(initial);
    const description = !integer ? `${minimum}–${maximum}%`
      : maximum === Number.MAX_SAFE_INTEGER ? `整数 ≥ ${minimum}` : `整数 ${minimum}–${maximum}`;
    const field: Field = fields[key] = { value, description };
    const text = value.trim();
    const n = Number(text);
    const valid = integer ? /^\d+$/.test(text) && Number.isSafeInteger(n)
      : /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text);
    if (valid && n >= minimum && n <= maximum) return n;
    field.error = n > Number.MAX_SAFE_INTEGER ? "数值超出安全范围"
      : !text ? "请填写数值" : integer && !valid ? "请输入整数" : `请输入${description}`;
    return initial;
  }

  const config = { ...base };
  if (base.forceThresholdPercentage !== null) {
    config.forceThresholdPercentage = number("forceThresholdPercentage", base.forceThresholdPercentage, ranges.force);
  }
  config.threshold = base.threshold.mode === "percentage"
    ? { mode: "percentage", percentage: number("threshold", base.threshold.percentage, ranges.percentage) }
    : { mode: "tokens", tokens: number("threshold", base.threshold.tokens) };
  config.protectedTail = {
    steps: number("protectedTail.steps", base.protectedTail.steps, ranges.steps),
    tokens: number("protectedTail.tokens", base.protectedTail.tokens),
  };
  config.compressionWindowTokens = number("compressionWindowTokens", base.compressionWindowTokens);
  config.compressionMaxWindowTokens = number("compressionMaxWindowTokens", base.compressionMaxWindowTokens);
  if (!fields.compressionWindowTokens?.error && config.compressionMaxWindowTokens < config.compressionWindowTokens) {
    fields.compressionMaxWindowTokens!.error ??= "不能低于目标窗口";
  }
  config.compressionMaxOutputTokens = number("compressionMaxOutputTokens", base.compressionMaxOutputTokens, ranges.nonNegative);
  config.queueThresholdTokens = number("queueThresholdTokens", base.queueThresholdTokens);
  config.compressionContextSteps = number("compressionContextSteps", base.compressionContextSteps, ranges.nonNegative);
  config.compressionAttemptsPerModel = number("compressionAttemptsPerModel", base.compressionAttemptsPerModel, ranges.attempts);
  const value = inputs.compressionInstructions ?? base.compressionInstructions;
  const instructions: Field = fields.compressionInstructions = {
    value, description: `必填，最多 ${instructionLimit} 个字符（按 UTF-16 计）`,
  };
  config.compressionInstructions = value;
  if (!value.trim()) instructions.error = "请填写压缩补充指令";
  else if (value.length > instructionLimit) instructions.error = `请缩短至 ${instructionLimit} 个字符以内`;
  else if (new TextEncoder().encode(JSON.stringify(config)).length > 32768)
    instructions.error = "请缩短指令，整份配置上限为 32 KiB";

  const history = book && {
    ...book,
    maxCalls: number("history.maxCalls", book.maxCalls, ranges.calls),
    maxAttempts: number("history.maxAttempts", book.maxAttempts),
  };
  if (history && !fields["history.maxCalls"]?.error && history.maxAttempts < history.maxCalls) {
    fields["history.maxAttempts"]!.error ??= "不能低于单批调用";
  }

  const invalid = (Object.keys(labels) as PolicyKey[]).filter(key => fields[key]?.error);
  function props(key: PolicyKey) {
    const { value, description, error } = fields[key]!;
    return {
      label: labels[key], value, description,
      status: error ? { type: "error" as const, message: error } : undefined,
    };
  }
  return { config, history, props, invalid, names: invalid.map(key => labels[key]) };
}
