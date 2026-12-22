import { useEffect, useRef, useState, type ReactNode } from "react";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import {
  decodeValue,
  isRecord,
  type ExtensionJson,
} from "@pakka/protocol/extensions";
import type { DynamiteWorkbenchView, FlushReceipt } from "../workbench.ts";
import type { DynamiteConfig } from "../config.ts";
import { WorkStatus, workNames } from "./WorkStatus.tsx";
import { PrimaryPanel } from "./PrimaryPanel.tsx";
import { supports } from "./primary.ts";
import { checkSave, readSave, resolveRun, type WorkRequest } from "./receipts.ts";
import type { DynamiteSettingsReceipt, HistorianConfiguration } from "../settings.ts";
import {
  configSchema,
  sameTarget,
  targetSchema,
  viewSchema,
  saveSchema,
  actionKinds,
  type ActionKind,
  receiptSchema,
  nullable,
  historyConfigSchema,
} from "./contract.ts";

type Props = UiViewProps<ExtensionServiceBinding>;
type Pending = {
  target?: ExtensionServiceBinding["target"];
  requestId: string;
  config: DynamiteConfig;
  history: HistorianConfiguration | null;
  expectedVersion: number;
};
class SaveRefused extends Error {}
function readHistory(raw: unknown): HistorianConfiguration | null {
  // SAFETY: the closed wire schema checks the complete Historian configuration before use.
  return decodeValue(
    historyConfigSchema,
    raw,
  ) as unknown as HistorianConfiguration | null;
}
const label: Record<string, string> = {
  policy: "上下文策略",
  model: "压缩模型",
  history: "History Book",
  status: "工作状态",
};
const denied = (error: unknown) =>
  !!error && typeof error === "object" && "outcome" in error && error.outcome === "denied";
const failure = (error: unknown) =>
  error instanceof Error ? error.message : "操作结果暂不可确认";
const asJson = (value: unknown): ExtensionJson =>
  JSON.parse(JSON.stringify(value));
