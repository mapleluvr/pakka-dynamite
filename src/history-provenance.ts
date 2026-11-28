import type { HistoryEntity, HistoryEvidence } from "./history-contracts.ts";
import { HistoryError } from "./history-contracts.ts";
import { HistoryTree, digest, text } from "./history-tree.ts";

/** Versioned inverted roots; a source may name arbitrarily many entries across bounded pages. */
export class HistoryProvenance {
  readonly #tree: HistoryTree;
  readonly #extra:
    | ((ref: HistoryEvidence) => Promise<readonly string[]>)
    | undefined;
  #evidenceRoot: string | null;
  readonly #resolved = new Map<string, HistoryEvidence>();
  constructor(
    tree: HistoryTree,
    extra?: (ref: HistoryEvidence) => Promise<readonly string[]>,
    evidenceRoot: string | null = null,
  ) {
    this.#tree = tree;
    this.#extra = extra;
    this.#evidenceRoot = evidenceRoot;
  }
  get evidenceRoot(): string | null {
    return this.#evidenceRoot;
  }
  get resolved(): readonly HistoryEvidence[] {
    return [...this.#resolved.values()];
  }
  async extra(ref: HistoryEvidence): Promise<readonly string[]> {
    const id = digest(ref),
      stored = await this.#tree.get(this.#evidenceRoot, id);
    if (stored) {
      const data = await this.#tree.load<{
        schema: number;
        keys: readonly string[];
      }>(stored);
      if (
        !data ||
        data.schema !== 1 ||
        !Array.isArray(data.keys) ||
        data.keys.length > 512 ||
        data.keys.some(
          (key) => typeof key !== "string" || !/^[0-9a-f]{64}$/u.test(key),
        )
      )
        throw new HistoryError(
          "unavailable",
          "Invalid saved evidence index keys",
        );
      return data.keys;
    }
    // The absence of the optional port is also a fixed published index fact.
    // Persist an empty snapshot so adding a port later cannot reinterpret an
    // existing revision or make its reads/edits depend on the cited object.
    const keys = this.#extra ? await this.#extra(ref) : [];
    if (!Array.isArray(keys) || keys.length > 512)
      throw new HistoryError("invalid", "Evidence index key budget exceeded");
    for (const key of keys) text(key, 512);
    // Keep only fixed index digests: legal escaped source keys must not turn
    // this bounded metadata record into a megabyte-sized raw string array.
    const fixed = [
      ...new Set(keys.map((key) => digest(["source", key]))),
    ].sort();
    if (this.#extra) this.#resolved.set(id, ref);
    this.#evidenceRoot = await this.#tree.put(
      this.#evidenceRoot,
      id,
      this.#tree.stage({ schema: 1, keys: fixed }),
    );
    return fixed;
  }
  async keys(refs: readonly HistoryEvidence[]): Promise<string[]> {
    const keys = new Set<string>();
    for (const ref of refs) {
      keys.add(digest(["artifact", ref.artifactId, ref.version]));
      const extra = await this.extra(ref);
      if (!Array.isArray(extra) || extra.length > 512)
        throw new HistoryError("invalid", "Evidence index key budget exceeded");
      for (const key of extra) keys.add(key);
      if (keys.size > 512)
        throw new HistoryError("invalid", "Evidence index key budget exceeded");
    }
    return [...keys].sort();
  }
  async update(
    root: string | null,
    previous: HistoryEntity | null,
    next: HistoryEntity,
    value: string,
  ): Promise<string | null> {
    const before = new Set(await this.keys(previous?.sources ?? [])),
      after = new Set(await this.keys(next.sources));
    for (const key of new Set([...before, ...after])) {
      const old = await this.#tree.get(root, key),
        current = after.has(key)
          ? await this.#tree.put(old, next.id, value)
          : await this.#tree.remove(old, next.id);
      root = current
        ? await this.#tree.put(root, key, current)
        : await this.#tree.remove(root, key);
    }
    return root;
  }
}
