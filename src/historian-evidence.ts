import type {
  ArtifactHistoryReference,
  ConversationRef,
  JsonValue,
  JsonObject,
  Runtime,
  RuntimeRecords,
} from "@pakka/agent";
import type {
  HistoryEvidence,
  HistorySourceContent,
} from "./history-contracts.ts";
import { HistoryError } from "./history-contracts.ts";
import { digest, object, text, integer } from "./history-tree.ts";

export type HistorianEvidenceTarget =
  | (HistoryEvidence & { readonly kind: "artifact" })
  | {
      readonly kind: "archive-entry";
      readonly entryId: string;
      readonly contentVersion: string;
    };

// The optional suffix binds an old role/index slot to its concrete native archive identity.
const originalSlot =
  /^@original:(target|context):([0-9]{1,3})(?::([1-9][0-9]{0,15}):([a-f0-9]{64}))?$/u;

/** Evidence identities survive producer shutdown. Current source permission is checked on every access. */
export function historianEvidence(options: {
  runtime: Runtime;
  source: ConversationRef;
  strategyId: string;
  store: RuntimeRecords;
  prefix: string;
  check(id: string): () => void;
  checkTarget(id: string, target: HistorianEvidenceTarget): void;
  uniform: boolean;
}) {
  const { runtime, source, strategyId, store, prefix, check } = options;
  const checkArtifact = (id: string, ref: HistoryEvidence) => {
    check(id)();
    options.checkTarget(id, { ...ref, kind: "artifact" });
  };
  const checkEvidence = (id: string, ref: HistoryEvidence) => {
    checkArtifact(id, ref);
    if (ref.locator?.startsWith("@original:")) {
      const slot = originalSlot.exec(ref.locator);
      if (!slot || (!slot[3] && !options.uniform))
        throw new HistoryError(
          "denied",
          "Resolve this original slot from its fixed parent under the current evidence policy",
        );
      if (slot[3])
        options.checkTarget(id, {
          kind: "archive-entry",
          entryId: slot[3],
          contentVersion: slot[4],
        });
    }
  };
  const reference = async (
    ref: HistoryEvidence,
    id: string,
  ): Promise<ArtifactHistoryReference> => {
    const data = (
      await store.get(prefix + "source:" + ref.artifactId, check(id))
    ).data;
    object(data);
    const value = data.ref;
    object(value);
    if (digest(value) !== ref.artifactId || value.version !== ref.version)
      throw new HistoryError("unavailable", "Fixed History source unavailable");
    text(value.sessionId);
    text(value.conversationId);
    text(value.strategyId);
    text(value.digest);
    integer(value.version, 1);
    integer(value.ordinal);
    return {
      ...value,
      sessionId: value.sessionId,
      conversationId: value.conversationId,
      strategyId: value.strategyId,
      digest: value.digest,
      version: value.version,
      ordinal: value.ordinal,
    };
  };
  const record = async (id: string, ref: HistoryEvidence) =>
    runtime
      .artifactHistory(source, strategyId, () => checkArtifact(id, ref))
      .read(await reference(ref, id));
  const read = async (id: string, ref: HistoryEvidence): Promise<JsonValue> => {
    let value = await record(id, ref);
    if (ref.locator !== undefined) {
      if (!ref.locator.startsWith("/") || ref.locator.length > 512)
        throw new HistoryError(
          "invalid",
          "Expected a fixed artifact JSON pointer",
        );
      for (const part of ref.locator.slice(1).split("/")) {
        if (/~(?![01])/u.test(part))
          throw new HistoryError("invalid", "Invalid source pointer escape");
        const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
        if (
          value === null ||
          typeof value !== "object" ||
          !Object.hasOwn(value, key)
        )
          throw new HistoryError(
            "unavailable",
            "Fixed artifact locator unavailable",
          );
        value = Array.isArray(value)
          ? value[Number(key)]
          : (value as JsonObject)[key];
        if (value === undefined)
          throw new HistoryError(
            "unavailable",
            "Fixed artifact locator unavailable",
          );
      }
    }
    checkArtifact(id, ref);
    return value;
  };
  const slots = (value: unknown) => {
    object(value);
    const result: {
      role: string;
      index: number;
      entryId: string;
      contentVersion: string;
    }[] = [];
    for (const [role, ids, versions] of [
      ["target", value.originalBlockIds, value.sourceContentVersions],
      [
        "context",
        value.contextEntryIds ?? [],
        value.contextContentVersions ?? [],
      ],
    ] as const) {
      if (
        !Array.isArray(ids) ||
        !Array.isArray(versions) ||
        ids.length !== versions.length ||
        ids.length > 256
      )
        throw new HistoryError(
          "unavailable",
          "Original source identities unavailable",
        );
      ids.forEach((entryId, index) => {
        text(entryId);
        text(versions[index]);
        result.push({ role, index, entryId, contentVersion: versions[index] });
      });
    }
    return result;
  };
  const page = async (
    id: string,
    ref: HistoryEvidence,
    offset: number,
    limit: number,
  ): Promise<HistorySourceContent> => {
    const original = ref.locator?.match(originalSlot),
      navigation = ref.locator?.match(/^@sources:([0-9]{1,3})$/u);
    const originalSlots = slots(await record(id, ref));
    if (original) {
      const slot = originalSlots.find(
        (item) =>
          item.role === original[1] && item.index === Number(original[2]),
      );
      if (
        !slot ||
        (original[3] !== undefined &&
          (original[3] !== slot.entryId || original[4] !== slot.contentVersion))
      )
        throw new HistoryError(
          "unavailable",
          "Original entry reference unavailable",
        );
      const checkOriginal = () => {
        checkArtifact(id, ref);
        options.checkTarget(id, {
          kind: "archive-entry",
          entryId: slot.entryId,
          contentVersion: slot.contentVersion,
        });
      };
      checkOriginal();
      try {
        const result = await runtime.readHistoricalEntry(
          source,
          {
            entryId: slot.entryId,
            contentVersion: slot.contentVersion,
            offset,
            limit,
          },
          checkOriginal,
        );
        checkOriginal();
        return {
          ref,
          text: result.text,
          offset,
          nextOffset: result.nextOffset,
          sources: [],
        };
      } catch (error) {
        checkOriginal();
        throw new HistoryError(
          "unavailable",
          "Exact original content version unavailable: " + String(error),
        );
      }
    }
    const start = navigation ? Number(navigation[1]) : 0;
    if (start > originalSlots.length)
      throw new HistoryError(
        "invalid",
        "Source navigation beyond fixed references",
      );
    const sources: HistoryEvidence[] = originalSlots
      .slice(start, start + 31)
      .map((slot) => ({
        artifactId: ref.artifactId,
        version: ref.version,
        locator:
          "@original:" +
          slot.role +
          ":" +
          slot.index +
          (!options.uniform &&
          /^[1-9][0-9]{0,15}$/u.test(slot.entryId) &&
          /^[a-f0-9]{64}$/u.test(slot.contentVersion)
            ? ":" + slot.entryId + ":" + slot.contentVersion
            : ""),
      }));
    if (start + 31 < originalSlots.length)
      sources.push({
        artifactId: ref.artifactId,
        version: ref.version,
        locator: "@sources:" + (start + 31),
      });
    const value = navigation ? { sources } : await read(id, ref),
      points = Array.from(JSON.stringify(value));
    if (offset > points.length)
      throw new HistoryError("invalid", "Source offset beyond content");
    check(id)();
    return {
      ref,
      text: points.slice(offset, offset + limit).join(""),
      offset,
      nextOffset: offset + limit < points.length ? offset + limit : null,
      sources,
    };
  };
  return {
    checkArtifact,
    checkEvidence,
    reference,
    read,
    page,
    async keys(id: string, ref: HistoryEvidence) {
      return slots(await record(id, ref)).map((slot) =>
        digest([
          source.sessionId,
          source.conversationId,
          slot.entryId,
          slot.contentVersion,
        ]),
      );
    },
    async validate(id: string, ref: HistoryEvidence) {
      if (ref.locator?.startsWith("@")) await page(id, ref, 0, 1);
      else await read(id, ref);
    },
  };
}
