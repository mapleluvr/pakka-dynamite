import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type ContextDocument = {
  id: string;
  version: string;
  kind: "raw" | "p1" | "p2" | "p3" | "p4" | "book";
  sourceEntryIds: readonly string[];
  text: string;
  resident: boolean;
  role?: string;
  /** Version applicability, independent of the semantic truth of the text. */
  sourceStatus?: "current" | "stale";
};
export type ContextSearch = {
  scope: string;
  query: string;
  mode?: "lexical" | "exact";
  limit?: number;
  maxChars?: number;
  cursor?: string;
  includeResident?: boolean;
  kinds?: ContextDocument["kind"][];
  role?: string;
};
export type ContextExpand = {
  scope: string;
  id: string;
  version: string;
  offset?: number;
  limit?: number;
};
export type ContextHit = Omit<ContextDocument, "text"> & {
  sourceRefs?: {entryId:string;id:string;version:string}[];
  excerpt: string;
  offset: number;
  end: number;
};
export type ContextSnapshot = {
  scope: string;
  revision: string;
  documents: readonly ContextDocument[];
  complete: boolean;
};
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const integer = (n: number | undefined, fallback: number, max: number) => {
  const v = n ?? fallback;
  if (!Number.isSafeInteger(v) || v < 1 || v > max)
    throw Error("Invalid retrieval budget");
  return v;
};
const STEP = 2048,
  CHUNK = 4096;
