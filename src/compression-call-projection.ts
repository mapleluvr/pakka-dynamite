import type { SpentCallRange } from "./step-feedback.ts";
import type { Snapshot } from "./snapshot.ts";
import { appliedCommittedBlocks } from "./snapshot.ts";
import { submissionDigest } from "./context-change.ts";

/** Replace a completed, unprotected native interaction as a whole. Other parallel calls remain readable in the transcript. */
export function completedCompressionCalls(
  snapshot: Snapshot,
  occupied: readonly { sourceEntryIds: readonly string[] }[],
  blocks = appliedCommittedBlocks(snapshot),
): SpentCallRange[] {
  const applied = blocks.filter((b) => b.change),
    used = new Set(occupied.flatMap((r) => r.sourceEntryIds)),
    ranges: SpentCallRange[] = [];
  if (!applied.length) return ranges;
  for (let i = 0; i < snapshot.visible.length; i++) {
    const start = snapshot.visible[i];
    if (
      start.boundary ||
      used.has(start.entryId) ||
      snapshot.protectedIds.has(start.entryId)
    )
      continue;
    const targets = new Map<string, number>(),
      calls = new Set<string>();
    for (const m of start.messages)
      if (m.role === "assistant" && Array.isArray(m.content))
        for (const p of m.content) {
          if (p.type !== "toolCall" || typeof p.id !== "string") continue;
          calls.add(p.id);
          if (
            p.name !== "ctx_compress" ||
            !p.arguments ||
            typeof p.arguments !== "object" ||
            Array.isArray(p.arguments)
          )
            continue;
          const a = p.arguments as Record<string, unknown>;
          if (
            typeof a.id !== "string" ||
            typeof a.tags !== "string" ||
            typeof a.replacementText !== "string"
          )
            continue;
          const block = applied.find((b) => b.change?.id === a.id);
          if (!block) continue;
          try {
            if (
              block.change!.digest ===
              submissionDigest({
                id: a.id,
                tags: a.tags,
                replacementText: a.replacementText,
                ...(typeof a.reason === "string" ? { reason: a.reason } : {}),
              })
            )
              targets.set(p.id, block.blockId);
          } catch {
            continue;
          }
        }
    if (!targets.size) continue;
    const results = new Set<string>(),
      entries = [start];
    let j = i + 1;
    for (; j < snapshot.visible.length && results.size < calls.size; j++) {
      const entry = snapshot.visible[j];
      if (
        entry.boundary ||
        used.has(entry.entryId) ||
        snapshot.protectedIds.has(entry.entryId) ||
        entry.messages.some((m) => m.role !== "toolResult")
      )
        break;
      entries.push(entry);
      for (const m of entry.messages)
        if (typeof m.toolCallId === "string" && calls.has(m.toolCallId))
          results.add(m.toolCallId);
    }
    if (results.size !== calls.size) continue;
    const messages = entries.flatMap((e) => e.messages);
    if (
      messages.some(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some(
            (p) => !["text", "thinking", "toolCall"].includes(p.type ?? ""),
          ),
      )
    )
      continue;
    const transcript = structuredClone(messages);
    for (const m of transcript)
      if (m.role === "assistant" && Array.isArray(m.content))
        for (const p of m.content) {
          if (p.type === "toolCall" && p.id && targets.has(p.id)) {
            const a = { ...(p.arguments as Record<string, unknown>) };
            delete a.replacementText;
            p.arguments = {
              ...a,
              replacementRef: `Compaction:${targets.get(p.id)}`,
            };
          }
        }
    const sourceEntryIds = entries.map((e) => e.entryId);
    sourceEntryIds.forEach((id) => used.add(id));
    ranges.push({
      sourceEntryIds,
      summary:
        "[Completed context-change interaction; original calls and results remain available through ctx_search/ctx_expand]\n" +
        JSON.stringify(transcript),
    });
    i = j - 1;
  }
  return ranges;
}
