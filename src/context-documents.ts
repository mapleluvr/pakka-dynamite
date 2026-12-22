import { createHash } from "node:crypto";
import { rawContextText, type ContextDocument } from "./context-retrieval.ts";
import { coveredEntryIds } from "./projection.ts";
import { pairProjection } from "./tool-pairs.ts";
import type { RuntimeFrame } from "./ports.ts";
import { buildSnapshot, appliedCommittedBlocks } from "./snapshot.ts";
import type { DynamiteConfig } from "./config.ts";

const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
/** Archive bodies come from the authorized frame, independently of request residency. */
export function contextDocuments(
  frame: RuntimeFrame,
  config: DynamiteConfig,
  sourceScope = frame.session.sessionId,
) {
  const snapshot = buildSnapshot({
    frame,
    protectedTail: config.protectedTail,
  });
  const onPath = new Set<string>();
  let id = frame.leafId;
  while (id) {
    if (onPath.has(id)) throw Error("Cyclic history");
    onPath.add(id);
    id = snapshot.byId.get(id)?.parentId ?? null;
  }
  const blocks = appliedCommittedBlocks(snapshot),
    covered = coveredEntryIds(blocks);
  for (const range of pairProjection(snapshot).ranges) for (const id of range.sourceEntryIds) covered.add(id);
  const reduced = new Set(snapshot.state.applied.flatMap((t) => (t.kind === "message" ? [t.entryId] : [])));
  const reducedBlocks = new Set(
    snapshot.state.applied.flatMap((t) => (t.kind === "block" ? [t.blockId] : [])),
  );
  const versions = new Map(frame.contextEntries.map((e) => [e.entry.id, e.contentVersion]));
  const entries = frame.rawMessages
    .filter((e) => onPath.has(e.entryId))
    .map((e) => ({
      ...e,
      ordinal: snapshot.ordinals.get(e.entryId),
      contentVersion: versions.get(e.entryId),
    }));
  const documents: ContextDocument[] = entries.map((e) => ({
    id: "entry:" + e.entryId,
    version: digest([sourceScope, e.entryId, e.messages, versions.get(e.entryId)]),
    kind: "raw",
    role: e.messages[0]?.role,
    sourceEntryIds: [e.entryId],
    text: e.messages.map(rawContextText).join("\n"),
    resident: snapshot.visibleIds.has(e.entryId) && !covered.has(e.entryId) && !reduced.has(e.entryId),
  }));
  for (const b of snapshot.state.blocks.values()) {
    const current =
      b.originalBlockIds.every((id, i) => versions.get(id) === b.sourceContentVersions?.[i]) &&
      (b.contextEntryIds ?? []).every((id, i) => versions.get(id) === b.contextContentVersions?.[i]);
    const base = {
      version: digest([sourceScope, b]),
      sourceEntryIds: b.originalBlockIds,
      sourceStatus: current ? ("current" as const) : ("stale" as const),
    };
    documents.push({
      ...base,
      id: "block:" + b.blockId,
      kind: "p1",
      text: b.text,
      resident: blocks.some((x) => x.blockId === b.blockId) && !reducedBlocks.has(b.blockId),
    });
    if (b.artifacts) {
      for (const graph of b.artifacts.graphs) {
        const { annotations, ...shape } = graph;
        documents.push({
          ...base,
          id: `block:${b.blockId}:graph:${graph.id}`,
          kind: "p2",
          text: JSON.stringify(shape),
          resident: false,
        });
        annotations.forEach((note, i) =>
          documents.push({
            ...base,
            id: `block:${b.blockId}:graph:${graph.id}:annotation:${i}`,
            kind: "p3",
            text: note.text,
            sourceEntryIds: note.sourceEntryIds,
            resident: false,
          }),
        );
      }
      b.artifacts.clues.forEach((clue, i) =>
        documents.push({
          ...base,
          id: `block:${b.blockId}:clue:${i}`,
          kind: "p4",
          text: clue.text,
          sourceEntryIds: clue.sourceEntryIds,
          resident: false,
        }),
      );
    }
  }
  return {
    scope: JSON.stringify([frame.session.sessionId, frame.lifecycle.navigation]),
    revision: digest([
      frame.lifecycle,
      frame.leafId,
      frame.artifacts.version,
      documents.map((d) => [d.id, d.version, d.resident]),
    ]),
    documents,
    entries,
    complete: true,
  };
}