/** Coordinates always address original UTF-16 text, independently of search normalization. */
export function contextTokens(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9_]+|[\u3400-\u9fff]+/gu)) {
    const word = match[0];
    if (/^[\u3400-\u9fff]/u.test(word)) {
      if (word.length === 1) out.push(word);
      else
        for (let i = 0; i < word.length - 1; i++)
          out.push(word.slice(i, i + 2));
    } else {
      out.push(word.toLowerCase());
      for (const part of word.match(
        /[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+|[0-9]+/g,
      ) ?? [])
        if (part.toLowerCase() !== word.toLowerCase())
          out.push(part.toLowerCase());
    }
  }
  return out;
}
type DocRow = {
  id: string;
  version: string;
  kind: ContextDocument["kind"];
  sources: string;
  resident: number;
  role: string | null;
  length: number;
  indexed: number;
};
type ChunkRow = {
  cid: number;
  id: string;
  start: number;
  body: string;
  tri: number;
};
/** A derived database only. The caller owns its connection, authorization and source versions. */
export function createContextIndex(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS cw_scopes(scope TEXT PRIMARY KEY,revision TEXT NOT NULL,complete INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS cw_docs(scope TEXT,id TEXT,version TEXT,kind TEXT,sources TEXT,resident INTEGER,role TEXT,length INTEGER,indexed INTEGER,PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS cw_chunks(cid INTEGER PRIMARY KEY,scope TEXT,id TEXT,start INTEGER,body TEXT,tri INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS cw_chunks_doc ON cw_chunks(scope,id,start);
 CREATE VIRTUAL TABLE IF NOT EXISTS cw_words USING fts5(body);
 CREATE VIRTUAL TABLE IF NOT EXISTS cw_tri USING fts5(body,content='',detail=none,tokenize='trigram');`);
  const state = (scope: string) => {
    const row = db
      .prepare("SELECT revision,complete FROM cw_scopes WHERE scope=?")
      .get(scope) as { revision: string; complete: number } | undefined;
    if (!row) throw Error("Retrieval scope not indexed");
    return row;
  };
  function erase(scope: string, id: string) {
    for (const c of db
      .prepare("SELECT cid,body,tri FROM cw_chunks WHERE scope=? AND id=?")
      .iterate(scope, id)) {
      db.prepare("DELETE FROM cw_words WHERE rowid=?").run(c.cid!);
      if (c.tri)
        db.prepare(
          "INSERT INTO cw_tri(cw_tri,rowid,body) VALUES('delete',?,?)",
        ).run(c.cid!, c.body!);
    }
    db.prepare("DELETE FROM cw_chunks WHERE scope=? AND id=?").run(scope, id);
    db.prepare("DELETE FROM cw_docs WHERE scope=? AND id=?").run(scope, id);
  }
  /** One atomic, resumable indexing slice; stale versions are withdrawn before any new hit can be returned. */
  function synchronize(
    input: ContextSnapshot,
    options: { chunkBudget?: number } = {},
  ) {
    const budget = integer(options.chunkBudget, 128, 1024);
    if (
      !input.scope ||
      !input.revision ||
      new Set(input.documents.map((d) => d.id)).size !== input.documents.length
    )
      throw Error("Invalid index snapshot");
    db.exec("BEGIN IMMEDIATE");
    let written = 0;
    try {
      const old = db
        .prepare("SELECT revision FROM cw_scopes WHERE scope=?")
        .get(input.scope);
      if (old?.revision !== input.revision) {
        const existing = new Map(
          (
            db
              .prepare("SELECT * FROM cw_docs WHERE scope=?")
              .all(input.scope) as DocRow[]
          ).map((d) => [d.id, d]),
        );
        for (const d of input.documents) {
          if (
            !d.id ||
            !d.version ||
            typeof d.text !== "string" ||
            !Array.isArray(d.sourceEntryIds)
          )
            throw Error("Invalid context document");
          const prior = existing.get(d.id);
          existing.delete(d.id);
          if (prior?.version === d.version) {
            if (prior.length !== d.text.length)
              throw Error("Immutable source version changed");
            db.prepare(
              "UPDATE cw_docs SET resident=?,kind=?,sources=?,role=? WHERE scope=? AND id=?",
            ).run(
              Number(d.resident),
              d.kind,
              JSON.stringify(d.sourceEntryIds),
              d.role ?? null,
              input.scope,
              d.id,
            );
          } else {
            if (prior) erase(input.scope, d.id);
            db.prepare("INSERT INTO cw_docs VALUES(?,?,?,?,?,?,?,?,?)").run(
              input.scope,
              d.id,
              d.version,
              d.kind,
              JSON.stringify(d.sourceEntryIds),
              Number(d.resident),
              d.role ?? null,
              d.text.length,
              0,
            );
          }
        }
        for (const id of existing.keys()) erase(input.scope, id);
        db.prepare("INSERT OR REPLACE INTO cw_scopes VALUES(?,?,0)").run(
          input.scope,
          input.revision,
        );
      }
      const documents = new Map(input.documents.map((d) => [d.id, d]));
      for (const row of db
        .prepare(
          "SELECT id,indexed,length FROM cw_docs WHERE scope=? AND indexed<length ORDER BY id",
        )
        .iterate(input.scope)) {
        const source = documents.get(String(row.id));
        if (!source) throw Error("Index source snapshot incomplete");
        let offset = Number(row.indexed);
        while (offset < source.text.length && written < budget) {
          const body = source.text.slice(offset, offset + CHUNK),
            c = db
              .prepare(
                "INSERT INTO cw_chunks(scope,id,start,body) VALUES(?,?,?,?)",
              )
              .run(input.scope, source.id, offset, body);
          db.prepare("INSERT INTO cw_words(rowid,body) VALUES(?,?)").run(
            c.lastInsertRowid,
            contextTokens(body).join(" "),
          );
          offset = Math.min(source.text.length, offset + STEP);
          written++;
        }
        db.prepare("UPDATE cw_docs SET indexed=? WHERE scope=? AND id=?").run(
          offset,
          input.scope,
          source.id,
        );
        if (written >= budget) break;
      }
      const remaining = Number(
        db
          .prepare(
            "SELECT count(*) n FROM cw_docs WHERE scope=? AND indexed<length",
          )
          .get(input.scope)!.n,
      );
      db.prepare("UPDATE cw_scopes SET complete=? WHERE scope=?").run(
        Number(input.complete && remaining === 0),
        input.scope,
      );
      db.exec("COMMIT");
      return {
        complete: input.complete && remaining === 0,
        remainingDocuments: remaining,
        writtenChunks: written,
      };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function update(input: ContextSnapshot) {
    let result;
    do {
      result = synchronize(input, { chunkBudget: 1024 });
    } while (result.remainingDocuments);
    return result;
  }
  /** Trigrams are built in bounded slices on first exact use; unindexed chunks remain searchable by scan. */
  function trigrams(scope: string) {
    const size = Number(
      db
        .prepare("SELECT coalesce(sum(length),0) n FROM cw_docs WHERE scope=?")
        .get(scope)!.n,
    );
    if (size < 1024 * 1024) return false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const rows = db
        .prepare(
          "SELECT cid,body FROM cw_chunks WHERE scope=? AND tri=0 ORDER BY cid LIMIT 128",
        )
        .all(scope);
      for (const row of rows) {
        db.prepare("INSERT INTO cw_tri(rowid,body) VALUES(?,?)").run(
          row.cid!,
          row.body!,
        );
        db.prepare("UPDATE cw_chunks SET tri=1 WHERE cid=?").run(row.cid!);
      }
      db.exec("COMMIT");
      return true;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function expand(input: ContextExpand) {
    const limit = integer(input.limit, 4000, 24000),
      offset = input.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw Error("Invalid expansion offset");
    const d = db
      .prepare(
        "SELECT version,length,indexed FROM cw_docs WHERE scope=? AND id=?",
      )
      .get(input.scope, input.id) as DocRow | undefined;
    if (!d || d.version !== input.version)
      throw Error("Source version changed or unavailable");
    if (offset > d.length) throw Error("Expansion offset beyond source");
    const end = Math.min(offset + limit, d.length);
    let text = "",
      position = offset;
    for (const row of db
      .prepare(
        "SELECT start,body FROM cw_chunks WHERE scope=? AND id=? AND start<=? AND start>=? ORDER BY start",
      )
      .iterate(input.scope, input.id, end, Math.max(0, offset - CHUNK))) {
      const start = Number(row.start),
        body = String(row.body);
      if (start > position) break;
      if (start + body.length <= position) continue;
      const part = body.slice(position - start, end - start);
      text += part;
      position += part.length;
      if (position >= end) break;
    }
    return {
      id: input.id,
      version: d.version,
      text,
      offset,
      nextOffset: position < d.length ? position : null,
      complete: position === end,
      coordinateUnit: "utf16" as const,
    };
  }
  function search(input: ContextSearch) {
    const coverage = state(input.scope);
    if (
      typeof input.query !== "string" ||
      !input.query.trim() ||
      input.query.length > 2048
    )
      throw Error("Invalid search query");
    const limit = integer(input.limit, 10, 50),
      budget = integer(input.maxChars, 6000, 24000),
      mode = input.mode ?? "lexical";
    if (!["lexical", "exact"].includes(mode))
      throw Error("Invalid search mode");
    const indexedView = db.prepare("SELECT count(*) n,coalesce(max(cid),0) last FROM cw_chunks WHERE scope=?").get(input.scope);
    const signature = hash(
      JSON.stringify([
        input.scope,
        coverage.revision,
        indexedView,
        input.query,
        mode,
        input.includeResident ?? true,
        input.kinds ?? null,
        input.role ?? null,
      ]),
    );
    let position = 0,
      seen: string[] = [];
    if (input.cursor) {
      try {
        if (input.cursor.length > 262144) throw Error();
        const c = JSON.parse(Buffer.from(input.cursor, "base64url").toString());
        if (
          c.signature !== signature ||
          !Number.isSafeInteger(c.position) ||
          c.position < 0 ||
          !Array.isArray(c.seen) ||
          c.seen.some((id: unknown) => typeof id !== "string")
        )
          throw Error();
        position = c.position;
        seen = c.seen;
      } catch {
        throw Error("Stale or foreign query cursor");
      }
    }
    const terms = [...new Set(contextTokens(input.query))],
      cap = 256;
    let rows: ChunkRow[] = [];
    if (mode === "lexical" && terms.length) {
      const expr = terms.map((t) => '"' + t + '"').join(" OR ");
      rows = db
        .prepare(
          "SELECT c.cid,c.id,c.start,c.body,c.tri FROM cw_words CROSS JOIN cw_chunks c ON c.cid=cw_words.rowid WHERE cw_words MATCH ? AND c.scope=? ORDER BY cw_words.rank,c.cid LIMIT ? OFFSET ?",
        )
        .all(expr, input.scope, cap + 1, position) as ChunkRow[];
    } else if (mode === "exact") {
      const chars = [...input.query.toLowerCase()];
      let grams = [
        ...new Set(
          chars.slice(0, -2).map((_, i) => chars.slice(i, i + 3).join("")),
        ),
      ];
      if (grams.length > 12)
        grams = Array.from(
          { length: 12 },
          (_, i) => grams[Math.round((i * (grams.length - 1)) / 11)],
        );
      if (chars.length >= 3 && trigrams(input.scope)) {
        const expr = grams
          .map((g) => '"' + g.replaceAll('"', '""') + '"')
          .join(" AND ");
        rows = db
          .prepare(
            "SELECT c.* FROM cw_chunks c WHERE c.scope=? AND c.cid>? AND (c.tri=0 OR c.cid IN (SELECT rowid FROM cw_tri WHERE cw_tri MATCH ?)) ORDER BY c.cid LIMIT ?",
          )
          .all(input.scope, position, expr, cap + 1) as ChunkRow[];
      } else
        rows = db
          .prepare(
            "SELECT * FROM cw_chunks WHERE scope=? AND cid>? ORDER BY cid LIMIT ?",
          )
          .all(input.scope, position, cap + 1) as ChunkRow[];
    }
    const result: ContextHit[] = [],
      ids = new Set(seen);
    let used = 0,
      processed = 0,
      more = false;
    for (const row of rows) {
      if (processed >= cap || result.length >= limit || used >= budget) {
        more = true;
        break;
      }
      processed++;
      position = mode === "exact" ? row.cid : position + 1;
      if (ids.has(row.id)) continue;
      const d = db
        .prepare("SELECT * FROM cw_docs WHERE scope=? AND id=?")
        .get(input.scope, row.id) as DocRow;
      if (
        (input.includeResident === false && d.resident) ||
        (input.kinds && !input.kinds.includes(d.kind)) ||
        (input.role && input.role !== d.role)
      )
        continue;
      // RegExp reports offsets in the original UTF-16 string even when case folding changes character length.
      const literal = input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const at =
        mode === "exact"
          ? new RegExp(literal, "iu").exec(row.body)?.index
          : (terms
              .map((t) => row.body.toLowerCase().indexOf(t))
              .find((i) => i >= 0) ?? 0);
      if (at === undefined) continue;
      ids.add(row.id);
      const offset = row.start + Math.max(0, at - 60),
        length = Math.min(
          400,
          Math.max(1, Math.floor(budget / limit)),
          budget - used,
        );
      const excerpt = row.body.slice(
        offset - row.start,
        offset - row.start + length,
      );
      used += excerpt.length;
      result.push({
        id: d.id,
        version: d.version,
        kind: d.kind,
        sourceEntryIds: JSON.parse(d.sources),
        resident: !!d.resident,
        ...(d.role ? { role: d.role } : {}),
        excerpt,
        offset,
        end: offset + excerpt.length,
      });
    }
    const sourceGroups = new Map<string, number[]>();
    result.forEach((hit, i) => {
      for (const id of hit.sourceEntryIds) {
        const group = sourceGroups.get(id) ?? [];
        group.push(i);
        sourceGroups.set(id, group);
      }
    });
    return {
      hits: result,
      sourceGroups: [...sourceGroups].map(([sourceEntryId, hitIndices]) => ({
        sourceEntryId,
        hitIndices,
      })),
      complete: !!coverage.complete,
      scanComplete: !more,
      revision: coverage.revision,
      coordinateUnit: "utf16" as const,
      ...(more
        ? {
            cursor: Buffer.from(
              JSON.stringify({ signature, position, seen: [...ids] }),
            ).toString("base64url"),
          }
        : {}),
    };
  }
  return Object.freeze({ synchronize, update, search, expand });
}
export type ContextIndex = ReturnType<typeof createContextIndex>;
