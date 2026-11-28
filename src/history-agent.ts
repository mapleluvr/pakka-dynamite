import type {
  ConversationRef,
  HostOptions,
  Runtime,
  ToolInvocationScope,
  JsonObject,
} from "@pakka/agent";
import type {
  HistoryActor,
  HistoryBookService,
  HistoryClient,
  HistoryPageQuery,
} from "./history-contracts.ts";
import { parseHistoryEdit } from "./history-book.ts";
import { parseAnnotation } from "./history-sections.ts";
import { HistoryError } from "./history-contracts.ts";
import { integer, object, text } from "./history-tree.ts";
type Tool = NonNullable<HostOptions["tools"]>[number];
export function bindHistoryInvocation(
  binding: {
    runtime: Runtime;
    source: ConversationRef;
    service: HistoryBookService;
    actor: HistoryActor;
  },
  scope: ToolInvocationScope,
): HistoryClient {
  const source = structuredClone(binding.source),
    catalog = binding.runtime.catalog({
      namespace: "history.invocations",
      maxPending: 1,
    });
  return binding.service
    .connect(binding.actor)
    .withAuthority(() => catalog.checkInvocation(source, scope));
}
const id = { type: "string", minLength: 1, maxLength: 256 },
  revision = { type: "integer", minimum: 1 };
const page = {
  revision,
  cursor: { type: "string", maxLength: 2048 },
  limit: { type: "integer", minimum: 1, maximum: 64 },
  maxBytes: { type: "integer", minimum: 4096, maximum: 262144 },
};
const reference = {
  type: "object",
  properties: {
    artifactId: id,
    version: revision,
    locator: { type: "string", maxLength: 512 },
  },
  required: ["artifactId", "version"],
  additionalProperties: false,
};
const definitions: readonly [string, string, JsonObject, readonly string[]][] =
  [
    [
      "history_related",
      "Find fixed-version entries sharing original evidence. Deduplicate entry IDs across overlapping pages; overlap is not identity or causality.",
      { ...page, ref: reference },
      ["ref"],
    ],
    [
      "history_observe",
      "Read small Book and annotation revision markers.",
      {},
      [],
    ],
    [
      "history_expand",
      "Page the immediate links of one fixed-version graph or node.",
      { ...page, id },
      ["revision", "id"],
    ],
    [
      "history_source",
      "Read an exact authorized source as bounded JSON text, preserving Unicode offsets.",
      {
        ref: reference,
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 16384 },
      },
      ["ref"],
    ],
    [
      "history_open",
      "Read Book head or a fixed version without starting inference.",
      { revision },
      [],
    ],
    [
      "history_list",
      "Browse Book entries; follow every cursor, including empty pages.",
      page,
      [],
    ],
    [
      "history_search",
      "Search the authorized Book; results retain a fixed revision.",
      { ...page, query: id },
      ["query"],
    ],
    [
      "history_read",
      "Read one exact Book entry version; source references do not grant access.",
      { revision, id },
      ["revision", "id"],
    ],
    [
      "history_edit",
      "Commit a bounded Book revision. Preserve requestId; reconcile an unknown result before retrying.",
      {
        requestId: id,
        baseRevision: { type: "integer", minimum: 0 },
        title: { type: "string", maxLength: 512 },
        changes: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: { type: "object" },
        },
      },
      ["requestId", "baseRevision", "title", "changes"],
    ],
    ["history_versions", "Browse immutable Book revision history.", page, []],
    [
      "history_annotations",
      "Read independently versioned notes on an exact Book revision.",
      page,
      ["revision"],
    ],
    [
      "history_annotate",
      "Append a later note without changing the Book revision. Preserve the original requestId.",
      {
        requestId: id,
        revision,
        targetId: id,
        text: { type: "string", maxLength: 16384 },
        sources: { type: "array", maxItems: 64, items: { type: "object" } },
      },
      ["requestId", "revision", "targetId", "text", "sources"],
    ],
    [
      "history_lookup",
      "Lookup your original edit or annotation receipt.",
      { requestId: id },
      ["requestId"],
    ],
  ];
