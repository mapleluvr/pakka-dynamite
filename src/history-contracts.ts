import type { JsonValue, RuntimeRecords } from "@pakka/agent";

export type HistoryErrorCode =
  | "invalid"
  | "denied"
  | "conflict"
  | "unavailable"
  | "unknown";
export class HistoryError extends Error {
  readonly code: HistoryErrorCode;
  constructor(code: HistoryErrorCode, message: string) {
    super(message);
    this.name = "HistoryError";
    this.code = code;
  }
}
export interface HistorySource {
  readonly sessionId: string;
  readonly conversationId: string;
  readonly namespace: string;
}
export interface HistoryActor {
  readonly id: string;
  readonly check: () => void;
}
export type HistoryAction = "read" | "edit" | "annotate" | "receipt";
export interface HistoryEvidence {
  readonly artifactId: string;
  readonly version: number;
  readonly locator?: string;
}
export interface HistoryEntity {
  readonly id: string;
  readonly kind: "chapter" | "node" | "edge" | "note" | "clue" | "unresolved";
  readonly title: string;
  readonly text: string;
  readonly sources: readonly HistoryEvidence[];
  readonly links: readonly string[];
}
export interface HistoryEdit {
  readonly requestId: string;
  readonly baseRevision: number;
  readonly title: string;
  readonly changes: readonly {
    readonly kind: "put";
    readonly value: HistoryEntity;
  }[];
}
export interface HistoryReceipt {
  readonly bookId: string;
  readonly actorId: string;
  readonly requestId: string;
  readonly revision: number;
  readonly annotationId?: string;
}
export interface HistoryHead {
  readonly bookId: string;
  readonly revision: number;
  readonly title: string;
  readonly count: number;
}
export interface HistoryPageQuery {
  readonly revision?: number;
  readonly cursor?: string;
  readonly limit?: number;
  readonly maxBytes?: number;
}
export interface HistoryPage<T> {
  readonly revision: number;
  readonly items: readonly T[];
  readonly cursor: string | null;
}
export interface HistoryEntry {
  readonly id: string;
  readonly kind: HistoryEntity["kind"];
  readonly title: string;
  readonly excerpt: string;
}
export interface HistoryAnnotationInput {
  readonly requestId: string;
  readonly revision: number;
  readonly targetId: string;
  readonly text: string;
  readonly sources: readonly HistoryEvidence[];
}
export interface HistoryAnnotation extends HistoryAnnotationInput {
  readonly id: string;
  readonly actorId: string;
}
export interface HistoryVersion {
  readonly revision: number;
  readonly actorId: string;
  readonly requestId: string;
}
export interface HistorySourceContent {
  readonly ref: HistoryEvidence;
  readonly text: string;
  readonly offset: number;
  readonly nextOffset: number | null;
  readonly sources?: readonly HistoryEvidence[];
}
export interface HistoryClient {
  /** Paged provenance candidates; callers deduplicate entity IDs across overlapping source keys. */
  related(
    input: HistoryPageQuery & { readonly ref: HistoryEvidence },
  ): Promise<HistoryPage<HistoryEntry>>;
  observe(): Promise<{
    readonly revision: number;
    readonly annotations: number;
  }>;
  expand(
    input: HistoryPageQuery & {
      readonly revision: number;
      readonly id: string;
    },
  ): Promise<HistoryPage<HistoryEntity>>;
  /** Rechecks an unchanged result returned by this exact client, synchronously at the caller's final publication boundary. */
  checkPublication(result: unknown): void;
  /** Synchronous current-authority check for a bounded publication read set (at most 64 references). */
  checkEvidence(sources: readonly HistoryEvidence[]): void;
  source(input: {
    readonly ref: HistoryEvidence;
    readonly offset?: number;
    readonly limit?: number;
  }): Promise<HistorySourceContent>;
  annotate(input: HistoryAnnotationInput): Promise<HistoryReceipt>;
  annotations(
    query: HistoryPageQuery & { readonly revision: number },
  ): Promise<HistoryPage<HistoryAnnotation>>;
  history(query?: HistoryPageQuery): Promise<HistoryPage<HistoryVersion>>;
  open(revision?: number): Promise<HistoryHead>;
  read(input: {
    readonly revision: number;
    readonly id: string;
  }): Promise<HistoryEntity>;
  list(query?: HistoryPageQuery): Promise<HistoryPage<HistoryEntry>>;
  search(
    query: HistoryPageQuery & { readonly query: string },
  ): Promise<HistoryPage<HistoryEntry>>;
  edit(input: HistoryEdit): Promise<HistoryReceipt>;
  receipt(requestId: string): Promise<HistoryReceipt | null>;
  withAuthority(check: () => void): HistoryClient;
}
export interface HistoryBookOptions {
  readonly records: RuntimeRecords;
  /** Trusted automatic publication seam; stages remain ordinary immutable records writes. */
  readonly commitPublication?: RuntimeRecords["commit"];
  readonly source: HistorySource;
  /** Current source-scoped authorization. Invoked again at publication boundaries. */
  readonly check: (
    actorId: string,
    action: HistoryAction,
    source: HistorySource,
  ) => void;
  /** Exact source/version authority, required for edits that carry evidence. */
  readonly checkEvidence?: (actorId: string, evidence: HistoryEvidence) => void;
  /** Fixed deterministic original-source keys; an overlap is evidence of shared material, not semantic identity. */
  readonly evidenceKeys?: (
    actorId: string,
    evidence: HistoryEvidence,
  ) => Promise<readonly string[]>;
  /** Resolve immutable content identities before admission/reads; checkEvidence remains the final synchronous authority check. */
  readonly validateEvidence?: (
    actorId: string,
    evidence: HistoryEvidence,
  ) => Promise<void>;
  /** An exact authorized immutable source, separate from Book prose. */
  readonly readEvidence?: (
    actorId: string,
    evidence: HistoryEvidence,
  ) => Promise<JsonValue>;
  /** Bounded original-source and navigation ranges, with version-bound child references. */
  readonly readEvidencePage?: (
    actorId: string,
    evidence: HistoryEvidence,
    offset: number,
    limit: number,
  ) => Promise<HistorySourceContent>;
}
export interface HistoryBookService {
  readonly bookId: string;
  connect(actor: HistoryActor): HistoryClient;
}
