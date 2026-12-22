import { createHash } from "node:crypto";
import type { JsonObject, RuntimeRecords } from "@pakka/agent";
import {
  DEFAULT_CONFIG,
  normalizeConfig,
  type DynamiteConfig,
} from "./config.ts";

export interface HistorianConfiguration {
  readonly modelKey: string;
  readonly maxCalls: number;
  readonly maxAttempts: number;
}
export function validateHistorianConfiguration(
  raw: unknown,
): HistorianConfiguration | null {
  if (raw == null) return null;
  if (
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).sort().join(",") !== "maxAttempts,maxCalls,modelKey"
  )
    throw new DynamiteSettingsError(
      "invalid",
      "Invalid Historian configuration",
    );
  const value = raw as HistorianConfiguration;
  if (
    typeof value.modelKey !== "string" ||
    !value.modelKey ||
    value.modelKey.length > 256 ||
    !Number.isSafeInteger(value.maxCalls) ||
    value.maxCalls < 1 ||
    value.maxCalls > 32 ||
    !Number.isSafeInteger(value.maxAttempts) ||
    value.maxAttempts < value.maxCalls
  )
    throw new DynamiteSettingsError(
      "invalid",
      "Invalid Historian model/budget",
    );
  return { ...value };
}
export interface DynamiteSettingsSnapshot {
  readonly history: HistorianConfiguration | null;
  readonly version: number;
  readonly config: DynamiteConfig;
}
export interface DynamiteSettingsRequest {
  readonly history?: HistorianConfiguration | null;
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly config: DynamiteConfig;
}
export interface DynamiteSettingsReceipt extends DynamiteSettingsSnapshot {
  readonly requestId: string;
  readonly actorId: string;
  readonly target: {
    readonly sessionId: string;
    readonly conversationId: string;
  };
}
export class DynamiteSettingsError extends Error {
  readonly code: "invalid" | "identity" | "conflict" | "unknown";
  constructor(code: DynamiteSettingsError["code"], message: string) {
    super(message);
    this.name = "DynamiteSettingsError";
    this.code = code;
  }
}
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value));
const keys = new Set([
  ...Object.keys(DEFAULT_CONFIG),
  "compressionModel",
  "compressionThinkingLevel",
]);
/** Validate the edited configuration without silently replacing malformed values with defaults. */
export function validateDynamiteConfig(raw: unknown): DynamiteConfig {
  const invalid = () => {
    throw new DynamiteSettingsError(
      "invalid",
      "Invalid Dynamite configuration",
    );
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  if (
    Buffer.byteLength(JSON.stringify(raw), "utf8") > 32768 ||
    Object.keys(raw).some((key) => !keys.has(key))
  )
    return invalid();
  const { config, warnings } = normalizeConfig(raw);
  if (
    warnings.length ||
    config.compressionInstructions.length > 16384 ||
    config.compressionFallbackModels.length > 16
  )
    return invalid();
  const threshold = config.threshold;
  if (
    threshold.mode === "percentage"
      ? threshold.percentage > 80
      : !Number.isSafeInteger(threshold.tokens)
  )
    return invalid();
  if (
    ![
      config.protectedTail.steps,
      config.protectedTail.tokens,
      config.queueThresholdTokens,
      config.compressionWindowTokens,
      config.compressionMaxWindowTokens,
      config.compressionContextSteps,
      config.compressionAttemptsPerModel,
      config.compressionMaxOutputTokens,
    ].every(Number.isSafeInteger)
  )
    return invalid();
  return structuredClone(config);
}
function identity(value: string) {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > 256 ||
    /[\x00-\x1f\x7f]/u.test(value)
  )
    throw new DynamiteSettingsError("invalid", "Invalid settings identity");
}

