import type { AgentRef } from "@pakka/protocol";
import type { Schema } from "@pakka/protocol/extensions";

export function sameTarget(a: AgentRef, b: AgentRef) {
  return a.sessionId === b.sessionId && a.conversationId === b.conversationId &&
    a.key === b.key && a.profile === b.profile && a.incarnation === b.incarnation;
}

export const str = (maxLength = 256): Schema => ({ type: "string", maxLength });
export const num = (
  maximum = Number.MAX_SAFE_INTEGER,
  minimum = 0,
): Schema => ({ type: "number", minimum, maximum });
export const integer = (
  maximum = Number.MAX_SAFE_INTEGER,
  minimum = 0,
): Schema => ({ type: "integer", minimum, maximum });
export const bool: Schema = { type: "boolean" };
export const nullable = (schema: Schema): Schema => ({
  anyOf: [{ type: "null" }, schema],
});
export const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: "object", properties, required });
const array = (items: Schema, maxItems = 256): Schema => ({
  type: "array",
  items,
  maxItems,
});
export const empty = object({});
export const viewInput = object({ modelQuery: str(256) }, []);
export const targetSchema = object({
  key: str(),
  sessionId: str(),
  conversationId: str(),
  incarnation: str(),
  profile: str(),
});
const configFields = {
  enabled: bool,
  autoCompress: bool,
  applicationMode: { enum: ["automatic", "agent"] } as Schema,
  forceThresholdPercentage: nullable(num(99.999, 80.001)),
  sidekick: bool,
  threshold: {
    anyOf: [
      object({ mode: { enum: ["percentage"] }, percentage: num(80, 0.0001) }),
      object({
        mode: { enum: ["tokens"] },
        tokens: integer(Number.MAX_SAFE_INTEGER, 1),
      }),
    ],
  } as Schema,
  protectedTail: object({
    steps: integer(Number.MAX_SAFE_INTEGER, 2),
    tokens: integer(Number.MAX_SAFE_INTEGER, 1),
  }),
  queueThresholdTokens: integer(Number.MAX_SAFE_INTEGER, 1),
  compressionWindowTokens: integer(Number.MAX_SAFE_INTEGER, 1),
  compressionMaxWindowTokens: integer(Number.MAX_SAFE_INTEGER, 1),
  compressionMaxOutputTokens: integer(),
  compressionFormat: { enum: ["text", "tool"] } as Schema,
  compressionInstructions: str(16384),
  compressionContextSteps: integer(),
  compressionAttemptsPerModel: integer(128, 1),
  compressionFallbackModels: array(str(), 16),
  compressionFallbackToSessionModel: bool,
  compressionThinkingLevel: {
    enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  } as Schema,
  compressionModel: str(),
};
export const configSchema = object(
  configFields,
  Object.keys(configFields).filter(
    (key) => !["compressionThinkingLevel", "compressionModel"].includes(key),
  ),
);
export const historyConfigSchema = nullable(
  object({
    modelKey: str(),
    maxCalls: integer(32, 1),
    maxAttempts: integer(Number.MAX_SAFE_INTEGER, 1),
  }),
);
export const saveSchema = object({
  expectedVersion: integer(),
  config: configSchema,
  history: historyConfigSchema,
});
const settingsFields = {
  version: integer(),
  config: configSchema,
  history: historyConfigSchema,
};
export const receiptSchema = object({
  ...settingsFields,
  requestId: str(),
  actorId: str(),
  target: object({ sessionId: str(), conversationId: str() }),
});
export const saveResultSchema: Schema = {
  anyOf: [
    object({ kind: { enum: ["saved"] }, receipt: receiptSchema }),
    object({
      kind: { enum: ["rejected"] },
      code: { enum: ["invalid", "identity", "conflict"] },
      message: str(1024),
    }),
  ],
};
export const receiptInput = object({ requestId: str() });
const otherActions = [
  "compress", "cancel", "recover", "history-enable", "history-pause", "history-disable",
] as const;
export const actionKinds = ["flush", ...otherActions] as const;
export type ActionKind = (typeof actionKinds)[number];
export const actionInput = object({ kind: { enum: actionKinds } });

const candidates = object({
  backgroundCount: integer(), activeCount: integer(), pairCount: integer(), reduceCount: integer(),
});
const counts = { blockCount: integer(), pairCount: integer(), reduceCount: integer() };
const application = object({
  artifactVersion: str(),
  candidates,
  eligible: object(counts),
  estimatedNetTokens: num(Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER),
});
export const actionResultSchema: Schema = {
  anyOf: [
    object({ target: targetSchema, kind: { enum: otherActions } }),
    object({
      target: targetSchema,
      kind: { enum: ["flush"] },
      flush: object({
        ok: bool,
        message: str(4096),
        artifactVersion: str(),
        applied: object({ ...counts, blockIds: array(integer(), 128) }),
        remaining: candidates,
      }, ["ok", "message"]),
    }),
  ],
};
const modelSchema = object(
  {
    key: str(),
    name: str(1024),
    available: bool,
    contextWindow: integer(),
    maxOutputTokens: integer(),
    thinkingLevels: array(str(), 16),
  },
  ["key", "name", "available", "contextWindow", "maxOutputTokens"],
);
const statusSchema = object(
  {
    application,
    occupancy: object({
      tokens: num(),
      percent: num(1000000),
      contextWindow: num(),
    }),
    blocks: object({ count: integer(), throughStep: integer() }),
    queue: object({ count: integer(), tokens: num() }),
    compression: { enum: ["idle", "in flight"] },
    lastRun: object(
      {
        outcome: str(),
        stepRange: str(),
        input: num(),
        output: num(),
        usageStatus: str(),
      },
      ["outcome", "input", "output"],
    ),
    lastFailure: str(16384),
  },
  ["blocks", "queue", "compression"],
);
const historianSchema = object({
  mode: { enum: ["disabled", "enabled", "paused"] },
  afterVersion: integer(),
  through: nullable(integer()),
  active: nullable(str()),
  running: bool,
  lastError: nullable(str(16384)),
});
export const viewSchema = object({
  ...settingsFields,
  target: targetSchema,
  canConfigure: bool,
  available: bool,
  models: array(modelSchema, 128),
  modelsTruncated: bool,
  execution: nullable(
    object(
      { mode: { enum: ["independent", "conversation"] }, maxCalls: integer() },
      ["mode"],
    ),
  ),
  status: nullable(statusSchema),
  interruption: nullable(object({
    inputId: str(),
    entryId: str(),
    status: { enum: ["blocked", "failed"] },
    reason: { enum: ["capacity-exceeded", "capacity-unknown", "unspecified"] },
  })),
  historian: nullable(historianSchema),
  error: nullable(str(16384)),
});
