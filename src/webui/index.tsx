import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { UiViewProps } from "@pakka/webui-sdk";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import type { ArtifactsInspection, ChangesInspection } from "../runtime.ts";
import type {
  DynamiteConversationListItem,
  DynamiteProjectionView,
} from "../workbench.ts";
import {
  conversationOptionLabel,
  conversationResourceId,
  createDynamiteRpc,
  errorMessage,
  getOpenPaneCloser,
  parseConversationResource,
  registerOpenPane,
  sameConversation,
  subscribeOpenPanes,
  toConversationResource,
  type DrawerSelection,
} from "./client.ts";
import { useConversationWork, type ConversationWork } from "./useConversationWork.ts";
import { WorkStatus, workNames } from "./WorkStatus.tsx";
import { PrimaryPanel } from "./PrimaryPanel.tsx";
import { supports } from "./primary.ts";
import { DynamitePolicyEditor } from "./DynamitePolicyEditor.tsx";
import {
  ArtifactsTab,
  BookTab,
  ChangesSection,
  OverviewTab,
  SearchTab,
} from "./DynamiteTabs.tsx";
import { Glyph, SourceDrawer } from "./SourceDrawer.tsx";
import { useResidentMove } from "./useResidentMove.ts";

type Props = UiViewProps<ExtensionServiceBinding>;
type WorkbenchTab = "overview" | "search" | "artifacts" | "book" | "policy" | "work";
type PaneTab = "residency" | "queue" | "search";

const APP_PLUGIN_ID = "extension:dynamite";

/** Conversation menu entry action: opens the full app-scoped workbench pre-selected to this Conversation. */
export async function openDynamiteWorkbench({ ui }: Props): Promise<void> {
  await ui.open(
    {
      plugin: APP_PLUGIN_ID,
      view: "workbench",
      ...(ui.resource ? { resource: ui.resource } : {}),
    },
    "page",
  );
}

type UiLocationLike = {
  readonly plugin: string;
  readonly view: string;
  readonly resource?: {
    readonly source: string;
    readonly type: string;
    readonly id: string;
  };
};
type UiContextWithLocation = Props["ui"] & {
  getLocation?: () => UiLocationLike | null;
  subscribeLocation?: (listener: () => void) => () => void;
};

