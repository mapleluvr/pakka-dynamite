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
) => ({ type: "number", minimum, maximum } as const);
export const integer = (
  maximum = Number.MAX_SAFE_INTEGER,
  minimum = 0,
) => ({ type: "integer", minimum, maximum } as const);
export const bool: Schema = { type: "boolean" };
export const nullable = (schema: Schema): Schema => ({
  anyOf: [{ type: "null" }, schema],
});
export const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: "object", properties, required });
export const array = (items: Schema, maxItems = 256): Schema => ({
  type: "array",
  items,
  maxItems,
});
export const empty = object({});
export const viewInput = object({ modelQuery: str(256) }, []);
export const conversationsInput = object({ query: str(256) }, []);
export const pageInput = object(
  { offset: integer(), limit: integer(128, 1) },
  [],
);
export const targetSchema = object({
  key: str(),
  sessionId: str(),
  conversationId: str(),
  incarnation: str(),
  profile: str(),
});
export const modeEnum: Schema = { enum: ["only-force-push", "automatic"] };
// The editor describes and checks the exact ranges accepted on the wire.
export const policyRanges = {
  force: num(99.999, 80.001),
  percentage: num(80, 0.0001),
  steps: integer(Number.MAX_SAFE_INTEGER, 2),
  positive: integer(Number.MAX_SAFE_INTEGER, 1),
  nonNegative: integer(),
  attempts: integer(128, 1),
  calls: integer(32, 1),
};
export const instructionLimit = 16384;
const thresholdSchema: Schema = {
  anyOf: [
    object({ mode: { enum: ["percentage"] }, percentage: policyRanges.percentage }),
    object({
      mode: { enum: ["tokens"] },
      tokens: policyRanges.positive,
    }),
  ],
};
const configFields = {
  enabled: bool,
  autoCompress: bool,
  applicationMode: modeEnum,
  forceThresholdPercentage: nullable(policyRanges.force),
  sidekick: bool,
  threshold: thresholdSchema,
  protectedTail: object({
    steps: policyRanges.steps,
    tokens: policyRanges.positive,
  }),
  queueThresholdTokens: policyRanges.positive,
  compressionWindowTokens: policyRanges.positive,
  compressionMaxWindowTokens: policyRanges.positive,
  compressionMaxOutputTokens: policyRanges.nonNegative,
  compressionFormat: { enum: ["text", "tool"] } as Schema,
  compressionInstructions: str(instructionLimit),
  compressionContextSteps: policyRanges.nonNegative,
  compressionAttemptsPerModel: policyRanges.attempts,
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
    maxCalls: policyRanges.calls,
    maxAttempts: policyRanges.positive,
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
const occupancySchema = object({
  tokens: num(),
  percent: num(1000000),
  contextWindow: num(),
});
const statusSchema = object(
  {
    application,
    occupancy: occupancySchema,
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

export const conversationsSchema = object({
  items: array(
    object({
      ref: targetSchema,
      name: str(512),
      archived: bool,
      available: bool,
      summary: nullable(
        object({
          applicationMode: modeEnum,
          autoCompress: bool,
          forceThresholdPercentage: nullable(num(100)),
          occupancyPercent: nullable(num(1000000)),
          occupancyTokens: nullable(num()),
          contextWindow: nullable(num()),
          queueCount: integer(),
          committedBlocks: integer(),
          compression: { enum: ["idle", "in flight"] },
          bookMode: nullable({ enum: ["disabled", "enabled", "paused"] }),
        }),
      ),
    }),
    128,
  ),
  truncated: bool,
});

const sidekickNoticeSchema = nullable(
  object({
    id: str(),
    kind: { enum: ["threshold", "settled"] },
    signature: str(),
    text: str(4096),
    taskComplete: bool,
    delivery: { enum: ["pending", "unknown", "delivered"] },
  }),
);
const sourceStatusEnum: Schema = { enum: ["current", "stale"] };

export const projectionSchema = object({
  target: targetSchema,
  available: bool,
  applicationMode: modeEnum,
  autoCompress: bool,
  enabled: bool,
  forceThresholdPercentage: nullable(num(100)),
  threshold: thresholdSchema,
  occupancy: nullable(occupancySchema),
  requestEstimate: num(),
  forceLimitTokens: nullable(num()),
  forceOver: bool,
  compression: { enum: ["idle", "in flight"] },
  blocks: object({
    committedCount: integer(),
    committedIds: array(integer(), 128),
    candidateCount: integer(),
    candidateIds: array(integer(), 128),
    throughStep: integer(),
  }),
  queue: object({
    count: integer(),
    tokens: num(),
    thresholdTokens: integer(),
    reduceCount: integer(),
    changeCount: integer(),
  }),
  protectedTail: object({
    steps: integer(),
    tokens: integer(),
    entryCount: integer(),
  }),
  totalEntries: integer(),
  totalSpans: integer(),
  offset: integer(),
  nextOffset: nullable(integer()),
  spans: array(
    object({
      id: str(128),
      kind: {
        enum: [
          "p1",
          "raw",
          "reduced",
          "queued-compress",
          "queued-reduce",
          "residual-pending",
          "raw-blocked",
          "protected",
          "boundary",
        ],
      },
      fromOrdinal: nullable(integer()),
      toOrdinal: nullable(integer()),
      entryCount: integer(),
      entryIds: array(str(), 64),
      entryIdsTruncated: bool,
      blockId: nullable(integer()),
      changeId: nullable(str()),
      resident: bool,
      residentTokens: num(),
      rawTokens: num(),
      projectedTokens: nullable(num()),
      sourceStatus: nullable(sourceStatusEnum),
      docId: nullable(str(512)),
      docVersion: nullable(str(128)),
      preview: str(512),
    }),
    128,
  ),
  lastTrigger: nullable(
    object({
      cause: str(64),
      appliedBlockIds: array(integer(), 64),
      tokensBefore: num(),
    }),
  ),
  sidekick: object({
    enabled: bool,
    hasMaterialState: bool,
    hasDelivery: bool,
    threshold: sidekickNoticeSchema,
    settled: sidekickNoticeSchema,
  }),
});

export const changesSchema = object({
  applicationMode: modeEnum,
  ctxCompressEnabled: bool,
  compressions: array(
    object({
      id: str(),
      blockId: integer(),
      state: { enum: ["queued", "applied", "conflict", "superseded"] },
      sourceEntryIds: array(str(), 64),
      sourceCount: integer(),
      sourceTruncated: bool,
      residualEntryIds: array(str(), 64),
      residualCount: integer(),
      fromOrdinal: nullable(integer()),
      toOrdinal: nullable(integer()),
      reason: nullable(str(2048)),
      replacementPreview: str(512),
      estimatedSourceTokens: num(),
      estimatedReplacementTokens: num(),
      applicable: bool,
    }),
    128,
  ),
  reduces: array(
    object({
      kind: { enum: ["message", "block"] },
      label: str(256),
      entryId: nullable(str()),
      blockId: nullable(integer()),
      ordinal: nullable(integer()),
      tokens: num(),
      countable: bool,
      reason: nullable(str(2048)),
      source: nullable({ enum: ["user", "model"] }),
    }),
    128,
  ),
  backgroundCandidates: array(
    object({
      blockId: integer(),
      fromOrdinal: nullable(integer()),
      toOrdinal: nullable(integer()),
      sourceCount: integer(),
      sourceEntryIds: array(str(), 64),
      sourceTruncated: bool,
      rawTokens: num(),
      summaryTokens: num(),
      sourceStatus: sourceStatusEnum,
      preview: str(512),
      applyPolicy: modeEnum,
    }),
    64,
  ),
});

export const searchInput = object(
  {
    query: str(1024),
    mode: { enum: ["lexical", "exact"] },
    limit: integer(50, 1),
    maxChars: integer(24000, 1),
    cursor: str(4096),
    includeResident: bool,
  },
  ["query"],
);

export const searchResultSchema = object({
  indexComplete: bool,
  scanComplete: bool,
  nextCursor: nullable(str(4096)),
  sourceGroups: array(
    object({
      entryId: str(),
      docId: str(512),
      version: str(128),
      ordinal: nullable(integer()),
      role: nullable(str(64)),
      resident: bool,
      reduced: bool,
      coveredByBlockId: nullable(integer()),
      sourceStatus: sourceStatusEnum,
      hits: array(
        object({
          excerpt: str(2048),
          offset: integer(),
          end: integer(),
          length: integer(),
        }),
        16,
      ),
    }),
    50,
  ),
  derivedNav: array(
    object({
      id: str(512),
      version: str(128),
      kind: { enum: ["p1", "p2", "p3", "p4", "book"] },
      resident: bool,
      sourceStatus: sourceStatusEnum,
      sourceEntryIds: array(str(), 32),
      sourceRefs: array(
        object({ entryId: str(), id: str(512), version: str(128) }),
        16,
      ),
      excerpt: str(2048),
      offset: integer(),
      end: integer(),
    }),
    32,
  ),
});

export const expandInput = object(
  {
    id: str(512),
    version: str(128),
    offset: integer(),
    limit: integer(16000, 1),
  },
  ["id", "version"],
);

export const expandResultSchema = object({
  id: str(512),
  version: str(128),
  kind: { enum: ["raw", "p1", "p2", "p3", "p4", "book"] },
  resident: bool,
  reduced: bool,
  coveredByBlockId: nullable(integer()),
  sourceStatus: sourceStatusEnum,
  text: str(32768),
  offset: integer(),
  nextOffset: nullable(integer()),
  totalLength: integer(),
});

const sourceNoteSchema = object({
  text: str(2048),
  sourceEntryIds: array(str(), 256),
});
const localGraphSchema = object({
  id: str(64),
  title: str(256),
  nodes: array(
    object({
      id: str(64),
      label: str(512),
      sourceEntryIds: array(str(), 256),
    }),
    128,
  ),
  edges: array(
    object({
      from: str(64),
      to: str(64),
      label: str(512),
      sourceEntryIds: array(str(), 256),
    }),
    256,
  ),
  annotations: array(
    object({
      nodeIds: array(str(64), 128),
      text: str(4096),
      sourceEntryIds: array(str(), 256),
    }),
    128,
  ),
});
export const artifactsResultSchema = object({
  total: integer(),
  offset: integer(),
  nextOffset: nullable(integer()),
  items: array(
    object({
      blockId: integer(),
      runId: str(),
      committed: bool,
      resident: bool,
      retired: bool,
      isAgentChange: bool,
      fromOrdinal: nullable(integer()),
      toOrdinal: nullable(integer()),
      sourceCount: integer(),
      sourceEntryIds: array(str(), 64),
      sourceTruncated: bool,
      sourceStatus: sourceStatusEnum,
      summaryTokens: num(),
      rawTokens: num(),
      p1Preview: str(1024),
      docId: str(512),
      docVersion: nullable(str(128)),
      artifacts: nullable(
        object({
          schemaVersion: integer(),
          toolCallId: str(),
          graphs: array(localGraphSchema, 8),
          clues: array(sourceNoteSchema, 32),
          unresolved: array(sourceNoteSchema, 64),
        }),
      ),
    }),
    32,
  ),
});

const bookKindEnum: Schema = {
  enum: ["chapter", "node", "edge", "note", "clue", "unresolved"],
};
const evidenceSchema = object(
  {
    artifactId: str(),
    version: integer(Number.MAX_SAFE_INTEGER, 1),
    locator: str(512),
  },
  ["artifactId", "version"],
);
export const bookStatusSchema = object({
  target: targetSchema,
  hasPublishedBook: bool,
  head: nullable(
    object({
      bookId: str(),
      revision: integer(),
      title: str(512),
      count: integer(),
    }),
  ),
  annotationsCount: integer(),
  historian: nullable(historianSchema),
  config: historyConfigSchema,
});
export const bookListInput = object(
  {
    revision: integer(Number.MAX_SAFE_INTEGER, 1),
    kind: bookKindEnum,
    query: str(256),
    cursor: str(2048),
    limit: integer(64, 1),
  },
  [],
);
export const bookListSchema = object({
  revision: integer(),
  items: array(
    object({
      id: str(160),
      kind: bookKindEnum,
      title: str(512),
      excerpt: str(1024),
    }),
    64,
  ),
  cursor: nullable(str(2048)),
});
export const bookEntityInput = object({
  revision: integer(Number.MAX_SAFE_INTEGER, 1),
  id: str(160),
});
export const bookEntitySchema = object({
  revision: integer(),
  entity: object({
    id: str(160),
    kind: bookKindEnum,
    title: str(512),
    text: str(32768),
    sources: array(evidenceSchema, 64),
    links: array(str(160), 64),
  }),
  links: array(
    object({
      id: str(160),
      title: str(512),
      kind: nullable(bookKindEnum),
    }),
    32,
  ),
  annotations: array(
    object({
      id: str(160),
      actorId: str(),
      requestId: str(),
      revision: integer(),
      targetId: str(160),
      text: str(8192),
      sources: array(evidenceSchema, 64),
    }),
    64,
  ),
});
export const bookSourceInput = object(
  {
    ref: evidenceSchema,
    offset: integer(),
    limit: integer(16000, 1),
  },
  ["ref"],
);
export const bookSourceSchema: Schema = {
  anyOf: [
    object({
      status: { enum: ["ok"] },
      content: object({
        ref: evidenceSchema,
        text: str(32768),
        offset: integer(),
        nextOffset: nullable(integer()),
        sources: array(evidenceSchema, 64),
      }),
    }),
    object({
      status: { enum: ["forbidden", "unloaded", "unavailable"] },
      ref: evidenceSchema,
      message: str(1024),
    }),
  ],
};
