import { useEffect, useState, type ReactNode } from "react";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type {
  ArtifactsInspection,
  ChangesInspection,
  ProjectionSpanKind,
} from "../runtime.ts";
import type { DetailedSearchResult } from "../pakka-adapter.ts";
import type {
  DynamiteBookEntityView,
  DynamiteBookListView,
  DynamiteBookStatusView,
  DynamiteProjectionView,
  DynamiteWorkbenchView,
} from "../workbench.ts";
import type { HistoryEntity } from "../history-contracts.ts";
import {
  errorMessage,
  fmtNum,
  shortSpanRange,
  type DrawerSelection,
  type RunActionKind,
  type createDynamiteRpc,
} from "./client.ts";
import { P2GraphSvg } from "./P2GraphSvg.tsx";
import { Glyph } from "./SourceDrawer.tsx";

type Rpc = ReturnType<typeof createDynamiteRpc>;

const SPAN_KIND_LABEL: Record<ProjectionSpanKind, string> = {
  p1: "P1 摘要驻留",
  raw: "原文驻留",
  reduced: "已移出",
  "queued-compress": "待应用压缩",
  "queued-reduce": "待应用移出",
  "residual-pending": "残余将恢复原文",
  "raw-blocked": "达到整理线",
  protected: "尾部保护",
  boundary: "宿主边界",
};

const BOOK_KIND_LABEL: Record<HistoryEntity["kind"], string> = {
  chapter: "章节",
  node: "节点",
  edge: "关系",
  note: "注释",
  clue: "线索",
  unresolved: "未决",
};

