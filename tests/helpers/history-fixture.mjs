/** Explicit source-linked sidecars for lifecycle tests; production coverage uses a real Compresser. */
export function structuredBlock(text) {
  return {
    type: "block",
    verified: true,
    text,
    originalBlockIds: ["entry-1"],
    sourceContentVersions: ["content-v1"],
    artifacts: {
      schemaVersion: 1,
      toolCallId: "submission",
      graphs: [],
      clues: [{ text: "Local observation", sourceEntryIds: ["entry-1"] }],
      unresolved: [],
    },
  };
}
