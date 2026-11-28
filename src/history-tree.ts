import { createHash } from "node:crypto";
import type { JsonObject, RuntimeRecords } from "@pakka/agent";
import { HistoryError } from "./history-contracts.ts";

export const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const detached = <T>(value: T): T => {
  const result = structuredClone(value);
  const freeze = (v: unknown): void => {
    if (v && typeof v === "object") {
      for (const c of Object.values(v)) freeze(c);
      Object.freeze(v);
    }
  };
  freeze(result);
  return result;
};
export const bytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");
export function object(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HistoryError("invalid", "Expected object");
}
export function text(value: unknown, max = 256): asserts value is string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)
  )
    throw new HistoryError("invalid", "Invalid text");
}
export function integer(value: unknown, min = 0): asserts value is number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < min ||
    (value as number) >= Number.MAX_SAFE_INTEGER
  )
    throw new HistoryError("invalid", "Invalid version or limit");
}
type Leaf = { kind: "leaf"; items: { key: string; value: string }[] };
type Branch = { kind: "branch"; children: Record<string, string> };
type Page = Leaf | Branch;

/** Immutable hash-trie pages. An instance is one finite operation, never a lifetime cache. */
export class HistoryTree {
  readonly #store: RuntimeRecords;
  readonly #prefix: string;
  readonly #check: () => void;
  readonly #staged = new Map<string, JsonObject>();
  constructor(store: RuntimeRecords, prefix: string, check: () => void) {
    this.#store = store;
    this.#prefix = prefix;
    this.#check = check;
  }
  async load<T>(id: string): Promise<T> {
    if (!/^[a-f0-9]{64}$/u.test(id))
      throw new HistoryError("unavailable", "Invalid immutable page address");
    const data =
      this.#staged.get(id) ??
      (await this.#store.get(this.#prefix + id, this.#check)).data;
    if (!data || digest(data) !== id)
      throw new HistoryError(
        "unavailable",
        "Immutable history page missing or corrupt",
      );
    return data as T;
  }
  stage(data: JsonObject): string {
    const id = digest(data);
    this.#staged.set(id, data);
    return id;
  }
  async get(root: string | null, key: string): Promise<string | null> {
    const hash = digest(key);
    for (let depth = 0; root; depth++) {
      if (depth > 64)
        throw new HistoryError("unavailable", "Invalid history index depth");
      const node = await this.load<Page>(root);
      if (node.kind === "leaf")
        return node.items.find((x) => x.key === key)?.value ?? null;
      if (node.kind !== "branch" || !node.children)
        throw new HistoryError("unavailable", "Invalid history index page");
      root = node.children[hash[depth]] ?? null;
    }
    return null;
  }
  async put(
    root: string | null,
    key: string,
    value: string,
    depth = 0,
  ): Promise<string> {
    if (depth > 64)
      throw new HistoryError("unavailable", "History key collision");
    const node = root
      ? await this.load<Page>(root)
      : { kind: "leaf" as const, items: [] };
    if (node.kind === "branch") {
      const slot = digest(key)[depth];
      const child = await this.put(
        node.children[slot] ?? null,
        key,
        value,
        depth + 1,
      );
      return this.stage({
        kind: "branch",
        children: { ...node.children, [slot]: child },
      });
    }
    const items = [
      ...node.items.filter((x) => x.key !== key),
      { key, value },
    ].sort((a, b) => a.key.localeCompare(b.key));
    if (items.length <= 8) return this.stage({ kind: "leaf", items });
    const children: Record<string, string> = {};
    for (const item of items) {
      const slot = digest(item.key)[depth];
      children[slot] = await this.put(
        children[slot] ?? null,
        item.key,
        item.value,
        depth + 1,
      );
    }
    return this.stage({ kind: "branch", children });
  }
  async remove(
    root: string | null,
    key: string,
    depth = 0,
  ): Promise<string | null> {
    if (!root) return null;
    if (depth > 64)
      throw new HistoryError("unavailable", "Invalid history index depth");
    const node = await this.load<Page>(root);
    if (node.kind === "leaf") {
      const items = node.items.filter((item) => item.key !== key);
      return items.length ? this.stage({ kind: "leaf", items }) : null;
    }
    const slot = digest(key)[depth],
      children = { ...node.children },
      child = await this.remove(children[slot] ?? null, key, depth + 1);
    if (child) children[slot] = child;
    else delete children[slot];
    return Object.keys(children).length
      ? this.stage({ kind: "branch", children })
      : null;
  }
  /** Traversal token is a fixed hash-order boundary, not an offset into a full materialization. */
  async scan(
    root: string | null,
    after: string,
    limit: number,
  ): Promise<{ key: string; value: string; position: string }[]> {
    const found: { key: string; value: string; position: string }[] = [];
    const walk = async (id: string, prefix: string): Promise<void> => {
      if (
        found.length >= limit ||
        (after && prefix < after.slice(0, prefix.length))
      )
        return;
      const node = await this.load<Page>(id);
      if (node.kind === "leaf") {
        for (const item of node.items
          .map((x) => ({ ...x, position: digest(x.key) + ":" + x.key }))
          .sort((a, b) =>
            a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
          )) {
          if (item.position > after && found.length < limit) found.push(item);
        }
      } else {
        if (prefix.length >= 64)
          throw new HistoryError("unavailable", "Invalid history tree");
        for (const key of Object.keys(node.children).sort()) {
          await walk(node.children[key], prefix + key);
          if (found.length >= limit) break;
        }
      }
    };
    if (root) await walk(root, "");
    return found;
  }
  async persist(): Promise<void> {
    const values = [...this.#staged];
    for (let start = 0; start < values.length; ) {
      const reads: { key: string; version: number }[] = [],
        writes: { key: string; data: JsonObject }[] = [];
      let size = 0;
      while (start < values.length && writes.length < 32) {
        const [id, data] = values[start],
          encoded = bytes(data);
        if (size + encoded > 512 * 1024 && writes.length) break;
        start++;
        const key = this.#prefix + id,
          previous = await this.#store.get(key, this.#check);
        if (previous.data) {
          if (digest(previous.data) !== id)
            throw new HistoryError("unavailable", "Immutable page collision");
          continue;
        }
        reads.push({ key, version: 0 });
        writes.push({ key, data });
        size += encoded;
      }
      if (!writes.length) continue;
      try {
        await this.#store.commit(
          { requestId: "stage-" + digest(writes), reads, writes, append: [] },
          this.#check,
        );
      } catch (error) {
        if ((error as { code?: string }).code !== "conflict") throw error;
        // A concurrent writer may stage identical immutable pages. Verify each exact object.
        for (const { key, data } of writes) {
          const saved = await this.#store.get(key, this.#check);
          if (!saved.data)
            await this.#store.commit(
              {
                requestId: "stage-" + digest([key, data]),
                reads: [{ key, version: 0 }],
                writes: [{ key, data }],
                append: [],
              },
              this.#check,
            );
          else if (digest(saved.data) !== digest(data))
            throw new HistoryError("unavailable", "Conflicting immutable data");
        }
      }
    }
  }
}