function highlightMatch(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="dyn-mark">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

/** Overview & Residency Timeline + Pending Queue + Sidekick (0 model calls on read). */
export function OverviewTab({
  projection,
  changes,
  view,
  compact = false,
  selectedDocId,
  onSelectDoc,
  onLoadMoreSpans,
  onRunAction,
  busyAction,
}: {
  projection: DynamiteProjectionView | null;
  changes: ChangesInspection | null;
  view: DynamiteWorkbenchView | null;
  compact?: boolean;
  selectedDocId: string | null;
  onSelectDoc: (sel: DrawerSelection) => void;
  onLoadMoreSpans?: () => void;
  onRunAction: (kind: RunActionKind) => Promise<void>;
  busyAction: boolean;
}) {
  if (!projection) return <p className="dyn-sec-sub">正在读取驻留投影…</p>;
  const canManage = !!view?.canConfigure && projection.available;
  const occ = projection.occupancy;
  const windowTokens = occ?.contextWindow ?? 0;
  const occPct = occ ? occ.percent : null;
  const thresholdPct =
    projection.threshold.mode === "percentage"
      ? projection.threshold.percentage
      : windowTokens > 0
        ? Math.min(80, (projection.threshold.tokens / windowTokens) * 100)
        : 65;
  const forcePct = projection.forceThresholdPercentage;

  const p1Tokens = projection.spans
    .filter((s) => s.kind === "p1")
    .reduce((sum, s) => sum + s.residentTokens, 0);
  const queuedTokens = projection.spans
    .filter(
      (s) =>
        s.kind === "queued-compress" ||
        s.kind === "queued-reduce" ||
        s.kind === "residual-pending",
    )
    .reduce((sum, s) => sum + s.residentTokens, 0);
  const protectedTokens = projection.spans
    .filter((s) => s.kind === "protected")
    .reduce((sum, s) => sum + s.residentTokens, 0);
  const rawTokens = projection.spans
    .filter((s) => s.kind === "raw" || s.kind === "raw-blocked" || s.kind === "boundary")
    .reduce((sum, s) => sum + s.residentTokens, 0);
  const visibleTokens = p1Tokens + queuedTokens + protectedTokens + rawTokens;
  const overheadTokens = occ ? Math.max(0, occ.tokens - visibleTokens) : 0;
  const meterDenom = Math.max(windowTokens, overheadTokens + visibleTokens, 1);

  const actionableChanges =
    (changes?.compressions.filter((c) => c.applicable).length ?? 0) +
    (changes?.reduces.filter((r) => r.countable).length ?? 0) +
    (projection.applicationMode === "automatic"
      ? (changes?.backgroundCandidates.length ?? 0)
      : 0);

  // Single conclusion verdict + single primary action.
  const verdict = !projection.enabled
    ? {
        tone: "info",
        title: "Dynamite 当前已停用",
        desc: "保留历史 sidecar 记录；请求投影直接透传原文。",
        primary: null as { label: string; kind: RunActionKind } | null,
      }
    : projection.forceOver
      ? {
          tone: "err",
          title: `估算达到整理线（${fmtNum(projection.requestEstimate)} / ${fmtNum(projection.forceLimitTokens ?? 0)} tok）`,
          desc:
            projection.blocks.candidateCount > 0
              ? `有 ${projection.blocks.candidateCount} 个后台候选，发送前会重新核对可用材料与请求容量。`
              : "暂无就绪的后台摘要。若实际输入超限，将按保护范围尝试裁切早期历史。",
          primary: null,
        }
      : projection.compression === "in flight"
        ? {
            tone: "info",
            title: "后台压缩运行中",
            desc: "当前批次正在生成候选产物，不会阻塞只读检查或原文检索。",
            primary: canManage ? { label: "取消压缩", kind: "cancel" as const } : null,
          }
        : actionableChanges > 0
          ? {
              tone: "warn",
              title: `${actionableChanges} 项待定变更可立即应用`,
              desc:
                projection.applicationMode === "only-force-push"
                  ? "only-force-push 模式下，flush 仅应用 Agent 主动提交的 ctx_compress / ctx_reduce；后台 P1 留待 Force-Compact。"
                  : "automatic 模式下，flush 将一并应用就绪的后台 P1 摘要。",
              primary: canManage ? { label: "立即应用 (flush)", kind: "flush" as const } : null,
            }
          : {
              tone: "ok",
              title:
                occPct !== null
                  ? `窗口占用 ${occPct.toFixed(1)}% · 运行平稳`
                  : "尚无计费测量 · 已就绪",
              desc:
                projection.applicationMode === "only-force-push"
                  ? `模式：only-force-push（ctx_compress 已启用${forcePct !== null ? ` · Force 线 ${forcePct}%` : ""}）`
                  : `模式：automatic（ctx_compress 已关闭${forcePct !== null ? ` · Force 线 ${forcePct}%` : ""}）`,
              primary: canManage
                ? { label: "手动生成摘要", kind: "compress" as const }
                : null,
            };

  return (
    <>
      <div className="dyn-verdict" data-tone={verdict.tone}>
        <div className="dyn-verdict-copy">
          <h2>{verdict.title}</h2>
          <p>{verdict.desc}</p>
        </div>
        {verdict.primary && (
          <div className="dyn-verdict-actions">
            <button
              type="button"
              className="dyn-btn"
              data-kind="primary"
              disabled={busyAction}
              onClick={() => void onRunAction(verdict.primary!.kind)}
            >
              {busyAction ? "执行中…" : verdict.primary.label}
            </button>
            {!compact && view?.status?.lastFailure && canManage && (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={busyAction}
                onClick={() => void onRunAction("recover")}
              >
                恢复挂起工作
              </button>
            )}
          </div>
        )}
      </div>

      <div className="dyn-kpis">
        <div className="dyn-kpi">
          <span>当前占用</span>
          <strong>{occPct !== null ? `${occPct.toFixed(1)}%` : "—"}</strong>
          <small>
            {occ ? `${fmtNum(occ.tokens)} / ${fmtNum(occ.contextWindow)}` : "等待首次测量"}
          </small>
        </div>
        <div className="dyn-kpi">
          <span>已提交摘要块</span>
          <strong>{projection.blocks.committedCount}</strong>
          <small>
            {projection.blocks.committedIds.length > 0
              ? projection.blocks.committedIds
                  .slice(0, 4)
                  .map((id) => `B-${id}`)
                  .join(" / ")
              : `候选 ${projection.blocks.candidateCount} 块`}
          </small>
        </div>
        <div className="dyn-kpi">
          <span>待应用队列</span>
          <strong>{projection.queue.count}</strong>
          <small>{fmtNum(projection.queue.tokens)} tok</small>
        </div>
        {!compact && (
          <div className="dyn-kpi">
            <span>Force 估算</span>
            <strong>{fmtNum(projection.requestEstimate)}</strong>
            <small>
              {projection.forceLimitTokens !== null
                ? `上限 ${fmtNum(projection.forceLimitTokens)} (${forcePct}%)`
                : "未设整理线"}
            </small>
          </div>
        )}
      </div>

      <section className="dyn-section">
        <div className="dyn-sec-head">
          <h3>虚拟上下文水位</h3>
          <span className="dyn-sec-sub">
            尾部保护：最近 {projection.protectedTail.steps} 步 /{" "}
            {fmtNum(projection.protectedTail.tokens)} tok（{projection.protectedTail.entryCount} 条）
          </span>
        </div>
        <div className="dyn-meter-wrap" aria-label="上下文占用与水位线">
          <div className="dyn-meter-track">
            {overheadTokens > 0 && (
              <div
                className="dyn-meter-seg"
                data-seg="overhead"
                style={{ width: `${Math.min(100, (overheadTokens / meterDenom) * 100)}%` }}
              />
            )}
            <div
              className="dyn-meter-seg"
              data-seg="p1"
              style={{ width: `${Math.min(100, (p1Tokens / meterDenom) * 100)}%` }}
            />
            <div
              className="dyn-meter-seg"
              data-seg="raw"
              style={{ width: `${Math.min(100, (rawTokens / meterDenom) * 100)}%` }}
            />
            <div
              className="dyn-meter-seg"
              data-seg="queued"
              style={{ width: `${Math.min(100, (queuedTokens / meterDenom) * 100)}%` }}
            />
            <div
              className="dyn-meter-seg"
              data-seg="protected"
              style={{ width: `${Math.min(100, (protectedTokens / meterDenom) * 100)}%` }}
            />
          </div>
          <div className="dyn-tick" style={{ left: `${Math.min(95, thresholdPct)}%` }}>
            <span className="dyn-tick-label">水位 {Math.round(thresholdPct)}%</span>
            <span className="dyn-tick-line" />
          </div>
          {forcePct !== null && (
            <div
              className="dyn-tick"
              data-kind="force"
              style={{ left: `${Math.min(99, forcePct)}%` }}
            >
              <span className="dyn-tick-label">Force {forcePct}%</span>
              <span className="dyn-tick-line" />
            </div>
          )}
        </div>
        <div className="dyn-legend">
          {overheadTokens > 0 && (
            <span className="dyn-legend-item">
              <i className="dyn-swatch" data-seg="overhead" />{" "}
              {projection.nextOffset === null ? "系统/工具开销" : "系统/未加载段"}
            </span>
          )}
          <span className="dyn-legend-item">
            <i className="dyn-swatch" data-seg="p1" /> P1 摘要
          </span>
          <span className="dyn-legend-item">
            <i className="dyn-swatch" data-seg="raw" /> 原文
          </span>
          <span className="dyn-legend-item">
            <i className="dyn-swatch" data-seg="queued" /> 待应用变更
          </span>
          <span className="dyn-legend-item">
            <i className="dyn-swatch" data-seg="protected" /> 保护尾
          </span>
          <span className="dyn-legend-item">
            <i className="dyn-swatch" data-seg="reduced" /> 已移出（保留原档）
          </span>
        </div>
      </section>

      <section className="dyn-section">
        <div className="dyn-sec-head">
          <h3>
            驻留时间线
            <span className="dyn-badge" data-tone="outline">
              {projection.spans.length} / {projection.totalSpans} 段 · {projection.totalEntries} 条
            </span>
          </h3>
          <span className="dyn-sec-sub">点击任一段落按固定版本展开（0 模型调用）</span>
        </div>
        {projection.spans.length === 0 ? (
          <p className="dyn-sec-sub">当前对话暂无可见上下文条目。</p>
        ) : (
          <div className="dyn-spans">
            {projection.spans.map((span) => {
              const range = shortSpanRange(span.fromOrdinal, span.toOrdinal, span.entryCount);
              const expandable = !!span.docId && !!span.docVersion;
              const isSelected = expandable && selectedDocId === span.docId;
              return (
                <button
                  key={span.id}
                  type="button"
                  className="dyn-span-btn"
                  data-kind={span.kind}
                  aria-pressed={isSelected}
                  disabled={!expandable}
                  onClick={() => {
                    if (span.docId && span.docVersion) {
                      onSelectDoc({
                        kind: "document",
                        docId: span.docId,
                        version: span.docVersion,
                        title: `${range} · ${SPAN_KIND_LABEL[span.kind]}${span.blockId !== null ? ` (B-${span.blockId})` : ""}`,
                        entryId: span.entryIds[0],
                      });
                    }
                  }}
                >
                  <div className="dyn-span-top">
                    <span className="dyn-span-range">{range}</span>
                    <span className="dyn-span-tok">
                      {span.resident ? `${fmtNum(span.residentTokens)} tok` : "0 tok"}
                    </span>
                  </div>
                  <div className="dyn-span-title">
                    {SPAN_KIND_LABEL[span.kind]}
                    {span.blockId !== null ? ` · B-${span.blockId}` : ""}
                  </div>
                  {span.sourceStatus === "stale" && (
                    <span className="dyn-badge" data-tone="warn">
                      stale
                    </span>
                  )}
                  {span.kind === "residual-pending" && (
                    <small className="dyn-sec-sub">
                      部分替换后将恢复原文（{fmtNum(span.rawTokens)} tok）
                    </small>
                  )}
                  {span.preview && !compact && (
                    <small className="dyn-span-preview">{span.preview}</small>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {projection.nextOffset !== null && onLoadMoreSpans && (
          <div>
            <button type="button" className="dyn-btn" data-kind="sm" onClick={onLoadMoreSpans}>
              加载更多驻留段（剩余 {projection.totalSpans - projection.spans.length} 段）
            </button>
          </div>
        )}
      </section>

      {!compact && changes && (
        <ChangesSection
          changes={changes}
          canManage={canManage}
          busyAction={busyAction}
          onRunAction={onRunAction}
        />
      )}

      {!compact && (
        <section className="dyn-section">
          <div className="dyn-sec-head">
            <h3>整理提示（Sidekick 只读状态）</h3>
            <span className="dyn-badge" data-tone={projection.sidekick.enabled ? "ok" : "outline"}>
              {projection.sidekick.enabled ? "已开启" : "未开启"}
            </span>
          </div>
          <p className="dyn-sec-sub">
            宿主装配：materialState {projection.sidekick.hasMaterialState ? "已接入" : "未接入"} ·
            主动投递 {projection.sidekick.hasDelivery ? "已接入" : "仅被动提示"}
          </p>
          <div className="dyn-rows">
            {(
              [
                ["水位线提示 (threshold)", projection.sidekick.threshold],
                ["停稳提示 (settled)", projection.sidekick.settled],
              ] as const
            ).map(([label, notice]) => (
              <div className="dyn-row" key={label}>
                <div className="dyn-row-body">
                  <div className="dyn-row-title">
                    {label}
                    {notice && (
                      <span
                        className="dyn-badge"
                        data-tone={
                          notice.delivery === "delivered"
                            ? "ok"
                            : notice.delivery === "unknown"
                              ? "warn"
                              : "info"
                        }
                      >
                        {notice.delivery}
                      </span>
                    )}
                  </div>
                  <div className="dyn-row-meta">
                    {notice ? notice.text : "当前无待展示提示。"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/** Pending compressions, reduces, and background candidates (reused in Overview & Utility Pane Queue tab). */
export function ChangesSection({
  changes,
  canManage,
  busyAction,
  onRunAction,
}: {
  changes: ChangesInspection | null;
  canManage: boolean;
  busyAction: boolean;
  onRunAction: (kind: RunActionKind) => Promise<void>;
}) {
  if (!changes) return <p className="dyn-sec-sub">正在读取待定队列…</p>;
  const empty =
    changes.compressions.length === 0 &&
    changes.reduces.length === 0 &&
    changes.backgroundCandidates.length === 0;
  return (
    <section className="dyn-section">
      <div className="dyn-sec-head">
        <h3>
          变更队列与候选摘要
          <span
            className="dyn-badge"
            data-tone={changes.ctxCompressEnabled ? "info" : "warn"}
          >
            {changes.ctxCompressEnabled
              ? "only-force-push · ctx_compress 可用"
              : "automatic · ctx_compress 已关闭"}
          </span>
        </h3>
        {canManage && !empty && (
          <button
            type="button"
            className="dyn-btn"
            data-kind="sm"
            disabled={busyAction}
            onClick={() => void onRunAction("flush")}
          >
            立即应用 (flush)
          </button>
        )}
      </div>

      {empty && <p className="dyn-sec-sub">当前无待应用变更或就绪候选块。</p>}

      {changes.compressions.length > 0 && (
        <div className="dyn-rows">
          {changes.compressions.map((item) => (
            <div className="dyn-row" key={item.id}>
              <div className="dyn-row-body">
                <div className="dyn-row-title">
                  <code>ctx_compress</code>
                  <span>{shortSpanRange(item.fromOrdinal, item.toOrdinal, item.sourceCount)}</span>
                  <span
                    className="dyn-badge"
                    data-tone={
                      item.state === "applied"
                        ? "ok"
                        : item.state === "conflict"
                          ? "err"
                          : item.state === "queued"
                            ? "warn"
                            : "outline"
                    }
                  >
                    {item.state}
                  </span>
                </div>
                <div className="dyn-row-meta">
                  id={item.id} · B-{item.blockId} · 原文 {fmtNum(item.estimatedSourceTokens)} →{" "}
                  {fmtNum(item.estimatedReplacementTokens)} tok
                  {item.reason ? ` · ${item.reason}` : ""}
                </div>
                {item.replacementPreview && (
                  <div className="dyn-row-meta">{item.replacementPreview}</div>
                )}
                {item.residualCount > 0 && item.state === "queued" && (
                  <div className="dyn-residual-note">
                    此变更部分覆盖旧摘要块；应用后剩余 {item.residualCount} 条未选原消息将恢复为原文驻留。
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {changes.reduces.length > 0 && (
        <div className="dyn-rows">
          {changes.reduces.map((item, idx) => (
            <div className="dyn-row" key={`${item.label}-${idx}`}>
              <div className="dyn-row-body">
                <div className="dyn-row-title">
                  <code>ctx_reduce</code>
                  <span>{item.label}</span>
                  <span className="dyn-badge" data-tone={item.countable ? "warn" : "outline"}>
                    {item.countable ? `可释放 ${fmtNum(item.tokens)} tok` : "暂不可计入"}
                  </span>
                </div>
                <div className="dyn-row-meta">
                  {item.source ? `来源：${item.source}` : "待移出"}
                  {item.reason ? ` · ${item.reason}` : ""}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {changes.backgroundCandidates.length > 0 && (
        <div className="dyn-rows">
          {changes.backgroundCandidates.map((cand) => (
            <div className="dyn-row" key={cand.blockId}>
              <div className="dyn-row-body">
                <div className="dyn-row-title">
                  <span>后台候选 B-{cand.blockId}</span>
                  <span>{shortSpanRange(cand.fromOrdinal, cand.toOrdinal, cand.sourceCount)}</span>
                  <span className="dyn-badge" data-tone={cand.sourceStatus === "stale" ? "warn" : "info"}>
                    {cand.applyPolicy === "only-force-push" ? "仅 Force-Compact 推入" : "普通触发自动应用"}
                  </span>
                </div>
                <div className="dyn-row-meta">
                  原文 {fmtNum(cand.rawTokens)} → 摘要 {fmtNum(cand.summaryTokens)} tok ·{" "}
                  sourceStatus: {cand.sourceStatus}
                </div>
                {cand.preview && <div className="dyn-row-meta">{cand.preview}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Raw-first Search + bounded derived P1–P4 navigation (0 model calls). */
export function SearchTab({
  rpc,
  compact = false,
  onSelectDoc,
}: {
  rpc: Rpc;
  compact?: boolean;
  onSelectDoc: (sel: DrawerSelection) => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"lexical" | "exact">("lexical");
  const [includeResident, setIncludeResident] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<DetailedSearchResult | null>(null);
  const [lastQuery, setLastQuery] = useState("");

  async function runSearch(cursor?: string) {
    const q = query.trim();
    if (!q) {
      setResult(null);
      setLastQuery("");
      setErr("");
      return;
    }
    setLoading(true);
    setErr("");
    try {
      const page = await rpc.search({
        query: q,
        mode,
        includeResident,
        limit: compact ? 12 : 24,
        ...(cursor ? { cursor } : {}),
      });
      setLastQuery(q);
      if (cursor && result) {
        const mergedGroups = [...result.sourceGroups];
        const byDoc = new Map(mergedGroups.map((g, i) => [g.docId, i]));
        for (const group of page.sourceGroups) {
          const idx = byDoc.get(group.docId);
          if (idx === undefined) {
            byDoc.set(group.docId, mergedGroups.length);
            mergedGroups.push(group);
          } else {
            mergedGroups[idx] = {
              ...mergedGroups[idx]!,
              hits: [...mergedGroups[idx]!.hits, ...group.hits].slice(0, 16),
            };
          }
        }
        setResult({
          indexComplete: page.indexComplete,
          scanComplete: page.scanComplete,
          nextCursor: page.nextCursor,
          sourceGroups: mergedGroups,
          derivedNav: [
            ...result.derivedNav,
            ...page.derivedNav.filter(
              (d) => !result.derivedNav.some((prev) => prev.id === d.id),
            ),
          ].slice(0, 32),
        });
      } else {
        setResult(page);
      }
    } catch (reason) {
      setErr(errorMessage(reason, "检索失败"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="dyn-section">
      <form
        className="dyn-search-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch();
        }}
      >
        <div className="dyn-search-input-wrap">
          <TextInput
            type="search"
            label="检索对话原文与 P1–P4 产物"
            isLabelHidden={compact}
            placeholder="输入标识符、错误信息或中文关键词…"
            value={query}
            onChange={(val) => setQuery(val)}
          />
        </div>
        <div className="dyn-seg-group" role="group" aria-label="检索模式">
          <button
            type="button"
            className="dyn-seg-btn"
            aria-pressed={mode === "lexical"}
            onClick={() => setMode("lexical")}
          >
            分词
          </button>
          <button
            type="button"
            className="dyn-seg-btn"
            aria-pressed={mode === "exact"}
            onClick={() => setMode("exact")}
          >
            精确
          </button>
        </div>
        <button type="submit" className="dyn-btn" data-kind="primary" disabled={loading || !query.trim()}>
          <UiIcon name="search" />
          <span>{loading ? "检索中…" : "检索"}</span>
        </button>
      </form>

      <div className="dyn-inline-toggle">
        <Switch
          label="包含当前驻留原文"
          size="sm"
          value={includeResident}
          onChange={(checked) => setIncludeResident(checked)}
        />
        <span className="dyn-sec-sub">UTF-16 精确坐标 · 0 模型调用</span>
      </div>

      {err && (
        <div className="dyn-verdict" data-tone="err">
          <div className="dyn-verdict-copy">
            <h2>检索失败</h2>
            <p>{err}</p>
          </div>
        </div>
      )}

      {!result && !err && (
        <p className="dyn-sec-sub">
          优先按原消息分组返回原文证据；P1–P4 衍生导航线索单独分组，不混排覆盖原文命中。
        </p>
      )}

      {result && (
        <>
          <div
            className="dyn-completeness"
            data-incomplete={!result.indexComplete || !result.scanComplete}
          >
            <span>
              原文命中 <strong>{result.sourceGroups.length}</strong> 条来源 · 衍生导航{" "}
              <strong>{result.derivedNav.length}</strong> 项
            </span>
            <div className="dyn-drawer-meta">
              <span
                className="dyn-badge"
                data-tone={result.indexComplete ? "ok" : "warn"}
              >
                {result.indexComplete ? "索引完整" : "索引增量回填中"}
              </span>
              <span
                className="dyn-badge"
                data-tone={result.scanComplete ? "ok" : "warn"}
              >
                {result.scanComplete ? "扫描完成" : "部分扫描 · 有更多候选"}
              </span>
            </div>
          </div>

          {result.sourceGroups.length === 0 ? (
            <p className="dyn-sec-sub">
              未找到匹配「{lastQuery}」的原消息
              {!result.scanComplete ? "，可继续扫描下一页候选。" : "。"}
            </p>
          ) : (
            <div className="dyn-rows">
              {result.sourceGroups.map((group) => (
                <div className="dyn-row" key={group.docId}>
                  <div className="dyn-row-body">
                    <div className="dyn-row-title">
                      <span className="dyn-mono">
                        {group.ordinal !== null ? `#${group.ordinal}` : group.entryId}
                      </span>
                      {group.role && (
                        <span className="dyn-badge" data-tone="outline">
                          {group.role}
                        </span>
                      )}
                      <span
                        className="dyn-badge"
                        data-tone={group.resident ? "ok" : "outline"}
                      >
                        {group.resident
                          ? "当前驻留"
                          : group.reduced
                            ? "已移出"
                            : group.coveredByBlockId !== null
                              ? `B-${group.coveredByBlockId} 覆盖`
                              : "未驻留"}
                      </span>
                      {group.sourceStatus === "stale" && (
                        <span className="dyn-badge" data-tone="warn">
                          stale
                        </span>
                      )}
                    </div>
                    {group.hits.map((hit, idx) => (
                      <div key={`${hit.offset}-${idx}`} className="dyn-row-meta">
                        <span className="dyn-mono">
                          [{hit.offset}..{hit.end}]
                        </span>{" "}
                        {highlightMatch(hit.excerpt, lastQuery)}
                      </div>
                    ))}
                  </div>
                  <div className="dyn-row-actions">
                    <button
                      type="button"
                      className="dyn-btn"
                      data-kind="sm"
                      onClick={() =>
                        onSelectDoc({
                          kind: "document",
                          docId: group.docId,
                          version: group.version,
                          title:
                            group.ordinal !== null
                              ? `原消息 #${group.ordinal}`
                              : `原消息 ${group.entryId}`,
                          entryId: group.entryId,
                        })
                      }
                    >
                      展开原文
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {result.derivedNav.length > 0 && (
            <div className="dyn-derived-rail">
              <div className="dyn-sec-head">
                <h3>衍生导航线索（P1–P4，不替代原文证据）</h3>
              </div>
              <div className="dyn-derived-list">
                {result.derivedNav.map((item) => (
                  <div className="dyn-derived-card" key={`${item.id}-${item.offset}`}>
                    <div className="dyn-drawer-meta">
                      <span className="dyn-badge" data-tone="info">
                        {item.kind.toUpperCase()}
                      </span>
                      {item.sourceStatus === "stale" && (
                        <span className="dyn-badge" data-tone="warn">
                          stale
                        </span>
                      )}
                    </div>
                    <div className="dyn-row-meta">{highlightMatch(item.excerpt, lastQuery)}</div>
                    <div className="dyn-row-actions">
                      <button
                        type="button"
                        className="dyn-btn"
                        data-kind="ghost"
                        onClick={() =>
                          onSelectDoc({
                            kind: "document",
                            docId: item.id,
                            version: item.version,
                            title: `${item.kind.toUpperCase()} · ${item.id}`,
                          })
                        }
                      >
                        看产物
                      </button>
                      {item.sourceRefs[0] && (
                        <button
                          type="button"
                          className="dyn-btn"
                          data-kind="sm"
                          onClick={() =>
                            onSelectDoc({
                              kind: "document",
                              docId: item.sourceRefs[0]!.id,
                              version: item.sourceRefs[0]!.version,
                              title: `核验原文 ${item.sourceRefs[0]!.entryId}`,
                              entryId: item.sourceRefs[0]!.entryId,
                            })
                          }
                        >
                          核验原文
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.nextCursor && (
            <div>
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={loading}
                onClick={() => void runSearch(result.nextCursor!)}
              >
                {loading ? "继续扫描中…" : "继续扫描更多候选 (cursor)"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** P1–P4 sidecar artifacts inspector (0 model calls). */
export function ArtifactsTab({
  artifacts,
  onLoadMore,
  onSelectDoc,
  rpc,
}: {
  artifacts: ArtifactsInspection | null;
  onLoadMore?: () => void;
  onSelectDoc: (sel: DrawerSelection) => void;
  rpc: Rpc;
}) {
  const [selectedBlockId, setSelectedBlockId] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [lookupErr, setLookupErr] = useState("");

  useEffect(() => {
    if (!artifacts?.items.length) {
      setSelectedBlockId(null);
      return;
    }
    if (!artifacts.items.some((item) => item.blockId === selectedBlockId)) {
      setSelectedBlockId(artifacts.items[0]!.blockId);
      setSelectedNodeId(null);
    }
  }, [artifacts]);

  async function openRawEntry(entryId: string) {
    setLookupErr("");
    try {
      const page = await rpc.search({
        query: entryId,
        mode: "exact",
        includeResident: true,
        limit: 5,
      });
      const hit = page.sourceGroups.find((g) => g.entryId === entryId);
      if (hit) {
        onSelectDoc({
          kind: "document",
          docId: hit.docId,
          version: hit.version,
          title: hit.ordinal !== null ? `原消息 #${hit.ordinal}` : `原消息 ${entryId}`,
          entryId,
        });
        return;
      }
      setLookupErr(`未能在当前索引直接定位 ${entryId}，请切至「检索与回读」查看。`);
    } catch (reason) {
      setLookupErr(errorMessage(reason, "来源定位失败"));
    }
  }

  if (!artifacts) return <p className="dyn-sec-sub">正在读取 P1–P4 产物…</p>;
  if (artifacts.items.length === 0) {
    return (
      <div className="dyn-empty">
        <div className="dyn-empty-icon">
          <Glyph name="layers" />
        </div>
        <h2>暂无压缩产物</h2>
        <p>
          尚未生成任何 P1 摘要或结构化 P2/P3/P4 sidecar。可在「总览与驻留」手动触发一次摘要，或在「策略与模型」中配置压缩模型。
        </p>
      </div>
    );
  }

  const block =
    artifacts.items.find((item) => item.blockId === selectedBlockId) ?? artifacts.items[0]!;

  return (
    <div className="dyn-book-grid">
      <div className="dyn-book-toc" role="navigation" aria-label="压缩块目录">
        {artifacts.items.map((item) => (
          <button
            key={item.blockId}
            type="button"
            className="dyn-toc-btn"
            aria-current={item.blockId === block.blockId ? "true" : undefined}
            onClick={() => {
              setSelectedBlockId(item.blockId);
              setSelectedNodeId(null);
            }}
          >
            <span>
              <strong>B-{item.blockId}</strong> ·{" "}
              {shortSpanRange(item.fromOrdinal, item.toOrdinal, item.sourceCount)}
            </span>
            <small className="dyn-sec-sub">
              {item.resident ? "驻留" : item.retired ? "已替换" : item.committed ? "已移出" : "候选"}
              {item.artifacts ? ` · 图 ${item.artifacts.graphs.length}` : " · 仅 P1"}
            </small>
          </button>
        ))}
        {artifacts.nextOffset !== null && onLoadMore && (
          <button type="button" className="dyn-btn" data-kind="sm" onClick={onLoadMore}>
            加载更多（{artifacts.total - artifacts.items.length}）
          </button>
        )}
      </div>

      <div className="dyn-section">
        <div className="dyn-sec-head">
          <h3>
            摘要块 B-{block.blockId}（
            {shortSpanRange(block.fromOrdinal, block.toOrdinal, block.sourceCount)}）
          </h3>
          <div className="dyn-drawer-meta">
            <span className="dyn-badge" data-tone={block.resident ? "ok" : "outline"}>
              {block.resident ? "当前驻留" : block.retired ? "已替代" : "未驻留"}
            </span>
            <span className="dyn-badge" data-tone={block.sourceStatus === "stale" ? "warn" : "info"}>
              sourceStatus: {block.sourceStatus}
            </span>
            {block.isAgentChange && (
              <span className="dyn-badge" data-tone="outline">
                ctx_compress
              </span>
            )}
          </div>
        </div>

        <p className="dyn-sec-sub">
          覆盖 {block.sourceCount} 条原消息（{fmtNum(block.rawTokens)} →{" "}
          {fmtNum(block.summaryTokens)} tok）· runId: <code>{block.runId}</code>
        </p>

        {lookupErr && <div className="dyn-residual-note">{lookupErr}</div>}

        <div className="dyn-section">
          <div className="dyn-sec-head">
            <h3>P1 摘要正文</h3>
            {block.docVersion && (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                onClick={() =>
                  onSelectDoc({
                    kind: "document",
                    docId: block.docId,
                    version: block.docVersion!,
                    title: `P1 摘要 B-${block.blockId}`,
                  })
                }
              >
                按固定版本展开全文
              </button>
            )}
          </div>
          <pre className="dyn-excerpt">{block.p1Preview}</pre>
        </div>

        {block.artifacts ? (
          <>
            {block.artifacts.graphs.length > 0 && (
              <div className="dyn-section">
                <h3>P2 局部关系图与 P3 注释（{block.artifacts.graphs.length}）</h3>
                {block.artifacts.graphs.map((graph) => {
                  const chosenNode = graph.nodes.find((n) => n.id === selectedNodeId);
                  return (
                    <div key={graph.id} className="dyn-graph-block">
                      <div className="dyn-sec-head">
                        <strong>{graph.title}</strong>
                        <span className="dyn-sec-sub">
                          {graph.nodes.length} 节点 · {graph.edges.length} 边 ·{" "}
                          {graph.annotations.length} 注释
                        </span>
                      </div>
                      <P2GraphSvg
                        graph={graph}
                        selectedNodeId={selectedNodeId}
                        onSelectNode={(node) => setSelectedNodeId(node.id)}
                      />
                      {chosenNode && (
                        <div className="dyn-derived-rail">
                          <strong>选中节点：{chosenNode.label}</strong>
                          <div className="dyn-drawer-meta">
                            {chosenNode.sourceEntryIds.slice(0, 8).map((id) => (
                              <button
                                key={id}
                                type="button"
                                className="dyn-btn"
                                data-kind="sm"
                                onClick={() => void openRawEntry(id)}
                              >
                                {id}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {graph.annotations.length > 0 && (
                        <div className="dyn-rows">
                          {graph.annotations.map((note, idx) => (
                            <div className="dyn-row" key={idx}>
                              <div className="dyn-row-body">
                                <div className="dyn-row-title">
                                  <span className="dyn-badge" data-tone="info">
                                    P3
                                  </span>
                                  <span>
                                    {note.nodeIds.length
                                      ? `关联节点：${note.nodeIds.join(", ")}`
                                      : "整图注释"}
                                  </span>
                                </div>
                                <div className="dyn-row-meta">{note.text}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {block.artifacts.clues.length > 0 && (
              <div className="dyn-section">
                <h3>P4 检索线索（{block.artifacts.clues.length}）</h3>
                <div className="dyn-rows">
                  {block.artifacts.clues.map((clue, idx) => (
                    <div className="dyn-row" key={idx}>
                      <div className="dyn-row-body">
                        <div className="dyn-row-meta">{clue.text}</div>
                        <div className="dyn-mono dyn-meta-line">
                          来源：{clue.sourceEntryIds.slice(0, 6).join(", ")}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {block.artifacts.unresolved.length > 0 && (
              <div className="dyn-section">
                <h3>未决条件（{block.artifacts.unresolved.length}）</h3>
                <div className="dyn-rows">
                  {block.artifacts.unresolved.map((item, idx) => (
                    <div className="dyn-row" key={idx}>
                      <div className="dyn-row-body">
                        <div className="dyn-row-meta">{item.text}</div>
                        <div className="dyn-mono dyn-meta-line">
                          来源：{item.sourceEntryIds.slice(0, 6).join(", ")}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="dyn-sec-sub">此块为纯 P1 文本摘要，无 P2/P3/P4 结构化 sidecar。</p>
        )}
      </div>
    </div>
  );
}

/** History Book read-only reader with pagination & split-auth provenance (0 model calls). */
export function BookTab({
  rpc,
  canManage,
  busyAction,
  onRunAction,
  onSelectSource,
}: {
  rpc: Rpc;
  canManage: boolean;
  busyAction: boolean;
  onRunAction: (kind: RunActionKind) => Promise<void>;
  onSelectSource: (sel: DrawerSelection) => void;
}) {
  const [status, setStatus] = useState<DynamiteBookStatusView | null>(null);
  const [list, setList] = useState<DynamiteBookListView | null>(null);
  const [entityView, setEntityView] = useState<DynamiteBookEntityView | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<HistoryEntity["kind"] | "all">("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingEntity, setLoadingEntity] = useState(false);
  const [err, setErr] = useState("");

  async function refreshStatusAndList(opts?: { cursor?: string; resetSelection?: boolean }) {
    setErr("");
    if (!opts?.cursor) setLoading(true);
    try {
      const st = opts?.cursor && status ? status : await rpc.bookStatus();
      setStatus(st);
      if (!st.hasPublishedBook || !st.head) {
        setList({ revision: 0, items: [], cursor: null });
        setEntityView(null);
        setSelectedId(null);
        return;
      }
      const page = await rpc.bookList({
        revision: st.head.revision,
        ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(opts?.cursor ? { cursor: opts.cursor } : {}),
        limit: 24,
      });
      const merged: DynamiteBookListView =
        opts?.cursor && list
          ? { revision: page.revision, items: [...list.items, ...page.items], cursor: page.cursor }
          : page;
      setList(merged);
      if (
        (opts?.resetSelection || !selectedId || !merged.items.some((i) => i.id === selectedId)) &&
        merged.items[0]
      ) {
        setSelectedId(merged.items[0].id);
      }
    } catch (reason) {
      setErr(errorMessage(reason, "读取 History Book 失败"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshStatusAndList({ resetSelection: true });
  }, [rpc, kindFilter]);

  useEffect(() => {
    if (!selectedId || !status?.head) {
      setEntityView(null);
      return;
    }
    let cancelled = false;
    setLoadingEntity(true);
    void rpc
      .bookEntity(status.head.revision, selectedId)
      .then((detail) => {
        if (!cancelled) setEntityView(detail);
      })
      .catch((reason) => {
        if (!cancelled) setErr(errorMessage(reason, "读取章节详情失败"));
      })
      .finally(() => {
        if (!cancelled) setLoadingEntity(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, status?.head?.revision, selectedId]);

  return (
    <div className="dyn-section">
      <div className="dyn-verdict" data-tone={status?.historian?.lastError ? "warn" : "info"}>
        <div className="dyn-verdict-copy">
          <h2>
            {status?.hasPublishedBook && status.head
              ? `${status.head.title}（rev ${status.head.revision}）`
              : "History Book"}
          </h2>
          <p>
            {status?.historian
              ? `Historian: ${status.historian.mode}${status.historian.running ? " · 运行中" : ""} · afterVersion=${status.historian.afterVersion}${status.config ? ` · 预算 ${status.config.maxCalls}/${status.config.maxAttempts}` : ""}`
              : "当前未启用自动记史；已发表的 Book 仍可独立只读浏览。"}
            {status?.historian?.lastError ? ` · 最近错误：${status.historian.lastError}` : ""}
          </p>
        </div>
        {status?.historian && canManage && (
          <div className="dyn-verdict-actions">
            {status.historian.mode !== "enabled" ? (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={busyAction}
                onClick={() => void onRunAction("history-enable").then(() => refreshStatusAndList())}
              >
                启用自动记史
              </button>
            ) : (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={busyAction}
                onClick={() => void onRunAction("history-pause").then(() => refreshStatusAndList())}
              >
                暂停
              </button>
            )}
          </div>
        )}
      </div>

      {err && <div className="dyn-residual-note">{err}</div>}

      {loading ? (
        <p className="dyn-sec-sub">正在加载 History Book…</p>
      ) : !status?.hasPublishedBook || !status.head ? (
        <div className="dyn-empty">
          <div className="dyn-empty-icon">
            <Glyph name="book" />
          </div>
          <h2>尚无已发表的 History Book</h2>
          <p>
            在「策略与模型」中为 Historian 配置模型并启用后，系统会按预算将结构化 sidecar 产物增量整理为带来源引用的 Book。
          </p>
        </div>
      ) : (
        <>
          <form
            className="dyn-search-bar"
            onSubmit={(event) => {
              event.preventDefault();
              void refreshStatusAndList({ resetSelection: true });
            }}
          >
            <div className="dyn-search-input-wrap">
              <TextInput
                type="search"
                label="检索 Book 实体"
                isLabelHidden
                placeholder="检索章节、节点、线索或未决项…"
                value={query}
                onChange={(val) => setQuery(val)}
              />
            </div>
            <div className="dyn-seg-group" role="group" aria-label="实体类型筛选">
              {(["all", "chapter", "node", "note", "clue", "unresolved"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="dyn-seg-btn"
                  aria-pressed={kindFilter === k}
                  onClick={() => setKindFilter(k)}
                >
                  {k === "all" ? "全部" : BOOK_KIND_LABEL[k]}
                </button>
              ))}
            </div>
            <button type="submit" className="dyn-btn" data-kind="sm">
              筛选
            </button>
          </form>

          <div className="dyn-book-grid">
            <div className="dyn-book-toc" role="navigation" aria-label="History Book 目录">
              {list?.items.length ? (
                list.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dyn-toc-btn"
                    aria-current={item.id === selectedId ? "true" : undefined}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <span>{item.title}</span>
                    <small className="dyn-sec-sub">
                      {BOOK_KIND_LABEL[item.kind]} · {item.id}
                    </small>
                  </button>
                ))
              ) : (
                <p className="dyn-sec-sub">当前筛选无匹配实体。</p>
              )}
              {list?.cursor && (
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="sm"
                  onClick={() => void refreshStatusAndList({ cursor: list.cursor! })}
                >
                  加载下一页
                </button>
              )}
            </div>

            <div className="dyn-section">
              {loadingEntity ? (
                <p className="dyn-sec-sub">正在读取固定版本正文…</p>
              ) : entityView ? (
                <>
                  <div className="dyn-sec-head">
                    <h3>{entityView.entity.title}</h3>
                    <div className="dyn-drawer-meta">
                      <span className="dyn-badge" data-tone="info">
                        {BOOK_KIND_LABEL[entityView.entity.kind]}
                      </span>
                      <span className="dyn-badge" data-tone="outline">
                        rev {entityView.revision}
                      </span>
                    </div>
                  </div>
                  <div className="dyn-book-prose">{entityView.entity.text}</div>

                  {entityView.links.length > 0 && (
                    <div className="dyn-section">
                      <h3>关联实体（{entityView.links.length}）</h3>
                      <div className="dyn-drawer-meta">
                        {entityView.links.map((link) => (
                          <button
                            key={link.id}
                            type="button"
                            className="dyn-btn"
                            data-kind="sm"
                            onClick={() => setSelectedId(link.id)}
                          >
                            {link.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="dyn-section">
                    <div className="dyn-sec-head">
                      <h3>固定版本来源引用（{entityView.entity.sources.length}）</h3>
                      <span className="dyn-sec-sub">
                        与 Book 正文独立鉴权；单条无权/未加载不影响阅读正文
                      </span>
                    </div>
                    {entityView.entity.sources.length === 0 ? (
                      <p className="dyn-sec-sub">此实体无附带来源引用。</p>
                    ) : (
                      <div className="dyn-child-sources">
                        {entityView.entity.sources.map((ref, idx) => (
                          <button
                            key={`${ref.artifactId}:${ref.version}:${ref.locator ?? idx}`}
                            type="button"
                            className="dyn-source-btn"
                            onClick={() =>
                              onSelectSource({
                                kind: "book-source",
                                ref,
                                title: `${entityView.entity.title} · 来源 #${idx + 1}`,
                              })
                            }
                          >
                            <span className="dyn-mono">
                              {ref.artifactId.slice(0, 18)} · v{ref.version}
                              {ref.locator ? ` · ${ref.locator}` : ""}
                            </span>
                            <UiIcon name="chevron" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {entityView.annotations.length > 0 && (
                    <div className="dyn-section">
                      <h3>批注（{entityView.annotations.length}）</h3>
                      <div className="dyn-rows">
                        {entityView.annotations.map((ann) => (
                          <div className="dyn-row" key={ann.id}>
                            <div className="dyn-row-body">
                              <div className="dyn-row-title">
                                <span>{ann.actorId}</span>
                                <span className="dyn-badge" data-tone="outline">
                                  rev {ann.revision}
                                </span>
                              </div>
                              <div className="dyn-row-meta">{ann.text}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="dyn-sec-sub">从目录选择一个实体查看正文与来源引用。</p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
