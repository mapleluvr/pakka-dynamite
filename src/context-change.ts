import { createHash } from "node:crypto";
import { pairProjection } from "./tool-pairs.ts";
import { parseTags } from "./tags.ts";
import { blockReadiness } from "./projection.ts";
import { contentFingerprint } from "./compressor.ts";
import type { BlockRecord } from "./store.ts";
import type { Snapshot } from "./snapshot.ts";

export type CompressionSubmission = {
  id: string;
  tags: string;
  replacementText: string;
  reason?: string;
};
export type CompressionReceipt = {
  id: string;
  blockId: number;
  state: "queued" | "applied" | "conflict" | "superseded";
  sourceEntryIds: string[];
  residualEntryIds: string[];
  reason?: string;
};
export function submissionDigest(input: CompressionSubmission): string {
  if (
    typeof input.id !== "string" ||
    !input.id.trim() ||
    input.id.length > 128 ||
    typeof input.tags !== "string" ||
    input.tags.length > 4096 ||
    typeof input.replacementText !== "string" ||
    !input.replacementText.trim() ||
    Buffer.byteLength(input.replacementText) > 65536 ||
    (input.reason !== undefined &&
      (typeof input.reason !== "string" || input.reason.length > 2000))
  )
    throw Error("Invalid compression identity, target or replacement budget");
  return createHash("sha256")
    .update(
      JSON.stringify([input.tags, input.replacementText, input.reason ?? null]),
    )
    .digest("hex");
}
export function changeReceipt(
  block: BlockRecord,
  snapshot: Snapshot,
): CompressionReceipt {
  const ready = blockReadiness(
    block,
    snapshot.visibleIds,
    snapshot.protectedIds,
    snapshot.boundaryIds,
    snapshot.visible,
  );
  const retired = snapshot.state.retiredBlockIds.has(block.blockId);
  return {
    id: block.change!.id,
    blockId: block.blockId,
    state: retired
      ? "superseded"
      : !ready.ready && ready.reason !== "protected"
        ? "conflict"
        : snapshot.state.committedBlockIds.has(block.blockId)
          ? "applied"
          : "queued",
    sourceEntryIds: [...block.originalBlockIds],
    residualEntryIds: [...block.change!.residualEntryIds],
    ...(!ready.ready ? { reason: ready.reason } : {}),
  };
}
export function resolveCompression(
  input: CompressionSubmission,
  snapshot: Snapshot,
  blockId: number,
  now: string,
): BlockRecord {
  const digest = submissionDigest(input),
    parsed = parseTags(input.tags);
  if (!parsed.targets.length || parsed.invalid.length)
    throw Error("Invalid compression targets");
  const selected = new Set<string>();
  for (const target of parsed.targets) {
    if (target.kind === "message") {
      const id = snapshot.entryIdByOrdinal.get(target.ordinal);
      if (!id) throw Error("Unknown source ordinal");
      selected.add(id);
    } else {
      const block = snapshot.state.blocks.get(target.blockId);
      if (!block || snapshot.state.retiredBlockIds.has(block.blockId))
        throw Error("Unknown or superseded compaction block");
      block.originalBlockIds.forEach((id) => selected.add(id));
    }
  }
  if(snapshot.state.pairRecords.some(r=>r.id===input.id))throw Error("Compression identity reused");
  const paired = pairProjection(snapshot).occupied;
  if([...selected].some(id=>paired.has(id)))throw Error("Pair edit already owns this group");
  const parts = snapshot.visible.filter((e) => selected.has(e.entryId));
  const positions = parts.map((e) => snapshot.visible.indexOf(e));
  if (
    parts.length !== selected.size ||
    positions.some((p, i) => i > 0 && p !== positions[i - 1] + 1)
  )
    throw Error("Compression requires a contiguous current source range");
  const residual = new Set<string>();
  for (const id of snapshot.state.committedBlockIds) {
    const prior = snapshot.state.blocks.get(id)!;
    if (prior.originalBlockIds.some((id) => selected.has(id)))
      prior.originalBlockIds
        .filter((id) => !selected.has(id))
        .forEach((id) => residual.add(id));
  }
  const block: BlockRecord = {
    type: "block",
    id: input.id,
    timestamp: now,
    atHostEntryId: snapshot.leafId,
    blockId,
    runId: input.id,
    originalBlockIds: parts.map((e) => e.entryId),
    text: input.replacementText,
    verified: true,
    sourceFingerprint: contentFingerprint(parts.flatMap((e) => e.messages)),
    sourceContentVersions: parts.map((e) => e.contentVersion!),
    contextContentVersions: [],
    change: {
      id: input.id,
      digest,
      residualEntryIds: snapshot.visible
        .filter((e) => residual.has(e.entryId))
        .map((e) => e.entryId),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  };
  const readiness = blockReadiness(
    block,
    snapshot.visibleIds,
    new Set(),
    snapshot.boundaryIds,
    snapshot.visible,
  );
  if (!readiness.ready)
    throw Error("Compression target refused: " + readiness.reason);
  return block;
}
