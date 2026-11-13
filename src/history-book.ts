import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { JsonObject } from "@pakka/agent";
import type {
  HistoryActor,
  HistoryBookOptions,
  HistoryBookService,
  HistoryClient,
  HistoryEdit,
  HistoryEntity,
  HistoryEntry,
  HistoryEvidence,
  HistoryHead,
  HistoryPage,
  HistoryPageQuery,
  HistoryReceipt,
} from "./history-contracts.ts";
import { historySections } from "./history-sections.ts";
import { HistoryProvenance } from "./history-provenance.ts";
import { HistoryError } from "./history-contracts.ts";
import {
  HistoryTree,
  bytes,
  detached,
  digest,
  integer,
  object,
  text,
} from "./history-tree.ts";

type Revision = HistoryHead & {
  root: string | null;
  sourcesRoot?: string | null;
  /** Immutable, version-local evidence metadata used to build the saved index. */
  evidenceRoot?: string | null;
  actorId: string;
  requestId: string;
};
type Head = Revision & { schema: 1; secret: string };
type SavedReceipt = { fingerprint: string; receipt: HistoryReceipt };
const kinds = new Set([
  "chapter",
  "node",
  "edge",
  "note",
  "clue",
  "unresolved",
]);
function snapshot<T>(input: T): T {
  try {
    return detached(input);
  } catch {
    throw new HistoryError("invalid", "History input must be fixed data");
  }
}
function sourceRef(raw: unknown): HistoryEvidence {
  object(raw);
  text(raw.artifactId);
  integer(raw.version, 1);
  if (raw.locator !== undefined) text(raw.locator, 512);
  return {
    artifactId: raw.artifactId,
    version: raw.version,
    ...(raw.locator === undefined ? {} : { locator: raw.locator }),
  };
}
function entity(raw: unknown): HistoryEntity {
  object(raw);
  text(raw.id, 160);
  text(raw.title, 512);
  if (
    typeof raw.kind !== "string" ||
    !kinds.has(raw.kind) ||
    typeof raw.text !== "string" ||
    raw.text.length > 32768 ||
    !Array.isArray(raw.sources) ||
    raw.sources.length > 64 ||
    !Array.isArray(raw.links) ||
    raw.links.length > 64
  )
    throw new HistoryError("invalid", "Invalid history entity");
  const sources = raw.sources.map(sourceRef);
  const links = raw.links.map((v) => {
    text(v, 160);
    return v;
  });
  if (new Set(links).size !== links.length)
    throw new HistoryError("invalid", "Duplicate entity links");
  const result = {
    id: raw.id,
    kind: raw.kind as HistoryEntity["kind"],
    title: raw.title,
    text: raw.text,
    sources,
    links,
  };
  if (bytes(result) > 96 * 1024)
    throw new HistoryError(
      "invalid",
      "History entity exceeds encoded byte budget",
    );
  return result;
}
export function parseHistoryEdit(value: unknown): HistoryEdit {
  const raw = snapshot(value);
  object(raw);
  text(raw.requestId);
  integer(raw.baseRevision);
  text(raw.title, 512);
  if (
    !Array.isArray(raw.changes) ||
    raw.changes.length < 1 ||
    raw.changes.length > 16
  )
    throw new HistoryError("invalid", "Invalid bounded change set");
  const changes = raw.changes.map((change) => {
    object(change);
    if (change.kind !== "put")
      throw new HistoryError("invalid", "Unknown edit operation");
    return { kind: "put" as const, value: entity(change.value) };
  });
  if (
    new Set(changes.map((c) => c.value.id)).size !== changes.length ||
    bytes(changes) > 256 * 1024
  )
    throw new HistoryError("invalid", "Duplicate or oversized changes");
  return detached({
    requestId: raw.requestId,
    baseRevision: raw.baseRevision,
    title: raw.title,
    changes,
  });
}
function stored(value: unknown): JsonObject {
  try {
    const result: unknown = JSON.parse(JSON.stringify(value));
    object(result);
    return result as JsonObject;
  } catch {
    throw new HistoryError("invalid", "History payload must be JSON data");
  }
}
function transportError(error: unknown): never {
  if (error instanceof HistoryError) throw error;
  const e = error as { name?: string; code?: string };
  if (e.name === "RecordsRequestRefusedError")
    throw new HistoryError(
      e.code === "conflict"
        ? "conflict"
        : e.code === "denied"
          ? "denied"
          : "invalid",
      "History storage request refused",
    );
  throw new HistoryError(
    "unknown",
    "History storage result requires original-request reconciliation",
  );
}