function readView(raw: unknown): DynamiteWorkbenchView {
  // SAFETY: the closed wire schema checks each transmitted identity, configuration, model and status field.
  return decodeValue(viewSchema, raw) as unknown as DynamiteWorkbenchView;
}
function readTarget(raw: unknown) {
  // SAFETY: only the five closed AgentRef fields reach an operation lookup.
  return decodeValue(targetSchema, raw) as unknown as NonNullable<ExtensionServiceBinding["target"]>;
}
function readConfig(raw: unknown): DynamiteConfig {
  // SAFETY: the closed configuration schema checks every value and optional key before accepting local storage.
  return decodeValue(configSchema, raw) as unknown as DynamiteConfig;
}
function Gear() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 3-.6 2.6-2 .9L4 5.7l-2 3.5L4 11v2l-2 1.8 2 3.5 2.4-.8 2 .9L9 21h6l.6-2.6 2-.9 2.4.8 2-3.5-2-1.8v-2l2-1.8-2-3.5-2.4.8-2-.9L15 3Z" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  );
}
function Field({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="dynamite-field">
      <div>
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}
export function DynamiteSettings(props: Props) {
  const { ui, bindings } = props;
  const identity = JSON.stringify([ui.instanceId, bindings.serverId, bindings.personId, bindings.target]);
  return <ConversationSettings key={identity} {...props} />;
}

function ConversationSettings({ ui, bindings }: Props) {
  const target = bindings.target;
  const scope = JSON.stringify([bindings.personId, target?.sessionId, target?.conversationId]);
  const key = target ? "pakka.dynamite.draft." + scope : "";
  const workKey = "pakka.dynamite.work." + scope;
  const lastKey = "pakka.dynamite.flush." + scope;
  const [unconfirmed, setUnconfirmed] = useState<WorkRequest[]>([]);
  const [lastFlush, setLastFlush] = useState<{ requestId: string; flush: FlushReceipt } | null>(null);
  const [stale, setStale] = useState(false);
  const [stored, setStored] = useState<DynamiteSettingsReceipt | null>(null);
  const [view, setView] = useState<DynamiteWorkbenchView | null>(null),
    [draft, setDraft] = useState<DynamiteConfig | null>(null),
    [tab, setTab] = useState("policy"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [conflict, setConflict] = useState<DynamiteWorkbenchView | null>(null),
    [query, setQuery] = useState("");
  const [history, setHistory] = useState<HistorianConfiguration | null>(null);
  const version = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  function signal() {
    const signals = [ui.signal, bindings.signal];
    if (lifetime.current) signals.push(lifetime.current.signal);
    return AbortSignal.any(signals);
  }
  async function call(action: string, input: ExtensionJson) {
    const active = signal();
    const result = await bindings.call(action, input, { signal: active });
    active.throwIfAborted();
    if (result.state !== "done") throw Error("操作结果未知，请按原请求核对");
    return result.value;
  }
  async function read() {
    const result = readView(await call("view", { modelQuery: query }));
    if (!target || !sameTarget(result.target, target))
      throw Error("Conversation 身份已改变");
    return result;
  }
  useEffect(() => {
    const c = new AbortController();
    lifetime.current = c;
    void (async () => {
      try {
        const current = await read();
        if (c.signal.aborted) return;
        setView(current);
        setHistory(current.history);
        version.current = current.version;
        let restored: DynamiteConfig | null = null;
        try {
          const raw = JSON.parse(sessionStorage.getItem(key) ?? "null");
          if (!raw && target) {
            // Legacy drafts have no actor identity. Keep their content untouched;
            // only a verified original operation may restore a pending save.
            const legacy = JSON.parse(sessionStorage.getItem(`pakka.dynamite.${target.sessionId}.${target.conversationId}`) ?? "null");
            const old = legacy?.pending;
            if (typeof old?.requestId === "string" && Number.isSafeInteger(old.expectedVersion)) {
              const request = { requestId: old.requestId, expectedVersion: old.expectedVersion, target };
              const result = await checkSave(bindings, request, signal()).catch(() => null);
              if (c.signal.aborted) return;
              if (result?.kind === "stored") {
                setStored(result.receipt);
                setPending({ ...request, config: result.receipt.config, history: result.receipt.history });
              } else if (result?.kind === "saved") {
                setMessage(`已核实原保存版本 ${result.receipt.version}，当前为版本 ${current.version}`);
              } else if (result?.kind === "rejected") setMessage(result.message);
              else setMessage("旧版保存结果暂时无法核实。请先检查当前配置，原副本已保留。");
            } else if (legacy?.config) setMessage("旧版副本未标注所属账号，已保留。当前显示服务端配置。");
          }
          if (raw?.config) {
            restored = readConfig(raw.config);
            if (Object.hasOwn(raw, "history"))
              setHistory(readHistory(raw.history));
            if (!raw.pending && raw.version !== current.version) setConflict(current);
          }
          if (raw?.pending) {
            const p = raw.pending;
            if (
              typeof p.requestId === "string" &&
              Number.isSafeInteger(p.expectedVersion)
            )
              setPending({
                requestId: p.requestId, expectedVersion: p.expectedVersion,
                target: readTarget(p.target), config: readConfig(p.config), history: readHistory(p.history),
              });
          }
        } catch {
          setMessage("本机编辑副本无法读取，已载入服务端配置");
        }
        setDraft(restored ?? current.config);
        try {
          const list: unknown = JSON.parse(sessionStorage.getItem(workKey) ?? "[]");
          if (Array.isArray(list)) {
            const requests: WorkRequest[] = [];
            for (const kind of actionKinds) {
              const saved = list.find(row => row?.kind === kind);
              if (typeof saved?.requestId === "string" && saved.requestId.length <= 256)
                requests.push({ kind, requestId: saved.requestId, target: readTarget(saved.target) });
            }
            const previous = current.canConfigure && !requests.some(r => r.kind === "flush")
              ? JSON.parse(sessionStorage.getItem(lastKey) ?? "null") : null;
            if (requests.length || previous) {
              setUnconfirmed(requests);
              if (requests.length) setTab("status");
              setBusy(true);
              try {
                const unresolved: WorkRequest[] = [];
                for (const request of requests) {
                  if (c.signal.aborted) return;
                  if (!await resolveWork(request, "check")) unresolved.push(request);
                }
                if (c.signal.aborted) return;
                if (requests.length) remember(unresolved);
                if (previous?.kind === "flush" && typeof previous.requestId === "string") {
                  const original = { kind: "flush" as const, requestId: previous.requestId, target: readTarget(previous.target) };
                  if (!await resolveWork(original, "check") && !c.signal.aborted)
                    setMessage("上次应用回执暂时无法读取，请重新打开核对");
                }
              } finally {
                if (!c.signal.aborted) setBusy(false);
              }
            }
          }
        } catch {
          setMessage("无法读取待核对操作，请先核实上次结果");
        }
      } catch (reason) {
        if (!c.signal.aborted) setError(failure(reason));
      }
    })();
    return () => c.abort();
  }, [ui, bindings, key]);
  function cacheDraft(request: Pending | null) {
    if (!draft || !key) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({ config: draft, history, version: version.current, pending: request }));
    } catch {
      setMessage("本机编辑副本未能保存；离开页面前请核对结果");
    }
  }
  useEffect(() => cacheDraft(pending), [draft, history, pending, key]);
  useEffect(() => {
    if (!view) return;
    let active = true;
    const timer = setTimeout(() => {
      void read()
        .then((result) => {
          if (active)
            setView((previous) =>
              previous
                ? {
                    ...previous,
                    models: result.models,
                    modelsTruncated: result.modelsTruncated,
                  }
                : result,
            );
        })
        .catch((reason) => {
          if (active) setError(failure(reason));
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);
  const dirty =
      !!draft &&
      !!view &&
      (JSON.stringify(draft) !== JSON.stringify(view.config) ||
        JSON.stringify(history) !== JSON.stringify(view.history)),
    editable = !!view?.available && !!view?.canConfigure && !busy && !pending;
  function change<K extends keyof DynamiteConfig>(
    key: K,
    value: DynamiteConfig[K],
  ) {
    if (!editable || !draft) return;
    setDraft({ ...draft, [key]: value });
    setMessage("");
  }
  function accept(current: DynamiteWorkbenchView) {
    setView(current);
    version.current = current.version;
    setDraft(current.config);
    setHistory(current.history);
    setPending(null);
    setStored(null);
    setConflict(null);
    setMessage("已保存配置");
  }
  async function finishSave(receipt: DynamiteSettingsReceipt) {
    if (!view) return;
    const { config, history, version } = receipt;
    accept(view.version > version ? view : { ...view, config, history, version });
    if (view.version > version) setMessage(`已核实保存版本 ${version}，上次读取的是版本 ${view.version}`);
    try {
      const current = await read();
      accept(current);
      setStale(false);
      if (current.version !== version) setMessage(`已保存版本 ${version}，当前为版本 ${current.version}`);
    } catch (reason) {
      refreshFailed(reason);
    }
  }

  async function verifySave(request: Pending) {
    const result = await checkSave(bindings, request, signal());
    if (!result) {
      setError("尚未找到原保存回执，请稍后再次核对");
    } else if (result.kind === "stored") {
      setStored(result.receipt);
    } else if (result.kind === "saved") {
      await finishSave(result.receipt);
    } else {
      setPending(null);
      setError(result.message);
      await refresh();
    }
  }

  async function save() {
    if (!target || !view || !draft || !dirty || pending) return;
    if (
      draft.autoCompress &&
      !view.config.autoCompress &&
      !window.confirm("开启自动生成摘要后，将按阈值发起压缩模型调用。确认开启？")
    ) return;
    const request = {
      target,
      requestId: crypto.randomUUID(),
      expectedVersion: version.current,
      config: structuredClone(draft),
      history: structuredClone(history),
    };
    setBusy(true);
    setError("");
    try {
      let input: ExtensionJson;
      try {
        input = decodeValue(saveSchema, asJson({
          config: request.config, history: request.history, expectedVersion: request.expectedVersion,
        }));
      } catch {
        throw new SaveRefused("请检查数值范围和必填项");
      }
      cacheDraft(request);
      setPending(request);
      const active = signal();
      const op = await bindings.call("save", input, { requestId: request.requestId, signal: active });
      active.throwIfAborted();
      const result = readSave(bindings, request, op);
      if (!result) throw Error("保存结果未知");
      if (result.kind === "rejected")
        throw new SaveRefused(result.code === "conflict" ? "配置版本已更新，请核对后保存" : result.message);
      await finishSave(result.receipt);
    } catch (reason) {
      if (reason instanceof SaveRefused || denied(reason)) {
        setPending(null);
        setError(failure(reason));
        await refresh();
      } else if (!signal().aborted) {
        await verifySave(request).catch(() => setError("保存结果待核对，请保留原请求"));
      }
    } finally {
      setBusy(false);
    }
  }
  async function reconcile() {
    if (!pending) return;
    setBusy(true);
    setError("");
    try {
      if (!stored) return await verifySave(pending);
      const receipt = decodeValue(nullable(receiptSchema), await call("reconcile", { requestId: stored.requestId }));
      if (!isRecord(receipt) || receipt.requestId !== stored.requestId || receipt.actorId !== bindings.personId ||
          receipt.version !== stored.version || !isRecord(receipt.target) ||
          receipt.target.sessionId !== target?.sessionId || receipt.target.conversationId !== target?.conversationId)
        throw Error("未能确认应用结果，请核对原配置");
      await finishSave(stored);
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setBusy(false);
    }
  }

  function refreshFailed(reason: unknown) {
    if (denied(reason)) {
      setView(null);
      setError("原对话访问受限，请返回对话重新打开");
    } else {
      setStale(true);
      setError("刷新失败，请稍后再试。已取得的回执仍可核对。");
    }
  }
  async function refresh() {
    try {
      const current = await read();
      setView(current);
      setStale(false);
      if (current.version !== version.current && !pending) setConflict(current);
    } catch (reason) {
      refreshFailed(reason);
    }
  }
  function remember(requests: WorkRequest[]) {
    setUnconfirmed(requests);
    try {
      sessionStorage.setItem(workKey, JSON.stringify(requests));
    } catch {
      setMessage("未能保留操作编号，请在本页核对结果");
    }
  }
  function canRun(kind: ActionKind) {
    return editable && !unconfirmed.some(item => item.kind === kind);
  }
  async function resolveWork(request: WorkRequest, mode: "run" | "check") {
    const active = signal();
    const receipt = await resolveRun(bindings, request, mode, active);
    if (!receipt || active.aborted) return false;
    if (receipt.kind === "flush") {
      setLastFlush({ requestId: request.requestId, flush: receipt.flush });
      try {
        // Keep only the original lookup identity; reauthorize the result on reopen.
        sessionStorage.setItem(lastKey, JSON.stringify(request));
      } catch {
        setMessage("上次应用编号未能保存，请在本页核对");
      }
    } else setMessage(`已收到「${workNames[receipt.kind]}」回执`);
    return true;
  }
  async function action(kind: ActionKind, original?: WorkRequest) {
    if (busy || (!original && !canRun(kind))) return;
    if (!original && kind === "compress" && !window.confirm("尝试生成新摘要可能调用模型。继续？")) return;
    const request = original ?? { kind, requestId: crypto.randomUUID(), target };
    const others = unconfirmed.filter(item => item.kind !== kind);
    if (!original) {
      remember([...others, request]);
      if (kind === "flush") setLastFlush(null);
    }
    setBusy(true);
    setError("");
    try {
      if (await resolveWork(request, original ? "check" : "run")) {
        if (!signal().aborted) remember(others);
      } else if (original) setError("原操作仍未确认，请稍后再核对。");
      if (!signal().aborted) await refresh();
    } catch (reason) {
      if (!signal().aborted) {
        if (!original && denied(reason)) remember(others);
        setError(failure(reason));
      }
    } finally {
      setBusy(false);
    }
  }
  const number = (
    name: keyof DynamiteConfig,
    title: string,
    min = 0,
    description?: string,
  ) =>
    draft && (
      <Field title={title} description={description}>
        <input
          type="number"
          min={min}
          step="1"
          value={String(draft[name])}
          disabled={!editable}
          onChange={(event) => {
            if (event.target.value !== "")
              change(name, Number(event.target.value) as never);
          }}
        />
      </Field>
    );
  async function returnToConversation() {
    if (!ui.resource) return;
    try {
      const result = await ui.navigate(ui.resource);
      if (ui.signal.aborted) return;
      if (result.status === "ready") ui.close();
      else setError(result.status === "unloaded" ? "原对话尚未加载" : result.message ?? "原对话当前不可用");
    } catch (reason) {
      if (!ui.signal.aborted) setError(failure(reason));
    }
  }
  const heading = (
    <header className="dynamite-heading">
      <Gear />
      <div>
        <h1>Dynamite</h1>
        {target && <p>Conversation {target.conversationId} · 所属 Session：{target.sessionId}</p>}
      </div>
      <button disabled={!ui.resource} onClick={returnToConversation}>返回对话</button>
    </header>
  );
  if (!view || !draft)
    return (
      <div className="dynamite-page">
        {heading}
        <div className="dynamite-layout">
          <div className="dynamite-content dynamite-fallback">
            {!error ? <p role="status">正在读取 Dynamite 配置…</p> : <>
              <h2>工作状态</h2>
              <p role="alert">暂时无法读取设置。请返回原对话重新打开，或核对当前访问权限。</p>
              <details><summary>查看原因</summary><p>{error}</p></details>
              {target && supports("primary-work") && (
                <PrimaryPanel client={bindings} busy={false} stale unsaved={false} fallback={null} />
              )}
            </>}
          </div>
        </div>
      </div>
    );
  return (
    <div className="dynamite-page">
      {heading}
      <div className="dynamite-layout">
        <nav aria-label="Dynamite 设置分组">
          {Object.entries(label).map(([id, title]) => (
            <button
              key={id}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}
            >
              {title}
            </button>
          ))}
        </nav>
        <main className="dynamite-content">
          {!view.available && (
            <p className="dynamite-callout">
              当前 Conversation 尚未装配 Dynamite。启用插件后可编辑上下文策略。
            </p>
          )}
          {!view.canConfigure && (
            <p className="dynamite-callout">
              当前身份可以查看配置；修改需要管理权限。
            </p>
          )}
          {tab === "policy" && (
            <>
              <h2>上下文策略</h2>
              <p>保留原始历史，按当前策略整理发给模型的上下文。</p>
              <Field title="启用上下文策略">
                <input
                  aria-label="启用上下文策略"
                  type="checkbox"
                  checked={draft.enabled}
                  disabled={!editable}
                  onChange={(event) => change("enabled", event.target.checked)}
                />
              </Field>
              <Field
                title="自动生成摘要"
                description="达到阈值后自动发起压缩调用；生成完成后成为可应用的摘要。"
              >
                <input
                  aria-label="自动生成摘要"
                  type="checkbox"
                  checked={draft.autoCompress}
                  disabled={!editable}
                  onChange={(event) =>
                    change("autoCompress", event.target.checked)
                  }
                />
              </Field>
              <Field title="普通水位线的应用方式" description="摘要生成与应用分别控制。主动管理只应用 Agent 排队的变更。">
                <select aria-label="普通水位线的应用方式" value={draft.applicationMode} disabled={!editable} onChange={event=>change("applicationMode", event.target.value as DynamiteConfig["applicationMode"])}>
                  <option value="automatic">应用 Agent 变更与后台摘要</option>
                  <option value="agent">由 Agent 主动管理</option>
                </select>
              </Field>
              <Field title="Force-Compact 线" description="预计请求达到该比例时，额外尝试应用就绪材料。留空关闭此策略。此处不设置输入硬上限，也不授权裁切。">
                <input aria-label="Force-Compact 线" type="number" min="81" max="99" step="1" placeholder="未启用" value={draft.forceThresholdPercentage??""} disabled={!editable} onChange={event=>change("forceThresholdPercentage",event.target.value===""?null:Number(event.target.value))}/>
              </Field>
              <Field title="上下文整理提示" description="接近水位线或获准材料需要整理时提示 Agent。主动唤起后续 turn 由宿主另外装配。">
                <input aria-label="上下文整理提示" type="checkbox" checked={draft.sidekick} disabled={!editable} onChange={event=>change("sidekick",event.target.checked)}/>
              </Field>
              <section className="dynamite-setting">
                <h3>触发阈值</h3>
                <div className="dynamite-inline">
                  <select
                    aria-label="触发阈值单位"
                    value={draft.threshold.mode}
                    disabled={!editable}
                    onChange={(event) =>
                      change(
                        "threshold",
                        event.target.value === "percentage"
                          ? { mode: "percentage", percentage: 65 }
                          : { mode: "tokens", tokens: 100000 },
                      )
                    }
                  >
                    <option value="percentage">窗口百分比</option>
                    <option value="tokens">绝对 Token</option>
                  </select>
                  <input
                    aria-label="触发阈值"
                    type="number"
                    min={draft.threshold.mode === "percentage" ? 0.0001 : 1}
                    max={draft.threshold.mode === "percentage" ? 80 : undefined}
                    step="any"
                    disabled={!editable}
                    value={
                      draft.threshold.mode === "percentage"
                        ? draft.threshold.percentage
                        : draft.threshold.tokens
                    }
                    onChange={(event) => {
                      if (event.target.value)
                        change(
                          "threshold",
                          draft.threshold.mode === "percentage"
                            ? {
                                mode: "percentage",
                                percentage: Number(event.target.value),
                              }
                            : {
                                mode: "tokens",
                                tokens: Number(event.target.value),
                              },
                        );
                    }}
                  />
                </div>
                {draft.threshold.mode === "percentage" && (
                  <input
                    aria-label="阈值快捷调整"
                    type="range"
                    min="1"
                    max="80"
                    value={draft.threshold.percentage}
                    disabled={!editable}
                    onChange={(event) =>
                      change("threshold", {
                        mode: "percentage",
                        percentage: Number(event.target.value),
                      })
                    }
                  />
                )}
                <p>日常整理参考最近报告的输入用量。此阈值不限制发送，也不授权裁切。</p>
              </section>
              <section className="dynamite-setting">
                <h3>最近内容保护</h3>
                <div className="dynamite-inline">
                  {(["steps", "tokens"] as const).map((name) => (
                    <label key={name}>
                      {name === "steps" ? "步骤" : "Token"}
                      <input
                        type="number"
                        min={name === "steps" ? 2 : 1}
                        value={draft.protectedTail[name]}
                        disabled={!editable}
                        onChange={(event) => {
                          if (event.target.value)
                            change("protectedTail", {
                              ...draft.protectedTail,
                              [name]: Number(event.target.value),
                            });
                        }}
                      />
                    </label>
                  ))}
                </div>
                <p>
                  两项保护取并集。一步包含完整助手响应及其工具结果，至少保留 2
                  步。
                </p>
              </section>
              <details>
                <summary>高级触发条件</summary>
                {number("queueThresholdTokens", "占用未知时的队列阈值", 1)}
              </details>
            </>
          )}
          {tab === "model" && (
            <>
              <h2>压缩模型</h2>
              <p>从已配置、可用的模型中选择。每次重试都计入调用用量。</p>
              <label className="dynamite-search">
                查找模型
                <input
                  placeholder="模型名称或 ID"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <Field title="压缩模型">
                <select
                  aria-label="压缩模型"
                  disabled={!editable}
                  value={draft.compressionModel ?? ""}
                  onChange={(event) =>
                    change("compressionModel", event.target.value || undefined)
                  }
                >
                  <option value="">沿用当前对话模型</option>
                  {draft.compressionModel &&
                    !view.models.some(
                      (model) => model.key === draft.compressionModel,
                    ) && (
                      <option value={draft.compressionModel}>
                        {draft.compressionModel}（当前选择）
                      </option>
                    )}
                  {view.models
                    .filter(
                      (model) =>
                        model.key === draft.compressionModel ||
                        `${model.key} ${model.name}`
                          .toLowerCase()
                          .includes(query.toLowerCase()),
                    )
                    .map((model) => (
                      <option
                        key={model.key}
                        value={model.key}
                        disabled={!model.available}
                      >
                        {model.name} · {model.key}
                        {model.available ? "" : "（不可用）"}
                      </option>
                    ))}
                </select>
              </Field>
              <Field title="Thinking">
                <select
                  aria-label="压缩 Thinking"
                  value={draft.compressionThinkingLevel ?? ""}
                  disabled={!editable}
                  onChange={(event) =>
                    change(
                      "compressionThinkingLevel",
                      (event.target
                        .value as DynamiteConfig["compressionThinkingLevel"]) ||
                        undefined,
                    )
                  }
                >
                  <option value="">沿用模型规则</option>
                  {(
                    view.models.find(
                      (model) => model.key === draft.compressionModel,
                    )?.thinkingLevels ?? [
                      "off",
                      "minimal",
                      "low",
                      "medium",
                      "high",
                      "xhigh",
                      "max",
                    ]
                  ).map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </Field>
              <div className="dynamite-callout">
                <strong>
                  {view.execution?.mode === "conversation"
                    ? "连续纠错"
                    : "独立重试"}
                </strong>
                <p>
                  {view.execution?.mode === "conversation"
                    ? "内部 Conversation 保留先前提交和校验反馈，由同一模型自动修正。"
                    : "每次从相同原始材料重新生成，当前模型达到尝试次数后转入备用模型。"}
                </p>
                <p>执行方式由当前宿主装配提供。</p>
              </div>
              {view.execution?.mode === "independent" && (
                <>
                  {number(
                    "compressionAttemptsPerModel",
                    "每个模型的尝试次数",
                    1,
                  )}
                  <Field
                    title="备用模型"
                    description="按顺序，每行填写一个已配置模型 ID。"
                  >
                    <textarea
                      aria-label="备用模型"
                      value={draft.compressionFallbackModels.join("\n")}
                      disabled={!editable}
                      onChange={(event) =>
                        change(
                          "compressionFallbackModels",
                          event.target.value.split("\n").filter(Boolean),
                        )
                      }
                    />
                  </Field>
                  <Field title="最后尝试当前对话模型">
                    <input
                      aria-label="最后尝试当前对话模型"
                      type="checkbox"
                      checked={draft.compressionFallbackToSessionModel}
                      disabled={!editable}
                      onChange={(event) =>
                        change(
                          "compressionFallbackToSessionModel",
                          event.target.checked,
                        )
                      }
                    />
                  </Field>
                </>
              )}
              {view.execution?.mode === "conversation" && (
                <p>
                  每批最多 {view.execution.maxCalls ?? "宿主规定的"} 次请求。
                </p>
              )}
              <Field title="产物格式">
                <select
                  aria-label="产物格式"
                  value={draft.compressionFormat}
                  disabled={
                    !editable || view.execution?.mode === "conversation"
                  }
                  onChange={(event) =>
                    change(
                      "compressionFormat",
                      event.target.value as "text" | "tool",
                    )
                  }
                >
                  <option value="tool">结构化产物</option>
                  <option value="text">文本摘要</option>
                </select>
              </Field>
              <details>
                <summary>窗口与输出</summary>
                {number("compressionWindowTokens", "最小窗口 Token", 1)}
                {number("compressionMaxWindowTokens", "最大窗口 Token", 1)}
                {number("compressionContextSteps", "前文步骤", 0)}
                {number(
                  "compressionMaxOutputTokens",
                  "输出上限",
                  0,
                  "0 沿用模型及宿主约束。",
                )}
              </details>
              <label className="dynamite-setting">
                摘要要求
                <textarea
                  value={draft.compressionInstructions}
                  disabled={!editable}
                  maxLength={16384}
                  onChange={(event) =>
                    change("compressionInstructions", event.target.value)
                  }
                />
              </label>
            </>
          )}
          {tab === "history" && (
            <>
              <h2>History Book</h2>
              <label className="dynamite-search">
                查找模型
                <input
                  placeholder="模型名称或 ID"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <p>把结构化压缩产物整理为可独立阅读和编辑的历史记录。</p>
              <Field title="记史模型">
                <select
                  aria-label="记史模型"
                  disabled={!editable}
                  value={history?.modelKey ?? ""}
                  onChange={(event) =>
                    setHistory(
                      event.target.value
                        ? {
                            modelKey: event.target.value,
                            maxCalls: history?.maxCalls ?? 4,
                            maxAttempts: history?.maxAttempts ?? 100,
                          }
                        : null,
                    )
                  }
                >
                  <option value="">尚未配置</option>
                  {view.models.map((model) => (
                    <option
                      key={model.key}
                      value={model.key}
                      disabled={!model.available}
                    >
                      {model.name} · {model.key}
                    </option>
                  ))}
                </select>
              </Field>
              {history && (
                <>
                  <Field title="单批调用上限">
                    <input
                      aria-label="记史单批调用上限"
                      type="number"
                      min="1"
                      max="32"
                      value={history.maxCalls}
                      disabled={!editable}
                      onChange={(event) =>
                        setHistory({
                          ...history,
                          maxCalls: Number(event.target.value),
                        })
                      }
                    />
                  </Field>
                  <Field
                    title="Book 累计调用上限"
                    description="已消耗次数在重开后保留；调整上限不会清空用量。"
                  >
                    <input
                      aria-label="Book 累计调用上限"
                      type="number"
                      min={history.maxCalls}
                      value={history.maxAttempts}
                      disabled={!editable}
                      onChange={(event) =>
                        setHistory({
                          ...history,
                          maxAttempts: Number(event.target.value),
                        })
                      }
                    />
                  </Field>
                  <p>先保存模型与预算，再从后续产物启用记史。</p>
                </>
              )}
              {view.historian ? (
                <>
                  <div className="dynamite-callout">
                    {view.historian.mode === "enabled"
                      ? "已启用"
                      : view.historian.mode === "paused"
                        ? "已暂停"
                        : "已关闭"}{" "}
                    · {view.historian.running ? "正在记史" : "当前空闲"}
                    <p>已处理至版本 {view.historian.afterVersion}</p>
                    {view.historian.lastError && (
                      <p role="alert">{view.historian.lastError}</p>
                    )}
                  </div>
                  <div className="dynamite-inline">
                    <button
                      disabled={!canRun("history-enable") || dirty}
                      onClick={() => void action("history-enable")}
                    >
                      从后续产物启用
                    </button>
                    <button
                      disabled={!canRun("history-pause") || view.historian.mode !== "enabled"}
                      onClick={() => void action("history-pause")}
                    >
                      暂停
                    </button>
                    <button
                      disabled={!canRun("history-disable") || view.historian.mode === "disabled"}
                      onClick={() => void action("history-disable")}
                    >
                      关闭
                    </button>
                  </div>
                  <p>暂停保留追赶位置；关闭后已发表的 Book 继续保留。</p>
                </>
              ) : (
                <div className="dynamite-callout">
                  选择记史模型并保存配置后，可从后续结构化产物启用 History
                  Book。
                </div>
              )}
            </>
          )}
          {unconfirmed.map(request => (
            <section className="dynamite-callout" role="status" key={request.requestId}>
              <h3>{workNames[request.kind]} · 结果待核对</h3>
              <p>原请求 {request.requestId}。核对只查回执，不会重复执行。</p>
              <button disabled={busy} onClick={() => void action(request.kind, request)}>核对原操作</button>
            </section>
          ))}
          {tab === "status" && (
            <WorkStatus view={view} client={bindings} unsaved={dirty || !!pending || !!conflict}
              receipt={view.canConfigure ? lastFlush : null} stale={stale} busy={busy} canRun={canRun} run={action}
              refresh={async () => {
                setBusy(true);
                setError("");
                try { await refresh(); } finally { setBusy(false); }
              }} />
          )}
          {view.modelsTruncated && (tab === "model" || tab === "history") && (
            <p>当前显示前 128 项，请输入模型名称或 ID 缩小范围。</p>
          )}
          {error && (
            <p role="alert" className="dynamite-error">
              {error}
            </p>
          )}
          {conflict && (
            <section className="dynamite-callout">
              <h3>配置已由其他设备更新</h3>
              <p>本机编辑仍然保留。保存前请选择继续编辑的版本。</p>
              <details>
                <summary>核对两个版本</summary>
                <div className="dynamite-diff">
                  <pre>{JSON.stringify(draft, null, 2)}</pre>
                  <pre>{JSON.stringify(conflict.config, null, 2)}</pre>
                </div>
              </details>
              <div className="dynamite-inline">
                <button disabled={!!pending} onClick={() => accept(conflict)}>
                  采用已保存配置
                </button>
                <button
                  disabled={!!pending}
                  onClick={() => {
                    version.current = conflict.version;
                    setView(conflict);
                    setConflict(null);
                    setMessage("保留本机编辑，请检查后保存");
                  }}
                >
                  保留本机编辑
                </button>
              </div>
            </section>
          )}
        </main>
      </div>
      <footer className="dynamite-savebar">
        <p role="status">
          {busy
            ? "正在处理…"
            : pending
              ? stored ? `版本 ${stored.version} 已保存，运行时应用待确认` : "保存结果待核对"
              : message || dirty
                ? message || "有未保存修改"
                : "配置未修改"}
        </p>
        <div>
          {pending ? (
            <button onClick={() => void reconcile()} disabled={busy || (!!stored && !view.canConfigure)}>
              {stored ? "应用当前已保存配置" : "核对原保存结果"}
            </button>
          ) : (
            <>
              <button
                disabled={!editable || !dirty}
                onClick={() => {
                  setDraft(view.config);
                  setHistory(view.history);
                  setMessage("");
                }}
              >
                撤销修改
              </button>
              <button
                className="dynamite-primary"
                disabled={!editable || !dirty || !!conflict}
                onClick={() => void save()}
              >
                保存配置
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
