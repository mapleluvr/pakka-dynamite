import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import type { ResourceReference } from "@pakka/webui-sdk";
import {
  decodeValue,
  type ExtensionJson,
  type Schema,
} from "@pakka/protocol/extensions";
import type { ConversationRef } from "@pakka/agent";
import type { DynamiteConfig } from "../config.ts";
import type { HistorianConfiguration } from "../settings.ts";
import type {
  ArtifactsInspection,
  ChangesInspection,
} from "../runtime.ts";
import type {
  DetailedExpandResult,
  DetailedSearchResult,
} from "../pakka-adapter.ts";
import type {
  DynamiteBookEntityView,
  DynamiteBookListView,
  DynamiteBookSourceView,
  DynamiteBookStatusView,
  DynamiteConversationListItem,
  DynamiteConversationListView,
  DynamiteProjectionView,
  DynamiteWorkbenchView,
} from "../workbench.ts";
import type { HistoryEntity, HistoryEvidence } from "../history-contracts.ts";
import {
  artifactsResultSchema,
  bookEntitySchema,
  bookListSchema,
  bookSourceSchema,
  bookStatusSchema,
  changesSchema,
  conversationsSchema,
  expandResultSchema,
  projectionSchema,
  searchResultSchema,
  viewSchema,
  sameTarget,
} from "./contract.ts";

export type { ActionKind as RunActionKind } from "./contract.ts";

export type DrawerSelection =
  | {
      kind: "document";
      docId: string;
      version: string;
      title: string;
      entryId?: string;
    }
  | {
      kind: "book-source";
      ref: HistoryEvidence;
      title: string;
    };

export const fmtNum = (n: number) =>
  new Intl.NumberFormat("zh-CN").format(Math.round(n));

export const errorMessage = (error: unknown, fallback = "操作结果暂不可确认") =>
  error instanceof Error && error.message ? error.message : fallback;

const asJson = (value: unknown): ExtensionJson =>
  JSON.parse(JSON.stringify(value)) as ExtensionJson;

function decode<T>(schema: Schema, raw: unknown): T {
  return decodeValue(schema, raw) as unknown as T;
}

export function conversationResourceId(
  target: Pick<ConversationRef, "sessionId" | "conversationId">,
): string {
  return JSON.stringify([target.sessionId, target.conversationId]);
}

export function toConversationResource(
  target: Pick<ConversationRef, "sessionId" | "conversationId">,
): ResourceReference {
  return {
    source: "pakka",
    type: "conversation",
    id: conversationResourceId(target),
  };
}

export function parseConversationResource(
  resource?: ResourceReference,
): { sessionId: string; conversationId: string } | null {
  if (!resource || resource.source !== "pakka" || resource.type !== "conversation") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(resource.id);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0] &&
      parsed[1]
    ) {
      return { sessionId: parsed[0], conversationId: parsed[1] };
    }
  } catch {
    return null;
  }
  return null;
}

export function sameConversation(
  a?: Pick<ConversationRef, "sessionId" | "conversationId"> | null,
  b?: Pick<ConversationRef, "sessionId" | "conversationId"> | null,
): boolean {
  return !!a && !!b && a.sessionId === b.sessionId && a.conversationId === b.conversationId;
}

/** Module-local toggle coordinator linking a conversation's resident capsule with its open utility pane. */
const openPaneClosers = new Map<string, () => void>();
const paneListeners = new Set<() => void>();

export function registerOpenPane(resourceId: string, close: () => void): () => void {
  openPaneClosers.set(resourceId, close);
  for (const fn of paneListeners) fn();
  return () => {
    if (openPaneClosers.get(resourceId) === close) {
      openPaneClosers.delete(resourceId);
      for (const fn of paneListeners) fn();
    }
  };
}

export function getOpenPaneCloser(resourceId: string): (() => void) | undefined {
  return openPaneClosers.get(resourceId);
}

export function subscribeOpenPanes(listener: () => void): () => void {
  paneListeners.add(listener);
  return () => paneListeners.delete(listener);
}

/**
 * Draft & pending-save storage key scoped by authenticated person + Conversation.
 * Only non-secret editor drafts and pending requestIds are stored; tokens are never persisted.
 */
export function draftStorageKey(
  personId: string,
  target: Pick<ConversationRef, "sessionId" | "conversationId">,
): string {
  return `pakka.dynamite.v2.${encodeURIComponent(personId)}.${encodeURIComponent(target.sessionId)}.${encodeURIComponent(target.conversationId)}`;
}