/** Lightweight ambient capsule (`residents`) visible only while reading its bound Conversation. */
export function DynamiteResident({ ui, bindings }: Props) {
  const resourceId = ui.resource?.id ?? "";
  const locUi = ui as UiContextWithLocation;
  const location = useSyncExternalStore(
    (cb) => (typeof locUi.subscribeLocation === "function" ? locUi.subscribeLocation(cb) : () => {}),
    () => (typeof locUi.getLocation === "function" ? locUi.getLocation() : null),
    () => null,
  );
  const paneOpen = useSyncExternalStore(
    subscribeOpenPanes,
    () => (resourceId ? !!getOpenPaneCloser(resourceId) : false),
    () => false,
  );
  const hasLocationApi = typeof locUi.getLocation === "function";
  const visible =
    !!resourceId &&
    (!hasLocationApi ||
      (location?.resource?.source === "pakka" &&
        location.resource.type === "conversation" &&
        location.resource.id === resourceId &&
        location.plugin !== APP_PLUGIN_ID));

  const rpc = useMemo(() => createDynamiteRpc(bindings, ui.signal), [bindings, ui.signal]);
  const [summary, setSummary] = useState<DynamiteProjectionView | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const poll = () => {
      if (document.visibilityState === "hidden") return;
      void rpc
        .projection(0, 1)
        .then((next) => {
          if (!cancelled) setSummary(next);
        })
        .catch(() => {
          /* Ambient hint never interrupts reading. */
        });
    };
    poll();
    const timer = window.setInterval(poll, 15_000);
    window.addEventListener("focus", poll);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [visible, rpc]);

  const placement = useResidentMove(() => void togglePane());
  if (!visible || (summary && !summary.available)) return null;

  const occ = summary?.occupancy?.percent ?? null;
  const queued = summary?.queue.count ?? 0;
  const tone = summary?.forceOver
    ? "warn"
    : queued > 0 || (occ !== null && occ >= 65)
      ? "warn"
      : "neutral";
  const label = !summary
    ? "Dynamite"
    : summary.forceOver
      ? "达到整理线"
      : summary.compression === "in flight"
        ? `压缩中${occ !== null ? ` · ${Math.round(occ)}%` : ""}`
        : occ !== null
          ? `${Math.round(occ)}% · ${queued} 待定`
          : `Dynamite · ${queued} 待定`;

  async function togglePane() {
    const existingClose = resourceId ? getOpenPaneCloser(resourceId) : undefined;
    if (existingClose) {
      existingClose();
      return;
    }
    try {
      await ui.open(
        {
          plugin: ui.pluginId,
          view: "pane",
          ...(ui.resource ? { resource: ui.resource } : {}),
        },
        "panel",
      );
    } catch (reason) {
      ui.notice({ tone: "error", message: errorMessage(reason, "无法打开上下文检查器。") });
    }
  }

  return (
    <div
      className="dyn-root dyn-resident-anchor"
      data-pane-open={paneOpen}
      data-moved={!!placement.style}
      style={placement.style}
    >
      <button
        type="button"
        className="dyn-resident-pill"
        data-tone={tone}
        aria-expanded={paneOpen}
        aria-label={`${paneOpen ? "收起" : "打开"} Dynamite 上下文检查器（${label}）`}
        {...placement.button}
      >
        {summary?.compression === "in flight" ? (
          <span className="dyn-dot-spin" aria-hidden="true" />
        ) : (
          <span className="dyn-dot" data-tone={tone} aria-hidden="true" />
        )}
        <span className="dyn-num">{label}</span>
      </button>
    </div>
  );
}

function Report({ work, bindings }: { work: ConversationWork; bindings: ExtensionServiceBinding }) {
  const { view, dirty, busy, conflict, pending, stale, lastFlush, action, refresh, canRun } = work;
  return <div className="dynamite-page dyn-work-report">
    <Feedback work={work} />
    {view?.available ? <WorkStatus view={view} client={bindings} unsaved={dirty || !!pending || !!conflict}
      receipt={view.canConfigure ? lastFlush : null} stale={stale} busy={busy} canRun={canRun} run={action}
      refresh={refresh} /> : bindings.target && supports("primary-work") &&
      <PrimaryPanel client={bindings} busy={busy} stale unsaved={dirty || !!pending} fallback={null} />}
  </div>;
}
function Feedback({ work }: { work: ConversationWork }) {
  return <>
    {work.error && <p role="alert">{work.error}</p>}
    {work.message && <p role="status">{work.message}</p>}
    {work.unconfirmed.map(item => <button className="dyn-btn" key={item.kind} disabled={work.busy}
      onClick={() => void work.action(item.kind, item)}>核对原操作：{workNames[item.kind]}</button>)}
  </>;
}
function scopeKey(bindings: ExtensionServiceBinding) {
  return JSON.stringify([bindings.personId, bindings.target]);
}

