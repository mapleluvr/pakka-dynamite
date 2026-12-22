import { useEffect, useState } from "react";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type { DetailedExpandResult } from "../pakka-adapter.ts";
import type { DynamiteBookSourceView } from "../workbench.ts";
import {
  errorMessage,
  type DrawerSelection,
  type createDynamiteRpc,
} from "./client.ts";

type Rpc = ReturnType<typeof createDynamiteRpc>;

export function Glyph({ name }: { name: "close" | "refresh" | "settings" | "layers" | "book" }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === "close" && <path d="m6 6 12 12M18 6 6 18" />}
      {name === "refresh" && <path d="M20 10a8 8 0 1 0-.8 6 M20 4v6h-6" />}
      {name === "settings" && (
        <>
          <path d="m9 3-.6 2.4-2.1 1.2L4 6l-2 3.5 1.7 1.8v2.4L2 15.5 4 19l2.3-.6 2.1 1.2L9 22h4l.6-2.4 2.1-1.2 2.3.6 2-3.5-1.7-1.8v-2.4L20 9.5 18 6l-2.3.6-2.1-1.2L13 3Z" />
          <circle cx="11" cy="12.5" r="3" />
        </>
      )}
      {name === "layers" && <path d="m12 3 9 4.5-9 4.5L3 7.5 12 3Zm-9 9 9 4.5 9-4.5M3 16.5 12 21l9-4.5" />}
      {name === "book" && (
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22.5V5.5Zm0 14A2.5 2.5 0 0 1 6.5 17H20" />
      )}
    </svg>
  );
}