async function invoke(
  bindings: ExtensionServiceBinding,
  signal: AbortSignal,
  action: string,
  input: ExtensionJson = {},
  requestId?: string,
): Promise<unknown> {
  const combined = AbortSignal.any([signal, bindings.signal]);
  const op = await bindings.call(action, input, {
    ...(requestId ? { requestId } : {}),
    signal: combined,
  });
  combined.throwIfAborted();
  if (op.state !== "done") {
    throw new Error("操作结果未知，请按原请求核对，切勿重复提交。");
  }
  return op.value;
}

export function createDynamiteRpc(
  bindings: ExtensionServiceBinding,
  signal: AbortSignal,
) {
  return {
    async listConversations(query = ""): Promise<DynamiteConversationListView> {
      const raw = await invoke(
        bindings,
        signal,
        "conversations",
        query ? { query } : {},
      );
      return decode<DynamiteConversationListView>(conversationsSchema, raw);
    },
    async view(modelQuery = ""): Promise<DynamiteWorkbenchView> {
      const raw = await invoke(bindings, signal, "view", { modelQuery });
      const parsed = decode<DynamiteWorkbenchView>(viewSchema, raw);
      if (
        bindings.target && !sameTarget(parsed.target, bindings.target)
      ) {
        throw new Error("Conversation 身份已改变，请重新选择或刷新。");
      }
      return parsed;
    },
    async projection(offset = 0, limit = 64): Promise<DynamiteProjectionView> {
      const raw = await invoke(bindings, signal, "projection", { offset, limit });
      return decode<DynamiteProjectionView>(projectionSchema, raw);
    },
    async changes(): Promise<ChangesInspection> {
      const raw = await invoke(bindings, signal, "changes", {});
      return decode<ChangesInspection>(changesSchema, raw);
    },
    async search(input: {
      query: string;
      mode?: "lexical" | "exact";
      limit?: number;
      maxChars?: number;
      cursor?: string;
      includeResident?: boolean;
    }): Promise<DetailedSearchResult> {
      const raw = await invoke(bindings, signal, "search", asJson(input));
      return decode<DetailedSearchResult>(searchResultSchema, raw);
    },
    async expand(input: {
      id: string;
      version: string;
      offset?: number;
      limit?: number;
    }): Promise<DetailedExpandResult> {
      const raw = await invoke(bindings, signal, "expand", asJson(input));
      return decode<DetailedExpandResult>(expandResultSchema, raw);
    },
    async artifacts(offset = 0, limit = 16): Promise<ArtifactsInspection> {
      const raw = await invoke(bindings, signal, "artifacts", { offset, limit });
      return decode<ArtifactsInspection>(artifactsResultSchema, raw);
    },
    async bookStatus(): Promise<DynamiteBookStatusView> {
      const raw = await invoke(bindings, signal, "book-status", {});
      return decode<DynamiteBookStatusView>(bookStatusSchema, raw);
    },
    async bookList(input: {
      revision?: number;
      kind?: HistoryEntity["kind"];
      query?: string;
      cursor?: string;
      limit?: number;
    } = {}): Promise<DynamiteBookListView> {
      const raw = await invoke(bindings, signal, "book-list", asJson(input));
      return decode<DynamiteBookListView>(bookListSchema, raw);
    },
    async bookEntity(revision: number, id: string): Promise<DynamiteBookEntityView> {
      const raw = await invoke(bindings, signal, "book-entity", { revision, id });
      return decode<DynamiteBookEntityView>(bookEntitySchema, raw);
    },
    async bookSource(
      ref: HistoryEvidence,
      offset = 0,
      limit = 8000,
    ): Promise<DynamiteBookSourceView> {
      const raw = await invoke(
        bindings,
        signal,
        "book-source",
        asJson({ ref, offset, limit }),
      );
      return decode<DynamiteBookSourceView>(bookSourceSchema, raw);
    },
  };
}

export type FieldDiffRow = {
  key: string;
  label: string;
  before: string;
  after: string;
};