export function DynamitePane(props: Props) {
  return <Inspector {...props} key={scopeKey(props.bindings)} />;
}
function Inspector({ ui, bindings }: Props) {
  const resourceId = ui.resource?.id ?? "";
  useEffect(() => {
    if (!resourceId) return;
    return registerOpenPane(resourceId, () => ui.close());
  }, [resourceId, ui]);

  const rpc = useMemo(() => createDynamiteRpc(bindings, ui.signal), [bindings, ui.signal]);
  const [tab, setTab] = useState<PaneTab>("residency");
  const [projection, setProjection] = useState<DynamiteProjectionView | null>(null);
  const [changes, setChanges] = useState<ChangesInspection | null>(null);
  const [drawer, setDrawer] = useState<DrawerSelection | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const refresh = useCallback(async () => {
    setErr("");
    try {
      const [p, c] = await Promise.all([rpc.projection(0, 48), rpc.changes()]);
      setProjection(p);
      setChanges(c);
    } catch (reason) {
      setErr(errorMessage(reason, "上下文状态读取失败"));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const work = useConversationWork({ ui, bindings }, () => void refresh());
  const { view, action: runAction } = work;
  const busyAction = work.busy || !work.editable || !!work.unconfirmed.length;
  async function expandToWorkbench() {
    try {
      await ui.open(
        {
          plugin: APP_PLUGIN_ID,
          view: "workbench",
          ...(ui.resource ? { resource: ui.resource } : {}),
        },
        "page",
      );
      ui.close();
    } catch (reason) {
      ui.notice({
        tone: "error",
        message: errorMessage(reason, "未能打开完整工作台。"),
      });
    }
  }

  return (
    <div className="dyn-root dyn-pane-inner">
      <div className="dyn-pane-toolbar">
        <button
          type="button"
          className="dyn-btn dyn-pane-expand"
          data-kind="sm"
          onClick={() => void expandToWorkbench()}
        >
          <UiIcon name="expand" />
          <span>在完整工作台中展开</span>
        </button>
        <button
          type="button"
          className="dyn-icon-btn"
          aria-label="刷新上下文状态"
          onClick={() => { void refresh(); void work.refresh(); }}
        >
          <Glyph name="refresh" />
        </button>
      </div>

      <div className="dyn-pane-tabs" role="tablist" aria-label="检查器分区">
        {(
          [
            ["residency", "驻留"],
            ["queue", `队列${projection?.queue.count ? ` (${projection.queue.count})` : ""}`],
            ["search", "检索"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="dyn-tab-btn"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="dyn-pane-body">
        {loading ? (
          <p className="dyn-sec-sub">正在读取当前对话上下文…</p>
        ) : err ? (
          <div className="dyn-verdict" data-tone="err">
            <div className="dyn-verdict-copy">
              <h2>读取失败</h2>
              <p>{err}</p>
            </div>
            <button type="button" className="dyn-btn" data-kind="sm" onClick={() => void refresh()}>
              重试
            </button>
          </div>
        ) : projection && !projection.available ? (
          <div className="dyn-empty">
            <h2>当前对话未装配 Dynamite</h2>
            <p>仅已装配 Dynamite 策略的 Conversation 支持上下文投影检查与压缩配置。</p>
          </div>
        ) : (
          <>
            <Feedback work={work} />
            {tab === "residency" && (
              <OverviewTab
                compact
                projection={projection}
                changes={changes}
                view={view}
                selectedDocId={drawer?.kind === "document" ? drawer.docId : null}
                onSelectDoc={(sel) => setDrawer(sel)}
                onRunAction={runAction}
                busyAction={busyAction}
              />
            )}
            {tab === "queue" && (
              <ChangesSection
                changes={changes}
                canManage={!!view?.canConfigure && !!projection?.available}
                busyAction={busyAction}
                onRunAction={runAction}
              />
            )}
            {tab === "search" && (
              <SearchTab compact rpc={rpc} onSelectDoc={(sel) => setDrawer(sel)} />
            )}
            {drawer && (
              <SourceDrawer
                compact
                selection={drawer}
                rpc={rpc}
                onClose={() => setDrawer(null)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
/** Full app-scoped Conversation workbench (`slot: "page"`) with Conversation selector & resource pre-selection. */
export function DynamiteWorkbenchPage({ ui, bindings }: Props) {
  const appRpc = useMemo(() => createDynamiteRpc(bindings, ui.signal), [bindings, ui.signal]);
  const requestedConv = useMemo(() => parseConversationResource(ui.resource), [ui.resource]);

  const [conversations, setConversations] = useState<readonly DynamiteConversationListItem[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string>(() =>
    requestedConv ? conversationResourceId(requestedConv) : "",
  );
  const [loadingList, setLoadingList] = useState(true);
  const [revision, setRevision] = useState(0);
  const [listErr, setListErr] = useState("");

  const loadConversations = useCallback(
    async (silent = false) => {
      if (!silent) {
        setListErr("");
        setLoadingList(true);
      }
      try {
        let res = await appRpc.listConversations("");
        // A deep link may point beyond the first page. Check both parts of
        // its identity before making that Conversation available for writes.
        if (res.truncated && requestedConv && !res.items.some(row => sameConversation(row.ref, requestedConv))) {
          const matches = await appRpc.listConversations(requestedConv.conversationId);
          const original = matches.items.find(row => sameConversation(row.ref, requestedConv));
          if (original) res = { ...res, items: [original, ...res.items] };
        }
        setConversations(res.items);
        setTruncated(res.truncated);
        setSelectedKey((prev) => {
          if (prev && res.items.some((item) => conversationResourceId(item.ref) === prev)) {
            return prev;
          }
          if (requestedConv) {
            const match = res.items.find((item) => sameConversation(item.ref, requestedConv));
            if (match) return conversationResourceId(match.ref);
          }
          if (requestedConv || prev) return prev;
          const firstAvailable = res.items.find((item) => item.available) ?? res.items[0];
          return firstAvailable ? conversationResourceId(firstAvailable.ref) : "";
        });
      } catch (reason) {
        if (!silent) {
          setListErr(errorMessage(reason, "无法读取已授权 Conversation 列表"));
        }
      } finally {
        if (!silent) {
          setLoadingList(false);
        }
      }
    },
    [appRpc, requestedConv],
  );

  useEffect(() => {
    if (requestedConv) {
      setSelectedKey(conversationResourceId(requestedConv));
    }
  }, [requestedConv?.sessionId, requestedConv?.conversationId]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const selectedItem = useMemo(
    () => conversations.find((item) => conversationResourceId(item.ref) === selectedKey) ?? null,
    [conversations, selectedKey],
  );

  const bound = useMemo(() => selectedItem
    ? bindings.forConversation(selectedItem.ref, { signal: ui.signal }) : null,
    [bindings, ui.signal, selectedItem?.ref.sessionId, selectedItem?.ref.conversationId, selectedItem?.ref.incarnation]);
  async function openSelectedConversation() {
    if (!selectedItem) return;
    try {
      const res = await ui.navigate(toConversationResource(selectedItem.ref));
      if (res.status !== "ready" && res.status !== "unloaded") {
        ui.notice({ tone: "warning", message: res.message ?? "当前无法跳转到该对话。" });
      }
    } catch (reason) {
      ui.notice({ tone: "error", message: errorMessage(reason, "跳转对话失败") });
    }
  }

  const selectorOptions = useMemo(
    () =>
      conversations.map((item) => ({
        value: conversationResourceId(item.ref),
        label: conversationOptionLabel(item),
      })),
    [conversations],
  );

  const requestedMissing =
    !loadingList &&
    !!requestedConv && !selectedItem;

  return (
    <div className="dyn-root dyn-workbench">
      <header className="dyn-page-header">
        <div className="dyn-page-title-wrap">
          <div className="dyn-eyebrow">
            <span>Dynamite 上下文工作台</span>
            {truncated && (
              <span className="dyn-badge" data-tone="outline">
                前 128 条对话
              </span>
            )}
          </div>
          <h1>{selectedItem ? selectedItem.name || selectedItem.ref.key : "选择 Conversation"}</h1>
          <p className="dyn-subtitle">
            {selectedItem
              ? `Session ${selectedItem.ref.sessionId.slice(0, 12)} · Conversation ${selectedItem.ref.conversationId.slice(0, 12)} · 所有检查与检索均为零模型调用`
              : "查看驻留时间线、检索固定版本原文、检视 P1–P4 产物与 History Book，并按 Conversation 独立配置策略。"}
          </p>
        </div>

        <div className="dyn-header-actions">
          <div className="dyn-conv-picker">
            <Selector
              label="选择 Conversation"
              isLabelHidden
              placeholder={loadingList ? "加载对话列表…" : "选择 Conversation"}
              isDisabled={loadingList || selectorOptions.length === 0}
              value={selectedKey}
              options={selectorOptions}
              onChange={(next) => {
                const value =
                  typeof next === "string"
                    ? next
                    : next && typeof next === "object" && "value" in next
                      ? String((next as { value: unknown }).value ?? "")
                      : "";
                if (value) setSelectedKey(value);
              }}
            />
          </div>
          {selectedItem && (
            <button
              type="button"
              className="dyn-btn"
              data-kind="sm"
              onClick={() => void openSelectedConversation()}
            >
              <UiIcon name="link" />
              <span>打开对话</span>
            </button>
          )}
          <button
            type="button"
            className="dyn-icon-btn"
            aria-label="刷新工作台"
            onClick={() => {
              setRevision(value => value + 1);
              void loadConversations();

            }}
          >
            <Glyph name="refresh" />
          </button>
        </div>
      </header>

      {requestedMissing && (
        <div className="dyn-residual-note">
          原链接指向的 Conversation 当前不在已加载或已授权列表中，请核对原对话权限，或手动选择。
        </div>
      )}

      {listErr ? (
        <div className="dyn-empty">
          <h2>无法加载对话列表</h2>
          <p>{listErr}</p>
          <button type="button" className="dyn-btn" onClick={() => void loadConversations()}>
            重试
          </button>
        </div>
      ) : loadingList && conversations.length === 0 ? (
        <div className="dyn-empty">
          <p>正在加载已授权 Conversation…</p>
        </div>
      ) : !selectedItem || !bound ? (
        <div className="dyn-empty">
          <div className="dyn-empty-icon">
            <Glyph name="layers" />
          </div>
          <h2>暂无可检查的 Conversation</h2>
          <p>请先在「管理 Session 与对话」中打开或创建一个已授权的 Conversation，然后刷新此工作台。</p>
        </div>
      ) : (
        <ConversationDetail key={scopeKey(bound) + revision} ui={ui} bindings={bound} openSelectedConversation={openSelectedConversation}
          reload={() => void loadConversations(true)} />
      )}
    </div>
  );
}

function ConversationDetail({ ui, bindings, openSelectedConversation, reload }: Props & {
  openSelectedConversation: () => Promise<void>; reload: () => void;
}) {
  const convRpc = useMemo(() => createDynamiteRpc(bindings, ui.signal), [bindings, ui.signal]);

  const [tab, setTab] = useState<WorkbenchTab>("overview");
  const [projection, setProjection] = useState<DynamiteProjectionView | null>(null);
  const [changes, setChanges] = useState<ChangesInspection | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactsInspection | null>(null);
  const [drawer, setDrawer] = useState<DrawerSelection | null>(null);
  const [detailErr, setDetailErr] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const loadConversationData = useCallback(async () => {
    setLoadingDetail(true);
    setDetailErr("");
    setDrawer(null);
    try {
      const [p, c, a] = await Promise.all([
        convRpc.projection(0, 64),
        convRpc.changes(),
        convRpc.artifacts(0, 16),
      ]);
      setProjection(p);
      setChanges(c);
      setArtifacts(a);
    } catch (reason) {
      setDetailErr(errorMessage(reason, "读取对话上下文数据失败"));
    } finally {
      setLoadingDetail(false);
    }
  }, [convRpc]);

  useEffect(() => {
    void loadConversationData();
  }, [loadConversationData]);

  async function loadMoreSpans() {
    if (!convRpc || !projection || projection.nextOffset === null) return;
    try {
      const next = await convRpc.projection(projection.nextOffset, 64);
      setProjection({ ...next, spans: [...projection.spans, ...next.spans] });
    } catch (reason) {
      ui.notice({ tone: "error", message: errorMessage(reason, "加载更多驻留段失败") });
    }
  }

  async function loadMoreArtifacts() {
    if (!convRpc || !artifacts || artifacts.nextOffset === null) return;
    try {
      const next = await convRpc.artifacts(artifacts.nextOffset, 16);
      setArtifacts({ ...next, items: [...artifacts.items, ...next.items] });
    } catch (reason) {
      ui.notice({ tone: "error", message: errorMessage(reason, "加载更多产物失败") });
    }
  }

  const work = useConversationWork({ ui, bindings }, () => { void loadConversationData(); reload(); });
  const { view, action: runAction } = work;
  const busyAction = work.busy || !work.editable || !!work.unconfirmed.length;
  const navItems: { id: WorkbenchTab; label: string; count?: number; warn?: boolean }[] = [
    {
      id: "overview",
      label: "总览与驻留",
      count: projection?.queue.count || undefined,
      warn: !!projection?.forceOver || (projection?.queue.count ?? 0) > 0,
    },
    { id: "work", label: "工作状态", count: work.unconfirmed.length || undefined },
    { id: "search", label: "检索与回读" },
    { id: "artifacts", label: "产物 P1–P4", count: artifacts?.total || undefined },
    { id: "book", label: "History Book" },
    { id: "policy", label: "策略与模型" },
  ];

  return (
        <>
          <nav className="dyn-compact-tabs" role="tablist" aria-label="工作台分区">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="dyn-tab-btn"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="dyn-nav-count" data-tone={item.warn ? "warn" : undefined}>
                    {item.count}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="dyn-body-grid" data-drawer={drawer ? "open" : "closed"}>
            <aside className="dyn-rail" aria-label="工作台导航">
              <div className="dyn-nav-list">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dyn-nav-item"
                    aria-current={tab === item.id ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                  >
                    <span className="dyn-nav-item-left">{item.label}</span>
                    {item.count !== undefined && (
                      <span className="dyn-nav-count" data-tone={item.warn ? "warn" : undefined}>
                        {item.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {projection && (
                <div className="dyn-rail-summary">
                  <div className="dyn-rail-kv">
                    <span>占用</span>
                    <strong>
                      {projection.occupancy ? `${projection.occupancy.percent.toFixed(1)}%` : "—"}
                    </strong>
                  </div>
                  <div className="dyn-rail-kv">
                    <span>模式</span>
                    <strong>
                      {projection.applicationMode === "only-force-push" ? "force-only" : "auto"}
                    </strong>
                  </div>
                  <div className="dyn-rail-kv">
                    <span>ctx_compress</span>
                    <strong>
                      {projection.applicationMode === "only-force-push" ? "可用" : "已关闭"}
                    </strong>
                  </div>
                  <div className="dyn-rail-kv">
                    <span>Force 线</span>
                    <strong>
                      {projection.forceThresholdPercentage !== null
                        ? `${projection.forceThresholdPercentage}%`
                        : "未启用"}
                    </strong>
                  </div>
                  <p className="dyn-rail-note">
                    单 Conversation 独立配置。原文检索、展开与 History Book 浏览均不触发模型推理。
                  </p>
                </div>
              )}
            </aside>

            <div className="dyn-main">
              {tab === "work" ? <Report work={work} bindings={bindings} /> :
                loadingDetail && !view ? (
                <p className="dyn-sec-sub">正在读取所选 Conversation 状态…</p>
              ) : detailErr ? (
                <div className="dyn-verdict" data-tone="err">
                  <div className="dyn-verdict-copy">
                    <h2>读取失败</h2>
                    <p>{detailErr}</p>
                  </div>
                  <button
                    type="button"
                    className="dyn-btn"
                    data-kind="sm"
                    onClick={() => void loadConversationData()}
                  >
                    重试
                  </button>
                </div>
              ) : view && !view.available ? (
                <div className="dyn-empty">
                  <h2>此 Conversation 未装配 Dynamite</h2>
                  <p>请通过顶部选择器切换到已装配 Dynamite 策略的 Conversation。</p>
                </div>
              ) : convRpc ? (
                <>
                  <Feedback work={work} />
                  {tab === "overview" && (
                    <OverviewTab
                      projection={projection}
                      changes={changes}
                      view={view}
                      selectedDocId={drawer?.kind === "document" ? drawer.docId : null}
                      onSelectDoc={(sel) => setDrawer(sel)}
                      onLoadMoreSpans={() => void loadMoreSpans()}
                      onRunAction={runAction}
                      busyAction={busyAction}
                    />
                  )}
                  {tab === "search" && (
                    <SearchTab rpc={convRpc} onSelectDoc={(sel) => setDrawer(sel)} />
                  )}
                  {tab === "artifacts" && (
                    <ArtifactsTab
                      artifacts={artifacts}
                      rpc={convRpc}
                      onLoadMore={() => void loadMoreArtifacts()}
                      onSelectDoc={(sel) => setDrawer(sel)}
                    />
                  )}
                  {tab === "book" && (
                    <BookTab
                      rpc={convRpc}
                      canManage={!!view?.canConfigure}
                      busyAction={busyAction}
                      onRunAction={runAction}
                      onSelectSource={(sel) => setDrawer(sel)}
                    />
                  )}
                  {tab === "policy" && work.draft && view && <DynamitePolicyEditor work={work} />}
                </>
              ) : null}
            </div>

            {drawer && convRpc && (
              <SourceDrawer
                selection={drawer}
                rpc={convRpc}
                onClose={() => setDrawer(null)}
                onLocateConversation={() => void openSelectedConversation()}
                onSelectChildSource={(ref) =>
                  setDrawer({
                    kind: "book-source",
                    ref,
                    title: `子来源 ${ref.artifactId.slice(0, 14)}`,
                  })
                }
              />
            )}
          </div>
        </>
  );
}
export function DynamiteSettings(props: Props) {
  return <Settings key={scopeKey(props.bindings)} {...props} />;
}
function Settings({ui, bindings}: Props) {
  const work = useConversationWork({ui, bindings}, () => {});
  async function returnToConversation() {
    if (!ui.resource || ui.signal.aborted) return;
    try {
      const result = await ui.navigate(ui.resource);
      if (ui.signal.aborted) return;
      if (result.status === "ready") ui.close();
      else ui.notice({tone: "warning", message: result.status === "unloaded" ? "原对话尚未加载" : result.message ?? "原对话当前不可用"});
    } catch (reason) {
      if (!ui.signal.aborted) ui.notice({tone:"error", message:errorMessage(reason, "无法返回原对话")});
    }
  }
  const [tab, setTab] = useState<"policy" | "work">("policy");
  return <div className="dyn-root dyn-settings-page">
    <header className="dyn-page-header">
      <h1>上下文与压缩</h1>
      <div className="dyn-header-actions">
        <button className="dyn-btn" disabled={!ui.resource} onClick={() => void returnToConversation()}>返回对话</button>
        <button type="button" className="dyn-btn" onClick={() => void openDynamiteWorkbench({ui, bindings})}>
          <UiIcon name="expand" />打开完整工作台
        </button>
      </div>
    </header>
    <nav className="dyn-pane-tabs" aria-label="上下文与压缩">
      <button className="dyn-tab-btn" aria-pressed={tab === "policy"} onClick={() => setTab("policy")}>策略与模型</button>
      <button className="dyn-tab-btn" aria-pressed={tab === "work"} onClick={() => setTab("work")}>工作状态</button>
    </nav>
    <div className="dyn-main">
      {tab === "work" ? <Report work={work} bindings={bindings} /> : <>
        <Feedback work={work} />
        {!work.view || !work.draft ? <p>{work.error || "正在读取配置…"}</p>
          : !work.view.available ? <p>当前对话未装配 Dynamite。</p>
          : <DynamitePolicyEditor work={work}/>}
      </>}
    </div>
  </div>;
}