async function dispatch(
  client: HistoryClient,
  name: string,
  raw: unknown,
): Promise<unknown> {
  object(raw);
  const definition = definitions.find((x) => x[0] === name)!;
  if (Object.keys(raw).some((key) => !Object.hasOwn(definition[2], key)))
    throw new HistoryError("invalid", "Unexpected History tool field");
  switch (name) {
    case "history_related": {
      object(raw.ref);
      text(raw.ref.artifactId);
      integer(raw.ref.version, 1);
      if (raw.ref.locator !== undefined) text(raw.ref.locator, 512);
      return client.related({
        ...raw,
        ref: {
          artifactId: raw.ref.artifactId,
          version: raw.ref.version,
          ...(raw.ref.locator === undefined
            ? {}
            : { locator: raw.ref.locator }),
        },
      });
    }
    case "history_observe":
      return client.observe();
    case "history_expand":
      integer(raw.revision, 1);
      text(raw.id, 160);
      return client.expand({ ...raw, revision: raw.revision, id: raw.id });
    case "history_source": {
      object(raw.ref);
      text(raw.ref.artifactId);
      integer(raw.ref.version, 1);
      if (raw.ref.locator !== undefined) text(raw.ref.locator, 512);
      if (raw.offset !== undefined) integer(raw.offset);
      if (raw.limit !== undefined) integer(raw.limit, 1);
      return client.source({
        ref: {
          artifactId: raw.ref.artifactId,
          version: raw.ref.version,
          ...(raw.ref.locator === undefined
            ? {}
            : { locator: raw.ref.locator }),
        },
        offset: raw.offset,
        limit: raw.limit,
      });
    }
    case "history_open":
      if (raw.revision !== undefined) integer(raw.revision, 1);
      return client.open(raw.revision);
    case "history_list":
      return client.list(raw as HistoryPageQuery);
    case "history_search":
      text(raw.query, 256);
      return client.search({ ...raw, query: raw.query });
    case "history_read":
      integer(raw.revision, 1);
      text(raw.id, 160);
      return client.read({ revision: raw.revision, id: raw.id });
    case "history_versions":
      return client.history(raw as HistoryPageQuery);
    case "history_annotate":
      return client.annotate(parseAnnotation(raw));
    case "history_annotations":
      integer(raw.revision, 1);
      return client.annotations({ ...raw, revision: raw.revision });
    case "history_edit":
      return client.edit(parseHistoryEdit(raw));
    case "history_lookup":
      text(raw.requestId);
      return client.receipt(raw.requestId);
    default:
      throw new HistoryError("invalid", "Unknown History tool");
  }
}
export function createHistoryTools(options: {
  resolve(scope: ToolInvocationScope): HistoryClient | Promise<HistoryClient>;
  timeoutMs?: number;
}): {
  readonly tools: readonly Tool[];
  readonly instructions: string;
  revoke(): void;
} {
  const resolve = options.resolve,
    timeoutMs = options.timeoutMs ?? 30000;
  if (typeof resolve !== "function")
    throw new HistoryError("invalid", "Trusted invocation resolver required");
  integer(timeoutMs, 1);
  if (timeoutMs > 120000)
    throw new HistoryError("invalid", "Invalid tool timeout");
  let revoked = false;
  const tools: Tool[] = definitions.map(
    ([name, description, properties, required]) => ({
      name,
      description,
      parameters: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
      async execute(input, signal, scope) {
        let active = true,
          timer: ReturnType<typeof setTimeout> | undefined,
          cancel: (() => void) | undefined,
          client: HistoryClient | undefined;
        const check = () => {
          if (!active || revoked || signal?.aborted)
            throw new HistoryError("denied", "History invocation ended");
        };
        try {
          check();
          if (!scope)
            throw new HistoryError("denied", "Native invocation required");
          const interrupted = new Promise<never>((_, reject) => {
            cancel = () => {
              active = false;
              reject(
                new HistoryError(
                  "unknown",
                  "History request interrupted; lookup its original receipt",
                ),
              );
            };
            timer = setTimeout(cancel, timeoutMs);
            timer.unref();
            signal?.addEventListener("abort", cancel, { once: true });
          });
          const operation = Promise.resolve().then(async () => {
            client = (await resolve(scope)).withAuthority(check);
            check();
            const result = await dispatch(client, name, structuredClone(input));
            try {
              check();
            } catch {
              throw new HistoryError(
                "unknown",
                "History result could not be published; lookup its original receipt",
              );
            }
            return result;
          });
          const value = await Promise.race([operation, interrupted]);
          try {
            check();
          } catch {
            throw new HistoryError(
              "unknown",
              "History result could not be published; lookup its original receipt",
            );
          }
          if (!client)
            throw new HistoryError(
              "unknown",
              "History client binding unavailable",
            );
          client.checkPublication(value);
          return JSON.stringify({ status: "ok", value });
        } catch (e) {
          return JSON.stringify(
            e instanceof HistoryError
              ? { status: e.code, message: e.message }
              : {
                  status: "unknown",
                  message:
                    "History result unconfirmed; lookup its original receipt",
                },
          );
        } finally {
          active = false;
          if (timer) clearTimeout(timer);
          if (cancel) signal?.removeEventListener("abort", cancel);
        }
      },
    }),
  );
  return Object.freeze({
    tools: Object.freeze(tools.map((tool) => Object.freeze(tool))),
    instructions:
      "Use history_open/list/search/read for Dynamite History Book. Follow cursors at the returned revision; read source references only through authorized ports. Use history_edit to create a new version; preserve requestId and history_lookup after an unknown response. Book read/edit does not run Historian or require Memo.",
    revoke() {
      revoked = true;
    },
  });
}