const FIELD_LABELS: Record<string, string> = {
  enabled: "启用 Dynamite",
  applicationMode: "普通应用模式",
  forceThresholdPercentage: "Force-Compact 线",
  autoCompress: "后台自动生成摘要",
  sidekick: "整理提示 (Sidekick)",
  threshold: "普通触发水位线",
  protectedTail: "尾部保护区",
  queueThresholdTokens: "移出队列阈值",
  compressionWindowTokens: "目标压缩窗口",
  compressionMaxWindowTokens: "单窗上限",
  compressionMaxOutputTokens: "摘要输出上限",
  compressionFormat: "摘要产物格式",
  compressionModel: "主压缩模型",
  compressionThinkingLevel: "压缩思考档位",
  compressionFallbackModels: "备选压缩模型",
  compressionFallbackToSessionModel: "回退到对话主模型",
  compressionContextSteps: "附带前文步数",
  compressionAttemptsPerModel: "单模型最大尝试",
  compressionInstructions: "压缩补充指令",
  "history.modelKey": "History Book 模型",
  "history.maxCalls": "History 单批最大调用",
  "history.maxAttempts": "History 单批最大尝试",
};

function fmtValue(key: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "未设置";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (key === "applicationMode") {
    return value === "only-force-push"
      ? "only-force-push（默认）"
      : "automatic（关闭 ctx_compress）";
  }
  if (key === "forceThresholdPercentage" && typeof value === "number") {
    return `${value}%`;
  }
  if (key === "threshold" && typeof value === "object") {
    const t = value as DynamiteConfig["threshold"];
    return t.mode === "percentage" ? `${t.percentage}%` : `${fmtNum(t.tokens)} tok`;
  }
  if (key === "protectedTail" && typeof value === "object") {
    const p = value as DynamiteConfig["protectedTail"];
    return `最近 ${p.steps} 步 / ${fmtNum(p.tokens)} tok`;
  }
  if (Array.isArray(value)) return value.length ? value.join(", ") : "无";
  if (typeof value === "number") return fmtNum(value);
  const text = String(value);
  return text.length > 72 ? text.slice(0, 71) + "…" : text;
}

export function diffSettings(
  baseConfig: DynamiteConfig,
  baseHistory: HistorianConfiguration | null,
  nextConfig: DynamiteConfig,
  nextHistory: HistorianConfiguration | null,
  invalid: readonly string[] = [],
): FieldDiffRow[] {
  const rows: FieldDiffRow[] = [];
  const incomplete = new Set(invalid.map(key => key.startsWith("protectedTail.") ? "protectedTail" : key));
  const configKeys: (keyof DynamiteConfig)[] = [
    "enabled",
    "applicationMode",
    "forceThresholdPercentage",
    "autoCompress",
    "sidekick",
    "threshold",
    "protectedTail",
    "queueThresholdTokens",
    "compressionFormat",
    "compressionModel",
    "compressionThinkingLevel",
    "compressionFallbackModels",
    "compressionFallbackToSessionModel",
    "compressionWindowTokens",
    "compressionMaxWindowTokens",
    "compressionMaxOutputTokens",
    "compressionContextSteps",
    "compressionAttemptsPerModel",
    "compressionInstructions",
  ];
  for (const key of configKeys) {
    const a = baseConfig[key];
    const b = nextConfig[key];
    if (incomplete.has(key) || JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) {
      rows.push({
        key,
        label: FIELD_LABELS[key] ?? key,
        before: fmtValue(key, a),
        after: incomplete.has(key) ? "待修正" : fmtValue(key, b),
      });
    }
  }
  for (const field of ["modelKey", "maxCalls", "maxAttempts"] as const) {
    const a = baseHistory?.[field] ?? null;
    const b = nextHistory?.[field] ?? null;
    const k = `history.${field}`;
    if (incomplete.has(k) || a !== b) {
      rows.push({
        key: k,
        label: FIELD_LABELS[k] ?? k,
        before: fmtValue(k, a),
        after: incomplete.has(k) ? "待修正" : fmtValue(k, b),
      });
    }
  }
  return rows;
}

export function conversationOptionLabel(item: DynamiteConversationListItem): string {
  const parts = [item.name || item.ref.key || item.ref.conversationId];
  if (!item.available) {
    parts.push("未装配");
  } else if (item.summary) {
    const pct =
      item.summary.occupancyPercent !== null
        ? `${Math.round(item.summary.occupancyPercent)}%`
        : "未测量";
    parts.push(pct);
    parts.push(
      item.summary.applicationMode === "automatic" ? "auto" : "force-only",
    );
  }
  if (item.archived) parts.push("已归档");
  return parts.join(" · ");
}

export function shortSpanRange(
  from: number | null,
  to: number | null,
  fallbackCount: number,
): string {
  if (from === null && to === null) return `${fallbackCount} 条`;
  if (from === to || to === null) return `#${from}`;
  if (from === null) return `#${to}`;
  return `#${from}–#${to}`;
}