/** Fixed-version UTF-16 readback drawer for both ctx_expand and History Book split-auth sources (0 model calls). */
export function SourceDrawer({
  selection,
  rpc,
  onClose,
  onLocateConversation,
  onSelectChildSource,
  compact = false,
}: {
  selection: DrawerSelection | null;
  rpc: Rpc | null;
  onClose: () => void;
  onLocateConversation?: () => void;
  onSelectChildSource?: (ref: { artifactId: string; version: number; locator?: string }) => void;
  compact?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [doc, setDoc] = useState<DetailedExpandResult | null>(null);
  const [sourceResult, setSourceResult] = useState<DynamiteBookSourceView | null>(null);

  const selectionKey = selection
    ? selection.kind === "document"
      ? `doc:${selection.docId}:${selection.version}`
      : `src:${selection.ref.artifactId}:${selection.ref.version}:${selection.ref.locator ?? ""}`
    : "";

  useEffect(() => {
    setErr("");
    setDoc(null);
    setSourceResult(null);
    if (!selection || !rpc) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        if (selection.kind === "document") {
          const loaded = await rpc.expand({
            id: selection.docId,
            version: selection.version,
            offset: 0,
            limit: 6000,
          });
          if (!cancelled) setDoc(loaded);
        } else {
          const loaded = await rpc.bookSource(selection.ref, 0, 6000);
          if (!cancelled) setSourceResult(loaded);
        }
      } catch (reason) {
        if (!cancelled) setErr(errorMessage(reason, "固定版本来源读取失败，请刷新检索后重试。"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectionKey, rpc]);

  if (!selection) return null;

  async function loadMore() {
    if (!rpc || !selection || loadingMore) return;
    setLoadingMore(true);
    setErr("");
    try {
      if (selection.kind === "document" && doc?.nextOffset != null) {
        const next = await rpc.expand({
          id: doc.id,
          version: doc.version,
          offset: doc.nextOffset,
          limit: 6000,
        });
        setDoc({ ...next, text: doc.text + next.text, offset: doc.offset });
      } else if (
        selection.kind === "book-source" &&
        sourceResult?.status === "ok" &&
        sourceResult.content.nextOffset != null
      ) {
        const next = await rpc.bookSource(
          sourceResult.content.ref,
          sourceResult.content.nextOffset,
          6000,
        );
        if (next.status === "ok") {
          setSourceResult({
            status: "ok",
            content: {
              ...next.content,
              text: sourceResult.content.text + next.content.text,
              offset: sourceResult.content.offset,
            },
          });
        } else {
          setSourceResult(next);
        }
      }
    } catch (reason) {
      setErr(errorMessage(reason, "继续展开失败"));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <aside
      className={compact ? "dyn-drawer dyn-drawer-inline" : "dyn-drawer"}
      aria-label="固定版本来源核验抽屉"
    >
      <div className="dyn-drawer-head">
        <div className="dyn-min-0">
          <div className="dyn-drawer-kicker">
            {selection.kind === "document"
              ? "ctx_expand · 固定版本回读（0 模型调用）"
              : "book.source · 独立鉴权来源回读（0 模型调用）"}
          </div>
          <h4>{selection.title}</h4>
        </div>
        <button
          type="button"
          className="dyn-icon-btn"
          aria-label="关闭来源抽屉"
          onClick={onClose}
        >
          <Glyph name="close" />
        </button>
      </div>

      <div className="dyn-drawer-body">
        {loading && <p className="dyn-sec-sub">正在按固定版本读取…</p>}
        {err && (
          <div className="dyn-verdict" data-tone="err">
            <div className="dyn-verdict-copy">
              <h2>无法读取固定版本</h2>
              <p>{err}</p>
            </div>
          </div>
        )}

        {doc && (
          <>
            <div className="dyn-drawer-meta">
              <span className="dyn-badge" data-tone="outline">
                {doc.kind.toUpperCase()}
              </span>
              <span className="dyn-badge" data-tone={doc.resident ? "ok" : "outline"}>
                {doc.resident
                  ? "当前驻留"
                  : doc.reduced
                    ? "已移出 (reduced)"
                    : doc.coveredByBlockId !== null
                      ? `由 B-${doc.coveredByBlockId} 覆盖`
                      : "未驻留"}
              </span>
              <span
                className="dyn-badge"
                data-tone={doc.sourceStatus === "stale" ? "warn" : "info"}
              >
                sourceStatus: {doc.sourceStatus}
              </span>
            </div>
            {doc.sourceStatus === "stale" && (
              <div className="dyn-residual-note">
                来源版本与旧摘要生成时不一致（stale）。请以当前固定版本原文为准；结构未变也不自动等同于语义仍适用。
              </div>
            )}
            {doc.reduced && (
              <p className="dyn-sec-sub">
                此条目仅被移出后续请求以节省窗口，原文保留于宿主持久化存储；
                <strong>reduced 不构成内容错误判定</strong>。
              </p>
            )}
            <div className="dyn-mono dyn-meta-line">
              id={doc.id} · v={doc.version.slice(0, 12)} · utf16[{doc.offset}..
              {doc.offset + doc.text.length}/{doc.totalLength}]
            </div>
            <pre className="dyn-excerpt">{doc.text || "（空文本）"}</pre>
            {doc.nextOffset !== null && (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                <UiIcon name="expand" />
                <span>
                  {loadingMore ? "加载中…" : `继续展开（nextOffset=${doc.nextOffset}）`}
                </span>
              </button>
            )}
            {onLocateConversation && (
              <button
                type="button"
                className="dyn-btn"
                data-kind="ghost"
                onClick={onLocateConversation}
              >
                <UiIcon name="link" />
                <span>打开对应对话</span>
              </button>
            )}
          </>
        )}

        {sourceResult && sourceResult.status !== "ok" && (
          <div
            className="dyn-verdict"
            data-tone={sourceResult.status === "forbidden" ? "err" : "warn"}
          >
            <div className="dyn-verdict-copy">
              <h2>
                {sourceResult.status === "forbidden"
                  ? "无权读取原消息（forbidden）"
                  : sourceResult.status === "unloaded"
                    ? "原 Session 当前未加载（unloaded）"
                    : "所引固定版本已不可得（unavailable）"}
              </h2>
              <p>{sourceResult.message}</p>
              <div className="dyn-mono dyn-meta-line">
                ref: {sourceResult.ref.artifactId.slice(0, 18)} · v{sourceResult.ref.version}
                {sourceResult.ref.locator ? ` · ${sourceResult.ref.locator}` : ""}
              </div>
            </div>
          </div>
        )}

        {sourceResult && sourceResult.status === "ok" && (
          <>
            <div className="dyn-drawer-meta">
              <span className="dyn-badge" data-tone="ok">
                已鉴权来源
              </span>
              <span className="dyn-badge" data-tone="info">
                v{sourceResult.content.ref.version}
              </span>
            </div>
            <div className="dyn-mono dyn-meta-line">
              artifact={sourceResult.content.ref.artifactId.slice(0, 18)}
              {sourceResult.content.ref.locator ? ` · ${sourceResult.content.ref.locator}` : ""} ·
              offset={sourceResult.content.offset}..
              {sourceResult.content.offset + sourceResult.content.text.length}
            </div>
            <pre className="dyn-excerpt">{sourceResult.content.text || "（空内容）"}</pre>
            {sourceResult.content.nextOffset !== null && (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                <UiIcon name="expand" />
                <span>
                  {loadingMore
                    ? "加载中…"
                    : `继续展开（nextOffset=${sourceResult.content.nextOffset}）`}
                </span>
              </button>
            )}
            {sourceResult.content.sources.length > 0 && onSelectChildSource && (
              <div className="dyn-child-sources">
                <div className="dyn-sec-sub">关联子来源引用（固定版本）：</div>
                {sourceResult.content.sources.map((child, idx) => (
                  <button
                    key={`${child.artifactId}:${child.version}:${child.locator ?? idx}`}
                    type="button"
                    className="dyn-source-btn"
                    onClick={() => onSelectChildSource(child)}
                  >
                    <span className="dyn-mono">
                      {child.artifactId.slice(0, 14)} · v{child.version}
                      {child.locator ? ` · ${child.locator}` : ""}
                    </span>
                    <UiIcon name="chevron" />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <div className="dyn-drawer-foot">
        <span>只读回读 · 不修改对话历史</span>
        <span>0 模型调用</span>
      </div>
    </aside>
  );
}
