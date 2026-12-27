import { createHash } from "node:crypto";
import { pairProjection, planPhase, settledManagement, type PhaseBlock } from "./core/index.ts";
import { parseTags } from "./tags.ts";
import { blockReadiness, coveredEntryIds } from "./projection.ts";
import { contentFingerprint } from "./compressor.ts";
import type { BlockRecord } from "./store.ts";
import { appliedCommittedBlocks, validParents, type Snapshot } from "./snapshot.ts";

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
  preservedUserIds: string[];
  preservedCustomIds?: string[];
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
  const ready = !validParents(block, snapshot) ? {ready:false,reason:"content-changed"} as const : blockReadiness(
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
    preservedUserIds: [...(block.change!.preservedUserIds ?? [])],
    ...(block.change!.preservedCustomIds ? { preservedCustomIds: [...block.change!.preservedCustomIds] } : {}),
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
  const applied = appliedCommittedBlocks(snapshot);
  const explicitMessages = new Set<string>();
  const explicitBlockByEntry = new Map<string, number>();
  for (const target of parsed.targets) {
    if (target.kind === "message") {
      const id = snapshot.entryIdByOrdinal.get(target.ordinal);
      if (!id || !snapshot.visibleIds.has(id)) throw Error("Unknown source ordinal");
      explicitMessages.add(id);
    } else {
      const block = applied.find(b => b.blockId === target.blockId);
      if (!block || [...snapshot.state.applied, ...snapshot.state.pending].some(t =>
        t.kind === "block" && t.blockId === target.blockId))
        throw Error("Unknown or superseded compaction block");
      for (const id of block.originalBlockIds) explicitBlockByEntry.set(id, block.blockId);
    }
  }
  if (snapshot.state.pairRecords.some(r => r.id === input.id)) throw Error("Compression identity reused");
  const blocks: PhaseBlock[] = applied.map(b => ({
    blockId: b.blockId, originalBlockIds: [...coveredEntryIds([b])],
  }));
  for (const b of snapshot.state.blocks.values()) {
    if (b.change && changeReceipt(b, snapshot).state === "queued")
      blocks.push({ blockId:b.blockId, originalBlockIds:[...coveredEntryIds([b])], pendingChange:b.change.id });
  }
  const { ordered: parts, selected, residual, replaces, users: preservedUserIds, custom: preservedCustomIds, ids } = planPhase({
    visible: snapshot.visible, alignmentEntries: snapshot.alignmentEntries, protectedIds: snapshot.protectedIds,
    pending: snapshot.state.pending, applied: snapshot.state.applied, blocks, partial: "restore",
    explicitMessages, explicitBlockByEntry, pendingIds: new Set(),
    isHousekeepingCall: (call, receipt) => settledManagement(call.name, call.arguments, receipt),
  });
  const paired = pairProjection(snapshot).occupied;
  if ([...selected].some(id => paired.has(id))) throw Error("Pair edit already owns this group");
  if (!ids.length) throw Error("Include completed work alongside user messages");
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
      ...(replaces.size ? { replaces: [...replaces] } : {}),
      ...(preservedUserIds.length ? {preservedUserIds} : {}),
      ...(preservedCustomIds.length ? {preservedCustomIds} : {}),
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
