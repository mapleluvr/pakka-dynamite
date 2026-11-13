import type { JsonObject, RuntimeRecords } from "@pakka/agent";
import type {
  HistoryAnnotationInput,
  HistoryAnnotation,
  HistoryClient,
  HistoryEvidence,
  HistoryPage,
  HistoryPageQuery,
  HistoryReceipt,
  HistoryVersion,
} from "./history-contracts.ts";
import { HistoryError } from "./history-contracts.ts";
import {
  bytes,
  detached,
  digest,
  integer,
  object,
  text,
} from "./history-tree.ts";

export function parseAnnotation(raw: unknown): HistoryAnnotationInput {
  const input = detached(raw);
  object(input);
  text(input.requestId);
  integer(input.revision, 1);
  text(input.targetId, 160);
  text(input.text, 16384);
  if (!Array.isArray(input.sources) || input.sources.length > 64)
    throw new HistoryError("invalid", "Invalid annotation sources");
  const sources = input.sources.map((raw) => {
    object(raw);
    text(raw.artifactId);
    integer(raw.version, 1);
    if (raw.locator !== undefined) text(raw.locator, 512);
    return {
      artifactId: raw.artifactId,
      version: raw.version,
      ...(raw.locator === undefined ? {} : { locator: raw.locator }),
    };
  });
  const result = {
    requestId: input.requestId,
    revision: input.revision,
    targetId: input.targetId,
    text: input.text,
    sources,
  };
  if (bytes(result) > 96 * 1024)
    throw new HistoryError("invalid", "Annotation exceeds encoded byte budget");
  return result;
}
const version = (raw: unknown): HistoryVersion => {
  object(raw);
  integer(raw.revision, 1);
  text(raw.actorId);
  text(raw.requestId);
  return {
    revision: raw.revision,
    actorId: raw.actorId,
    requestId: raw.requestId,
  };
};
const receiptData = (raw: unknown): HistoryReceipt => {
  object(raw);
  text(raw.bookId);
  if (raw.annotationId !== undefined) text(raw.annotationId);
  return {
    ...version(raw),
    bookId: raw.bookId,
    ...(raw.annotationId === undefined
      ? {}
      : { annotationId: raw.annotationId }),
  };
};
export function historySections(ctx: {
  store: RuntimeRecords;
  prefix: string;
  bookId: string;
  actorId: string;
  guard(action: "read" | "annotate" | "receipt"): () => void;
  book(revision?: number): Promise<{ revision: number; secret: string }>;
  target(
    revision: number,
    id: string,
  ): Promise<{ sources: readonly HistoryEvidence[] }>;
  evidence(sources: readonly HistoryEvidence[]): void;
  validate(sources: readonly HistoryEvidence[]): Promise<void>;
  encode(payload: JsonObject, secret: string): string;
  decode(cursor: string, secret: string): Record<string, unknown>;
}): Pick<HistoryClient, "annotate" | "annotations" | "history"> {
  const { store, prefix, bookId, actorId } = ctx;
  async function section<T>(
    raw: HistoryPageQuery,
    kind: string,
    decode: (raw: unknown) => T,
    accept: (item: T, revision: number) => boolean,
    authorize: (item: T) => void,
    validate: (item: T) => Promise<void> = async () => {},
  ): Promise<HistoryPage<T>> {
    const input = detached(raw);
    object(input);
    if (input.revision !== undefined) integer(input.revision, 1);
    if (input.cursor !== undefined) text(input.cursor, 2048);
    const limit = input.limit ?? 32,
      maxBytes = input.maxBytes ?? 128 * 1024;
    integer(limit, 1);
    integer(maxBytes, 4096);
    if (limit > 64 || maxBytes > 256 * 1024)
      throw new HistoryError("invalid", "Invalid history section budget");
    const guard = ctx.guard("read");
    guard();
    const book = await ctx.book(input.revision);
    if (!book.revision) {
      if (input.cursor)
        throw new HistoryError("invalid", "Cursor without Book");
      return { revision: 0, items: [], cursor: null };
    }
    const binding = digest([bookId, actorId, kind]);
    let revision = book.revision,
      after: string | undefined;
    if (input.cursor) {
      const value = ctx.decode(input.cursor, book.secret);
      if (
        value.binding !== binding ||
        typeof value.after !== "string" ||
        !Number.isSafeInteger(value.revision) ||
        (input.revision !== undefined && input.revision !== value.revision)
      )
        throw new HistoryError("invalid", "Section cursor mismatch");
      revision = Number(value.revision);
      after = value.after;
    }
    const items: T[] = [];
    let more = false;
    for (let scanned = 0; scanned < 128 && items.length < limit; scanned++) {
      const page = await store.page(
        {
          stream: prefix + kind,
          limit: 1,
          maxBytes: 128 * 1024,
          ...(after ? { cursor: after } : {}),
        },
        guard,
      );
      if (!page.items.length) {
        more = false;
        break;
      }
      const item = decode(page.items[0].data);
      if (accept(item, revision)) {
        await validate(item);
        authorize(item);
        if (
          bytes({
            revision,
            items: [...items, item],
            cursor: "x".repeat(1800),
          }) > maxBytes
        ) {
          if (!items.length)
            throw new HistoryError(
              "invalid",
              "Section item exceeds page budget",
            );
          after = page.startCursor ?? undefined;
          more = true;
          break;
        }
        items.push(item);
      }
      after = page.cursor ?? undefined;
      more = Boolean(page.cursor);
      if (!more) break;
    }
    for (const item of items) authorize(item);
    guard();
    return {
      revision,
      items,
      cursor:
        more && after
          ? ctx.encode({ binding, revision, after }, book.secret)
          : null,
    };
  }
  return {
    history: (input = {}) =>
      section(
        input,
        "versions",
        version,
        (item, revision) => item.revision <= revision,
        () => {},
      ),
    annotations: (input) =>
      section(
        input,
        "annotations",
        (raw) => {
          object(raw);
          text(raw.id);
          text(raw.actorId);
          return { ...parseAnnotation(raw), id: raw.id, actorId: raw.actorId };
        },
        (item, revision) => item.revision === revision,
        () => {},
      ),
    annotate: async (raw) => {
      const input = parseAnnotation(raw),
        fingerprint = digest(["annotation", input]),
        guard = ctx.guard("annotate");
      guard();
      const receiptKey =
        prefix + "request:" + digest([actorId, input.requestId]);
      const prior = (await store.get(receiptKey, ctx.guard("receipt"))).data;
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new HistoryError("conflict", "Request identity reused");
        return receiptData(prior.receipt);
      }
      const target = await ctx.target(input.revision, input.targetId);
      await ctx.validate(input.sources);
      const sources = [
        ...new Map(
          [...target.sources, ...input.sources].map((ref) => [
            digest(ref),
            ref,
          ]),
        ).values(),
      ];
      const inherited = parseAnnotation({ ...input, sources });
      const annotation: HistoryAnnotation = {
        ...inherited,
        id: digest([bookId, actorId, input.requestId]),
        actorId,
      };
      const receipt: HistoryReceipt = {
        bookId,
        actorId,
        requestId: input.requestId,
        revision: input.revision,
        annotationId: annotation.id,
      };
      const data: JsonObject = { fingerprint, receipt: { ...receipt } },
        entry: JsonObject = {
          ...annotation,
          sources: annotation.sources.map((source) => ({ ...source })),
        };
      try {
        await store.commit(
          {
            requestId: "annotate-" + digest([bookId, actorId, input]),
            reads: [{ key: receiptKey, version: 0 }],
            writes: [{ key: receiptKey, data }],
            append: [{ stream: prefix + "annotations", data: entry }],
          },
          () => {
            guard();
            ctx.evidence(input.sources);
          },
        );
      } catch (error) {
        if ((error as { code?: string }).code !== "conflict") throw error;
        const raced = (await store.get(receiptKey, ctx.guard("receipt"))).data;
        if (raced?.fingerprint !== fingerprint) throw error;
        return receiptData(raced.receipt);
      }
      try {
        guard();
      } catch {
        throw new HistoryError(
          "unknown",
          "Annotation committed; query the original request receipt",
        );
      }
      return receipt;
    },
  };
}