// The pre-workbench schema called manual-only adoption "agent". Interpret that
// spelling on the read path only. The original version, request and bytes stay intact.
function storedConfig(raw: unknown) {
  if (raw && typeof raw === "object" && "applicationMode" in raw && raw.applicationMode === "agent")
    return validateDynamiteConfig({ ...raw, applicationMode: "only-force-push" });
  return validateDynamiteConfig(raw);
}
function storedReceipt(raw: unknown): DynamiteSettingsReceipt {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("target" in raw) ||
    !("actorId" in raw) ||
    !("requestId" in raw) ||
    !("version" in raw) ||
    !("config" in raw)
  )
    throw new Error("Invalid saved settings receipt");
  const target = raw.target;
  if (
    !target ||
    typeof target !== "object" ||
    !("sessionId" in target) ||
    !("conversationId" in target) ||
    typeof target.sessionId !== "string" ||
    typeof target.conversationId !== "string" ||
    typeof raw.actorId !== "string" ||
    typeof raw.requestId !== "string" ||
    typeof raw.version !== "number" ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1
  )
    throw new Error("Invalid saved settings receipt identity");
  return {
    history: validateHistorianConfiguration(
      "history" in raw ? raw.history : null,
    ),
    target: {
      sessionId: target.sessionId,
      conversationId: target.conversationId,
    },
    actorId: raw.actorId,
    requestId: raw.requestId,
    version: raw.version,
    config: storedConfig(raw.config),
  };
}

/** Domain-owned configuration over the host's public atomic records port. Reading never starts inference. */
export function createDynamiteSettings(options: {
  readonly records: RuntimeRecords;
  readonly defaults?: Partial<DynamiteConfig>;
}) {
  const defaults = validateDynamiteConfig({
    ...DEFAULT_CONFIG,
    ...options.defaults,
  });
  return Object.freeze({
    bind(
      rawTarget: {
        readonly sessionId: string;
        readonly conversationId: string;
      },
      actorId: string,
      check: () => void,
    ) {
      const target = {
        sessionId: rawTarget.sessionId,
        conversationId: rawTarget.conversationId,
      };
      identity(target.sessionId);
      identity(target.conversationId);
      identity(actorId);
      const key = "config:" + digest(target);
      const receiptKey = (requestId: string) => {
        identity(requestId);
        return "receipt:" + digest([target, actorId, requestId]);
      };
      async function read(): Promise<DynamiteSettingsSnapshot> {
        check();
        const record = await options.records.get(key, check);
        check();
        return {
          history: validateHistorianConfiguration(record.data?.history),
          version: record.version,
          config: record.data
            ? storedConfig(record.data.config)
            : structuredClone(defaults),
        };
      }
      async function receipt(
        requestId: string,
      ): Promise<DynamiteSettingsReceipt | null> {
        check();
        const record = await options.records.get(receiptKey(requestId), check);
        check();
        return record.data ? storedReceipt(record.data.receipt) : null;
      }
      async function save(
        raw: DynamiteSettingsRequest,
      ): Promise<DynamiteSettingsReceipt> {
        const input = structuredClone(raw);
        check();
        identity(input.requestId);
        if (
          !Number.isSafeInteger(input.expectedVersion) ||
          input.expectedVersion < 0
        )
          throw new DynamiteSettingsError(
            "invalid",
            "Invalid settings version",
          );
        const config = validateDynamiteConfig(input.config);
        const history = validateHistorianConfiguration(input.history);
        const fingerprint = digest([
          target,
          actorId,
          input.expectedVersion,
          config,
          history,
        ]);
        const originalKey = receiptKey(input.requestId);
        const original = await options.records.get(originalKey, check);
        check();
        if (original.data) {
          if (original.data.fingerprint !== fingerprint)
            throw new DynamiteSettingsError(
              "identity",
              "Original request identity has a different payload",
            );
          return storedReceipt(original.data.receipt);
        }
        const current = await options.records.get(key, check);
        check();
        if (current.version !== input.expectedVersion)
          throw new DynamiteSettingsError(
            "conflict",
            "Configuration version conflict",
          );
        const result: DynamiteSettingsReceipt = {
          target,
          actorId,
          requestId: input.requestId,
          version: current.version + 1,
          config,
          history,
        };
        try {
          await options.records.commit(
            {
              requestId: "save:" + digest([target, actorId, input.requestId]),
              reads: [
                { key, version: current.version },
                { key: originalKey, version: 0 },
              ],
              writes: [
                {
                  key,
                  data: {
                    config: json(config),
                    history: history ? json(history) : null,
                  },
                },
                {
                  key: originalKey,
                  data: { fingerprint, receipt: json(result) },
                },
              ],
              append: [],
            },
            check,
          );
          check();
        } catch (error) {
          if ((error as Error)?.name === "RecordsRequestRefusedError")
            throw error;
          throw new DynamiteSettingsError(
            "unknown",
            "Settings save result unknown; query the original request",
          );
        }
        return structuredClone(result);
      }
      return Object.freeze({ read, save, receipt });
    },
  });
}