/** Bound to one source by trusted bootstrap. Native handles never enter this service. */
export function createHistoryBookService(
  options: HistoryBookOptions,
): HistoryBookService {
  const source = snapshot(options.source);
  object(source);
  text(source.sessionId);
  text(source.conversationId);
  text(source.namespace);
  if (typeof options.check !== "function")
    throw new HistoryError("invalid", "History authorization is required");
  const store = options.records,
    authorize = options.check,
    evidence = options.checkEvidence,
    publish = options.commitPublication ?? store.commit,
    resolveEvidence = options.validateEvidence,
    readEvidence = options.readEvidence,
    readEvidencePage = options.readEvidencePage,
    evidenceKeys = options.evidenceKeys;
  const bookId = digest([
    source.sessionId,
    source.conversationId,
    source.namespace,
  ]);
  const prefix = "book-" + bookId + ":",
    headKey = prefix + "head",
    pagePrefix = prefix + "page:";
  const connect = (rawActor: HistoryActor): HistoryClient => {
    text(rawActor.id);
    const actorId = rawActor.id,
      actorCheck = rawActor.check;
    if (typeof actorCheck !== "function")
      throw new HistoryError("invalid", "Actor authority is required");
    const check = (action: "read" | "edit" | "annotate" | "receipt") => () => {
      try {
        actorCheck();
        authorize(actorId, action, source);
      } catch {
        throw new HistoryError("denied", "History authority refused");
      }
    };
    const checkEntity = (value: Pick<HistoryEntity, "sources">) => {
      for (const ref of value.sources) {
        if (!evidence)
          throw new HistoryError(
            "denied",
            "Exact source authority is required",
          );
        try {
          evidence(actorId, detached(ref));
        } catch {
          throw new HistoryError(
            "denied",
            "History evidence authority refused",
          );
        }
      }
    };
    const validateEntity = async (value: Pick<HistoryEntity, "sources">) => {
      checkEntity(value);
      for (const ref of value.sources)
        await resolveEvidence?.(actorId, detached(ref));
      checkEntity(value);
    };
    const publications = new WeakMap<object, () => void>();
    let nullPublication: (() => void) | undefined;
    const evidencePublication = (
      sources: readonly HistoryEvidence[],
      guard: () => void,
    ): (() => void) => {
      const fixed = detached(sources.map(sourceRef));
      return () => {
        checkEntity({ sources: fixed });
        guard();
      };
    };
    const safe = async <T>(
      run: (publication: (verify: () => void) => void) => Promise<T>,
      committed?: "edit" | "annotate",
    ): Promise<T> => {
      let verify: (() => void) | undefined;
      try {
        const result = await run((check) => {
          verify = check;
        });
        if (!verify && committed) {
          const guard = check(committed);
          verify = () => {
            try {
              guard();
            } catch {
              throw new HistoryError(
                "unknown",
                "Committed response could not be published; query the original receipt",
              );
            }
          };
        }
        if (!verify)
          throw new HistoryError(
            "unavailable",
            "History publication verifier missing",
          );
        verify();
        const value = detached(result);
        if (value !== null && typeof value === "object")
          publications.set(value, verify);
        else if (value === null) nullPublication = verify;
        return value;
      } catch (e) {
        transportError(e);
      }
    };
    const loadHead = async (guard: () => void) => {
      const row = await store.get(headKey, guard);
      const h = row.data as Head | null;
      if (
        h &&
        (h.schema !== 1 ||
          h.bookId !== bookId ||
          !/^[0-9a-f]{64}$/u.test(h.secret) ||
          !Number.isSafeInteger(h.revision) ||
          h.revision < 1)
      )
        throw new HistoryError("unavailable", "Invalid history head");
      return { row, h };
    };
    const loadRevision = async (
      revision: number | undefined,
      guard: () => void,
    ) => {
      if (revision !== undefined) integer(revision, 1);
      const { h } = await loadHead(guard);
      if (!h) {
        if (revision !== undefined)
          throw new HistoryError("unavailable", "Book revision unavailable");
        return { h: null, rev: null };
      }
      const rev =
        revision === undefined || revision === h.revision
          ? h
          : ((await store.get(prefix + "revision:" + revision, guard))
              .data as Revision | null);
      if (
        !rev ||
        rev.bookId !== bookId ||
        (revision !== undefined && rev.revision !== revision)
      )
        throw new HistoryError("unavailable", "Book revision unavailable");
      return { h, rev };
    };
    const summary = (rev: Revision | null): HistoryHead =>
      rev
        ? { bookId, revision: rev.revision, title: rev.title, count: rev.count }
        : { bookId, revision: 0, title: "", count: 0 };
    const receiptKey = (id: string) =>
      prefix + "request:" + digest([actorId, id]);
    const original = async (
      id: string,
      guard: () => void,
    ): Promise<SavedReceipt | null> =>
      (await store.get(receiptKey(id), guard)).data as SavedReceipt | null;
    const encodeCursor = (payload: JsonObject, secret: string) => {
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      return (
        body +
        "." +
        createHmac("sha256", secret).update(body).digest("base64url")
      );
    };
    const decodeCursor = (
      cursor: string,
      secret: string,
    ): Record<string, unknown> => {
      try {
        if (typeof cursor !== "string" || cursor.length > 2048) throw Error();
        const [body, mac, extra] = cursor.split("."),
          actual = Buffer.from(mac, "base64url"),
          expected = createHmac("sha256", secret).update(body).digest();
        if (
          extra ||
          actual.length !== expected.length ||
          !timingSafeEqual(actual, expected)
        )
          throw Error();
        const value: unknown = JSON.parse(
          Buffer.from(body, "base64url").toString("utf8"),
        );
        object(value);
        return value;
      } catch {
        throw new HistoryError("invalid", "Invalid history cursor");
      }
    };
    const page = async (
      raw: HistoryPageQuery,
      query: string,
    ): Promise<HistoryPage<HistoryEntry>> =>
      safe(async (publication) => {
        const input = snapshot(raw);
        object(input);
        const guard = check("read");
        publication(guard);
        guard();
        const limit = input.limit ?? 32,
          maxBytes = input.maxBytes ?? 128 * 1024;
        integer(limit, 1);
        integer(maxBytes, 4096);
        if (limit > 64 || maxBytes > 256 * 1024)
          throw new HistoryError("invalid", "Invalid history page budget");
        const requestedRevision = input.revision,
          requestedCursor = input.cursor;
        if (requestedRevision !== undefined) integer(requestedRevision, 1);
        if (requestedCursor !== undefined) text(requestedCursor, 2048);
        const initial = await loadRevision(requestedRevision, guard);
        if (!initial.h) {
          if (input.cursor)
            throw new HistoryError("invalid", "Cursor without Book");
          return { revision: 0, items: [], cursor: null };
        }
        let revision = initial.rev!.revision,
          after = "";
        const binding = digest([bookId, actorId, query]);
        if (requestedCursor) {
          const saved = decodeCursor(requestedCursor, initial.h.secret);
          if (
            saved.binding !== binding ||
            typeof saved.after !== "string" ||
            typeof saved.revision !== "number" ||
            (input.revision !== undefined && input.revision !== saved.revision)
          )
            throw new HistoryError("invalid", "Cursor binding mismatch");
          revision = saved.revision;
          after = saved.after;
        }
        const { rev } =
          revision === initial.rev!.revision
            ? initial
            : await loadRevision(revision, guard);
        const tree = new HistoryTree(store, pagePrefix, guard),
          scan = await tree.scan(rev!.root, after, 129);
        const items: HistoryEntry[] = [];
        let consumed = 0;
        for (const item of scan.slice(0, 128)) {
          const value = await tree.load<HistoryEntity>(item.value);
          const entry = {
            id: value.id,
            kind: value.kind,
            title: value.title,
            excerpt: Array.from(value.text).slice(0, 240).join(""),
          };
          const match =
            !query ||
            (value.title + "\n" + value.text)
              .toLowerCase()
              .includes(query.toLowerCase());
          if (
            match &&
            bytes({
              revision,
              items: [...items, entry],
              cursor: "x".repeat(1536),
            }) > maxBytes
          )
            break;
          consumed++;
          after = item.position;
          if (match) items.push(entry);
          if (items.length >= limit) break;
        }
        if (!consumed && scan.length)
          throw new HistoryError(
            "invalid",
            "Page budget cannot hold one entry",
          );
        return {
          revision,
          items,
          cursor:
            consumed < scan.length
              ? encodeCursor({ binding, revision, after }, initial.h.secret)
              : null,
        };
      });
    const readEntity = async (
      revision: number,
      id: string,
    ): Promise<HistoryEntity> => {
      const guard = check("read");
      guard();
      const { rev } = await loadRevision(revision, guard),
        tree = new HistoryTree(store, pagePrefix, guard);
      const key = await tree.get(rev!.root, id);
      if (!key)
        throw new HistoryError("unavailable", "History entity unavailable");
      const value = await tree.load<HistoryEntity>(key);
      guard();
      return value;
    };
    const sections = historySections({
      store,
      prefix,
      bookId,
      actorId,
      guard: check,
      book: async (revision) => {
        const { h, rev } = await loadRevision(revision, check("read"));
        return { revision: rev?.revision ?? 0, secret: h?.secret ?? "" };
      },
      target: readEntity,
      evidence: (sources) => checkEntity({ sources }),
      validate: (sources) => validateEntity({ sources }),
      encode: encodeCursor,
      decode: decodeCursor,
    });
    return Object.freeze<HistoryClient>({
      related: (raw) =>
        safe(async (publication) => {
          const input = snapshot(raw);
          object(input);
          object(input.ref);
          text(input.ref.artifactId);
          integer(input.ref.version, 1);
          if (input.ref.locator !== undefined) text(input.ref.locator, 512);
          const ref = {
              artifactId: input.ref.artifactId,
              version: input.ref.version,
              ...(input.ref.locator === undefined
                ? {}
                : { locator: input.ref.locator }),
            },
            guard = check("read");
          publication(guard);
          guard();
          const limit = input.limit ?? 16,
            maxBytes = input.maxBytes ?? 128 * 1024;
          integer(limit, 1);
          integer(maxBytes, 4096);
          if (limit > 64 || maxBytes > 256 * 1024)
            throw new HistoryError(
              "invalid",
              "Invalid provenance query budget",
            );
          const initial = await loadRevision(input.revision, guard);
          if (!initial.h) return { revision: 0, items: [], cursor: null };
          let revision = initial.rev!.revision,
            keyIndex = 0,
            after = "";
          const binding = digest([bookId, actorId, "related", ref]);
          if (input.cursor) {
            const saved = decodeCursor(input.cursor, initial.h.secret);
            if (
              saved.binding !== binding ||
              (input.revision !== undefined &&
                saved.revision !== input.revision)
            )
              throw new HistoryError(
                "invalid",
                "Provenance cursor binding mismatch",
              );
            integer(saved.revision, 1);
            integer(saved.keyIndex);
            if (typeof saved.after !== "string")
              throw new HistoryError("invalid", "Invalid provenance cursor");
            revision = saved.revision;
            keyIndex = saved.keyIndex;
            after = saved.after;
          }
          const { rev } =
              revision === initial.rev!.revision
                ? initial
                : await loadRevision(revision, guard),
            tree = new HistoryTree(store, pagePrefix, guard),
            index = new HistoryProvenance(
              tree,
              evidenceKeys
                ? async (ref) => {
                    await validateEntity({ sources: [ref] });
                    return evidenceKeys(actorId, ref);
                  }
                : undefined,
              rev!.evidenceRoot ?? null,
            ),
            keys = await index.keys([ref]);
          if (keyIndex > keys.length)
            throw new HistoryError(
              "invalid",
              "Provenance cursor outside index",
            );
          const items: HistoryEntry[] = [],
            seen = new Set<string>();
          let scanned = 0,
            full = false;
          while (
            keyIndex < keys.length &&
            items.length < limit &&
            scanned < 128 &&
            !full
          ) {
            const root = await tree.get(
                rev!.sourcesRoot ?? null,
                keys[keyIndex],
              ),
              rows = await tree.scan(
                root,
                after,
                Math.min(128 - scanned, limit - items.length) + 1,
              );
            if (!rows.length) {
              keyIndex++;
              after = "";
              scanned++;
              continue;
            }
            let consumed = 0;
            for (const row of rows.slice(0, -1)) {
              const value = await tree.load<HistoryEntity>(row.value);
              const entry = {
                id: value.id,
                kind: value.kind,
                title: value.title,
                excerpt: Array.from(value.text).slice(0, 240).join(""),
              };
              if (
                !seen.has(value.id) &&
                bytes({
                  revision,
                  items: [...items, entry],
                  cursor: "x".repeat(1536),
                }) > maxBytes
              ) {
                if (!items.length)
                  throw new HistoryError(
                    "invalid",
                    "Provenance item exceeds page budget",
                  );
                full = true;
                break;
              }
              after = row.position;
              consumed++;
              scanned++;
              if (!seen.has(value.id)) {
                seen.add(value.id);
                items.push(entry);
              }
              if (items.length >= limit) break;
            }
            if (rows.length === 1 && !full && items.length < limit) {
              const row = rows[0],
                value = await tree.load<HistoryEntity>(row.value);
              const entry = {
                id: value.id,
                kind: value.kind,
                title: value.title,
                excerpt: Array.from(value.text).slice(0, 240).join(""),
              };
              if (
                !seen.has(value.id) &&
                bytes({
                  revision,
                  items: [...items, entry],
                  cursor: "x".repeat(1536),
                }) > maxBytes
              ) {
                if (!items.length)
                  throw new HistoryError(
                    "invalid",
                    "Provenance item exceeds page budget",
                  );
                full = true;
                break;
              }
              if (!seen.has(value.id)) {
                seen.add(value.id);
                items.push(entry);
              }
              scanned++;
              keyIndex++;
              after = "";
            } else if (!consumed && !full)
              throw new HistoryError(
                "unavailable",
                "Provenance scan failed to advance",
              );
          }
          // Only a previously unseen query may have actually resolved external
          // material. Saved entries and their citations belong to this Book.
          publication(evidencePublication(index.resolved, guard));
          return {
            revision,
            items,
            cursor:
              keyIndex < keys.length
                ? encodeCursor(
                    { binding, revision, keyIndex, after },
                    initial.h.secret,
                  )
                : null,
          };
        }),
      observe: () =>
        safe(async (publication) => {
          const guard = check("read");
          publication(guard);
          guard();
          const { h } = await loadHead(guard),
            annotations = await store.revision(prefix + "annotations", guard);
          guard();
          return { revision: h?.revision ?? 0, annotations };
        }),
      expand: (raw) =>
        safe(async (publication) => {
          const input = snapshot(raw);
          object(input);
          integer(input.revision, 1);
          text(input.id, 160);
          const limit = input.limit ?? 16,
            maxBytes = input.maxBytes ?? 128 * 1024;
          integer(limit, 1);
          integer(maxBytes, 4096);
          if (limit > 64 || maxBytes > 256 * 1024)
            throw new HistoryError("invalid", "Invalid expansion budget");
          const guard = check("read");
          publication(guard);
          const { h } = await loadRevision(input.revision, guard),
            root = await readEntity(input.revision, input.id);
          const binding = digest([
            bookId,
            actorId,
            "expand",
            input.revision,
            input.id,
          ]);
          let position = 0;
          if (input.cursor) {
            const saved = decodeCursor(input.cursor, h!.secret);
            if (saved.binding !== binding)
              throw new HistoryError(
                "invalid",
                "Expansion cursor binding mismatch",
              );
            integer(saved.position);
            position = saved.position;
            if (position > root.links.length)
              throw new HistoryError(
                "invalid",
                "Expansion cursor beyond links",
              );
          }
          const items: HistoryEntity[] = [];
          while (position < root.links.length && items.length < limit) {
            const item = await readEntity(input.revision, root.links[position]);
            if (
              bytes({
                revision: input.revision,
                items: [...items, item],
                cursor: "x".repeat(1024),
              }) > maxBytes
            ) {
              if (!items.length)
                throw new HistoryError(
                  "invalid",
                  "Expansion budget cannot hold one entity",
                );
              break;
            }
            items.push(item);
            position++;
          }
          return {
            revision: input.revision,
            items,
            cursor:
              position < root.links.length
                ? encodeCursor({ binding, position }, h!.secret)
                : null,
          };
        }),
      checkPublication: (result) => {
        const verify =
          result === null
            ? nullPublication
            : typeof result === "object"
              ? publications.get(result)
              : undefined;
        if (!verify)
          throw new HistoryError(
            "invalid",
            "Result was not returned by this History client",
          );
        verify();
      },
      checkEvidence: (raw) => {
        const refs = snapshot(raw);
        if (!Array.isArray(refs) || refs.length > 64)
          throw new HistoryError(
            "invalid",
            "Invalid bounded evidence read set",
          );
        const sources = refs.map(sourceRef);
        check("read")();
        checkEntity({ sources });
      },
      source: (raw) =>
        safe(async (publication) => {
          const input = snapshot(raw);
          object(input);
          const ref = sourceRef(input.ref),
            offset = input.offset ?? 0,
            limit = input.limit ?? 4096;
          integer(offset);
          integer(limit, 1);
          if (limit > 16384)
            throw new HistoryError("invalid", "Invalid source page budget");
          const guard = check("read");
          publication(guard);
          guard();
          checkEntity({ sources: [ref] });
          if (readEvidencePage) {
            const page = snapshot(
              await readEvidencePage(actorId, detached(ref), offset, limit),
            );
            object(page);
            if (
              digest(page.ref) !== digest(ref) ||
              page.offset !== offset ||
              typeof page.text !== "string" ||
              Array.from(page.text).length > limit ||
              (page.nextOffset !== null &&
                page.nextOffset !== offset + Array.from(page.text).length) ||
              page.nextOffset === offset
            )
              throw new HistoryError(
                "unavailable",
                "Source range identity mismatch",
              );
            if (page.sources) {
              if (!Array.isArray(page.sources) || page.sources.length > 64)
                throw new HistoryError(
                  "unavailable",
                  "Source links exceed budget",
                );
              for (const child of page.sources) {
                object(child);
                text(child.artifactId);
                integer(child.version, 1);
                if (child.locator !== undefined) text(child.locator, 512);
              }
            }
            if (bytes(page) > 128 * 1024)
              throw new HistoryError(
                "unavailable",
                "Encoded source range exceeds budget",
              );
            publication(evidencePublication([ref], guard));
            return {
              ref,
              text: page.text,
              offset,
              nextOffset: page.nextOffset,
              ...(page.sources
                ? {
                    sources: page.sources.map((child) => ({
                      artifactId: child.artifactId,
                      version: child.version,
                      ...(child.locator === undefined
                        ? {}
                        : { locator: child.locator }),
                    })),
                  }
                : {}),
            };
          }
          if (!readEvidence)
            throw new HistoryError(
              "unavailable",
              "Exact source content port unavailable",
            );
          const value = await readEvidence(actorId, detached(ref));
          if (bytes(value) > 384 * 1024)
            throw new HistoryError(
              "unavailable",
              "Source object exceeds bounded read budget",
            );
          const points = Array.from(JSON.stringify(value));
          if (offset > points.length)
            throw new HistoryError("invalid", "Source offset beyond content");
          publication(evidencePublication([ref], guard));
          return {
            ref,
            text: points.slice(offset, offset + limit).join(""),
            offset,
            nextOffset: offset + limit < points.length ? offset + limit : null,
          };
        }),
      annotate: (input) => safe(() => sections.annotate(input), "annotate"),
      annotations: (input) =>
        safe(async (publication) => {
          const page = await sections.annotations(input);
          publication(check("read"));
          return page;
        }),
      history: (input) =>
        safe(async (publication) => {
          publication(check("read"));
          return sections.history(input);
        }),
      withAuthority: (extra: () => void) =>
        connect({
          id: actorId,
          check: () => {
            actorCheck();
            extra();
          },
        }),
      open: (revision?: number) =>
        safe(async (publication) => {
          const guard = check("read");
          publication(guard);
          guard();
          const { rev } = await loadRevision(revision, guard);
          guard();
          return summary(rev);
        }),
      read: (raw: { revision: number; id: string }) =>
        safe(async (publication) => {
          const input = snapshot(raw);
          object(input);
          integer(input.revision, 1);
          text(input.id, 160);
          const value = await readEntity(input.revision, input.id);
          publication(check("read"));
          return value;
        }),
      list: (input: HistoryPageQuery = {}) => page(input, ""),
      search: (input: HistoryPageQuery & { query: string }) => {
        const value = snapshot(input);
        text(value.query, 256);
        return page(value, value.query);
      },
      receipt: (requestId: string) =>
        safe(async (publication) => {
          text(requestId);
          const guard = check("receipt");
          publication(guard);
          guard();
          const saved = await original(requestId, guard);
          guard();
          return saved?.receipt ?? null;
        }),
      edit: (raw: HistoryEdit) =>
        safe(async () => {
          const input = parseHistoryEdit(raw),
            fingerprint = digest(input),
            guard = check("edit");
          guard();
          const prior = await original(input.requestId, check("receipt"));
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              throw new HistoryError("conflict", "Request identity reused");
            return prior.receipt;
          }
          for (const change of input.changes)
            await validateEntity(change.value);
          const { row, h } = await loadHead(guard);
          if ((h?.revision ?? 0) !== input.baseRevision)
            throw new HistoryError("conflict", "Book revision conflict");
          const tree = new HistoryTree(store, pagePrefix, guard),
            index = new HistoryProvenance(
              tree,
              evidenceKeys ? (ref) => evidenceKeys(actorId, ref) : undefined,
              h?.evidenceRoot ?? null,
            );
          let root = h?.root ?? null,
            count = h?.count ?? 0,
            sourcesRoot = h?.sourcesRoot ?? null;
          for (const change of input.changes) {
            const previous = await tree.get(root, change.value.id);
            if (!previous) count++;
            const value = tree.stage(stored(change.value));
            sourcesRoot = await index.update(
              sourcesRoot,
              previous ? await tree.load<HistoryEntity>(previous) : null,
              change.value,
              value,
            );
            root = await tree.put(root, change.value.id, value);
          }
          for (const change of input.changes)
            for (const link of change.value.links)
              if (!(await tree.get(root, link)))
                throw new HistoryError(
                  "invalid",
                  "Unknown history link target",
                );
          await tree.persist();
          const revision = input.baseRevision + 1,
            secret = h?.secret ?? randomBytes(32).toString("hex");
          const rev: Revision = {
            bookId,
            revision,
            title: input.title,
            count,
            root,
            sourcesRoot,
            evidenceRoot: index.evidenceRoot,
            actorId,
            requestId: input.requestId,
          };
          const result: HistoryReceipt = {
            bookId,
            actorId,
            requestId: input.requestId,
            revision,
          };
          const writes = [
            { key: headKey, data: { ...rev, schema: 1, secret } },
            { key: prefix + "revision:" + revision, data: rev },
            {
              key: receiptKey(input.requestId),
              data: { fingerprint, receipt: result },
            },
          ];
          try {
            await publish(
              {
                requestId: "publish-" + randomUUID(),
                reads: writes.map((w, i) => ({
                  key: w.key,
                  version: i === 0 ? row.version : 0,
                })),
                writes: writes.map((w) => ({
                  key: w.key,
                  data: stored(w.data),
                })),
                append: [
                  {
                    stream: prefix + "versions",
                    data: { revision, actorId, requestId: input.requestId },
                  },
                ],
              },
              () => {
                guard();
                for (const change of input.changes) checkEntity(change.value);
              },
            );
          } catch (error) {
            if ((error as { code?: string }).code === "conflict") {
              const raced = await original(input.requestId, check("receipt"));
              if (raced?.fingerprint === fingerprint) return raced.receipt;
            }
            throw error;
          }
          try {
            guard();
          } catch {
            throw new HistoryError(
              "unknown",
              "Committed edit response could not be published; query the original receipt",
            );
          }
          return result;
        }, "edit"),
    });
  };
  return Object.freeze({ bookId, connect });
}
