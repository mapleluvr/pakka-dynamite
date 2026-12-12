import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import {
  decodeValue,
  isRecord,
  type ExtensionJson,
} from "@pakka/protocol/extensions";
import type { DynamiteWorkbenchView } from "../workbench.ts";
import type { DynamiteConfig } from "../config.ts";
import type { HistorianConfiguration } from "../settings.ts";
import {
  configSchema,
  viewSchema,
  saveSchema,
  saveResultSchema,
  receiptSchema,
  nullable,
  historyConfigSchema,
} from "./contract.ts";

type Props = UiViewProps<ExtensionServiceBinding>;
type Pending = {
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
const failure = (error: unknown) =>
  error instanceof Error ? error.message : "操作结果暂不可确认";
const asJson = (value: unknown): ExtensionJson =>
  JSON.parse(JSON.stringify(value));
function readView(raw: unknown): DynamiteWorkbenchView {
  // SAFETY: the closed wire schema checks each transmitted identity, configuration, model and status field.
  return decodeValue(viewSchema, raw) as unknown as DynamiteWorkbenchView;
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
export type DynamiteFieldError = {
  field: string;
  label: string;
  tab: "policy" | "model" | "history";
  message: string;
};

export function validateDynamiteSettings(
  config: DynamiteConfig,
  history: HistorianConfiguration | null,
): {
  errors: Record<string, string>;
  list: DynamiteFieldError[];
  summary: string;
} {
  const list: DynamiteFieldError[] = [];
  const add = (
    field: string,
    label: string,
    tab: DynamiteFieldError["tab"],
    message: string,
  ) => list.push({ field, label, tab, message });

  if (
    config.forceThresholdPercentage !== null &&
    (typeof config.forceThresholdPercentage !== "number" ||
      !Number.isFinite(config.forceThresholdPercentage) ||
      config.forceThresholdPercentage < 80.001 ||
      config.forceThresholdPercentage > 99.999)
  ) {
    add(
      "forceThresholdPercentage",
      "Force-Compact 线",
      "policy",
      "须留空或填写 81 至 99 之间的数值",
    );
  }
  if (config.threshold.mode === "percentage") {
    const pct = config.threshold.percentage;
    if (
      typeof pct !== "number" ||
      !Number.isFinite(pct) ||
      pct < 0.0001 ||
      pct > 80
    ) {
      add("threshold", "触发阈值", "policy", "百分比须大于 0 且不超过 80");
    }
  } else {
    const tokens = config.threshold.tokens;
    if (!Number.isSafeInteger(tokens) || tokens < 1) {
      add("threshold", "触发阈值", "policy", "Token 数须为不小于 1 的整数");
    }
  }
  if (
    !Number.isSafeInteger(config.protectedTail.steps) ||
    config.protectedTail.steps < 2
  ) {
    add("protectedTail.steps", "最近内容保护（步骤）", "policy", "须为不小于 2 的整数");
  }
  if (
    !Number.isSafeInteger(config.protectedTail.tokens) ||
    config.protectedTail.tokens < 1
  ) {
    add("protectedTail.tokens", "最近内容保护（Token）", "policy", "须为不小于 1 的整数");
  }
  if (
    !Number.isSafeInteger(config.queueThresholdTokens) ||
    config.queueThresholdTokens < 1
  ) {
    add("queueThresholdTokens", "可精简队列阈值", "policy", "须为不小于 1 的整数");
  }
  if (
    !Number.isSafeInteger(config.compressionAttemptsPerModel) ||
    config.compressionAttemptsPerModel < 1 ||
    config.compressionAttemptsPerModel > 128
  ) {
    add(
      "compressionAttemptsPerModel",
      "每个模型的尝试次数",
      "model",
      "须为 1 至 128 的整数",
    );
  }
  if (
    !Number.isSafeInteger(config.compressionWindowTokens) ||
    config.compressionWindowTokens < 1
  ) {
    add("compressionWindowTokens", "最小窗口 Token", "model", "须为不小于 1 的整数");
  }
  if (
    !Number.isSafeInteger(config.compressionMaxWindowTokens) ||
    config.compressionMaxWindowTokens < 1
  ) {
    add("compressionMaxWindowTokens", "最大窗口 Token", "model", "须为不小于 1 的整数");
  }
  if (
    !Number.isSafeInteger(config.compressionContextSteps) ||
    config.compressionContextSteps < 0
  ) {
    add("compressionContextSteps", "前文步骤", "model", "须为不小于 0 的整数");
  }
  if (
    !Number.isSafeInteger(config.compressionMaxOutputTokens) ||
    config.compressionMaxOutputTokens < 0
  ) {
    add("compressionMaxOutputTokens", "输出上限", "model", "须为不小于 0 的整数");
  }
  if (history) {
    if (
      !Number.isSafeInteger(history.maxCalls) ||
      history.maxCalls < 1 ||
      history.maxCalls > 32
    ) {
      add("history.maxCalls", "单批调用上限", "history", "须为 1 至 32 的整数");
    }
    if (!Number.isSafeInteger(history.maxAttempts) || history.maxAttempts < 1) {
      add(
        "history.maxAttempts",
        "Book 累计调用上限",
        "history",
        "须为不小于 1 的整数",
      );
    }
  }
  const errors = Object.fromEntries(
    list.map((item) => [item.field, `${item.label}：${item.message}。`]),
  );
  const summary =
    list.length > 0
      ? `无法保存配置，请修正以下字段：${list.map((item) => `${item.label}（${item.message}）`).join("；")}。`
      : "";
  return { errors, list, summary };
}

type FieldControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
};

function Field({
  title,
  description,
  error,
  id,
  children,
}: {
  title: string;
  description?: string;
  error?: string;
  id?: string;
  children: ReactNode | ((control: FieldControlProps) => ReactNode);
}) {
  const generatedId = useId();
  const isRenderProp = typeof children === "function";
  const controlId = id ?? generatedId;
  const descriptionId = description ? `${controlId}-desc` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy =
    [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
  const controlProps: FieldControlProps = {
    id: controlId,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(error ? { "aria-invalid": true as const } : {}),
  };
  return (
    <div className="dynamite-field">
      <div>
        {isRenderProp || id ? (
          <label htmlFor={controlId} className="dynamite-field-label">
            {title}
          </label>
        ) : (
          <h3>{title}</h3>
        )}
        {description && <p id={descriptionId}>{description}</p>}
        {error && (
          <p id={errorId} className="dynamite-error dynamite-field-error">
            {error}
          </p>
        )}
      </div>
      {isRenderProp ? children(controlProps) : children}
    </div>
  );
}
export function DynamiteSettings({ ui, bindings }: Props) {
  const target = bindings.target,
    key = target
      ? `pakka.dynamite.${target.sessionId}.${target.conversationId}`
      : "";
  const formId = useId();
  const [view, setView] = useState<DynamiteWorkbenchView | null>(null),
    [draft, setDraft] = useState<DynamiteConfig | null>(null),
    [tab, setTab] = useState("policy"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}),
    [message, setMessage] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [conflict, setConflict] = useState<DynamiteWorkbenchView | null>(null),
    [query, setQuery] = useState("");
  const [history, setHistory] = useState<HistorianConfiguration | null>(null);
  const draftRef = useRef(draft),
    version = useRef(0),
    abort = useRef<AbortController | null>(null);
  draftRef.current = draft;
  async function call(
    action: string,
    input: ExtensionJson,
    requestId?: string,
  ) {
    const result = await bindings.call(action, input, {
      ...(requestId ? { requestId } : {}),
      signal: AbortSignal.any([ui.signal, bindings.signal]),
    });
    if (result.state !== "done") throw Error("操作结果未知，请按原请求核对");
    return result.value;
  }
  async function read() {
    const result = readView(await call("view", { modelQuery: query }));
    if (
      !target ||
      result.target.sessionId !== target.sessionId ||
      result.target.conversationId !== target.conversationId ||
      result.target.incarnation !== target.incarnation
    )
      throw Error("Conversation 身份已改变");
    return result;
  }
  useEffect(() => {
    const c = new AbortController();
    abort.current = c;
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
          if (raw?.config) {
            restored = readConfig(raw.config);
            if (Object.hasOwn(raw, "history"))
              setHistory(readHistory(raw.history));
            if (raw.version !== current.version) setConflict(current);
          }
          if (raw?.pending) {
            const p = raw.pending;
            if (
              typeof p.requestId === "string" &&
              Number.isSafeInteger(p.expectedVersion)
            )
              setPending({ ...p, config: readConfig(p.config) });
          }
        } catch {
          setMessage("本机编辑副本无法读取，已载入服务端配置");
        }
        setDraft(restored ?? current.config);
      } catch (reason) {
        if (!c.signal.aborted) setError(failure(reason));
      }
    })();
    return () => c.abort();
  }, [ui, bindings, key]);
  useEffect(() => {
    if (!draft || !key) return;
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({
          config: draft,
          history,
          version: version.current,
          pending,
        }),
      );
    } catch {
      setMessage("本机编辑副本未能保存；离开页面前请保存配置");
    }
  }, [draft, history, pending, key]);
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
  function clearFieldError(field: string) {
    setFieldErrors((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }
  function change<K extends keyof DynamiteConfig>(
    key: K,
    value: DynamiteConfig[K],
  ) {
    if (!editable || !draft) return;
    setDraft({ ...draft, [key]: value });
    clearFieldError(String(key));
    if (key === "protectedTail") {
      clearFieldError("protectedTail.steps");
      clearFieldError("protectedTail.tokens");
    }
    setMessage("");
  }
  function accept(current: DynamiteWorkbenchView) {
    setView(current);
    version.current = current.version;
    setDraft(current.config);
    setHistory(current.history);
    setPending(null);
    setConflict(null);
    setFieldErrors({});
    setMessage("已保存配置");
  }
  async function save() {
    if (!view || !draft || !dirty || pending) return;
    const validation = validateDynamiteSettings(draft, history);
    if (validation.list.length > 0) {
      setFieldErrors(validation.errors);
      setError(validation.summary);
      setMessage("");
      const first = validation.list[0]!;
      setTab(first.tab);
      if (typeof document !== "undefined") {
        requestAnimationFrame(() => {
          document.getElementById(`${formId}-${first.field}`)?.focus();
        });
      }
      return;
    }
    setFieldErrors({});
    if (
      draft.autoCompress &&
      !view.config.autoCompress &&
      !window.confirm(
        "开启自动生成摘要后，将按阈值发起压缩模型调用。确认开启？",
      )
    )
      return;
    const request = {
      requestId: crypto.randomUUID(),
      expectedVersion: version.current,
      config: structuredClone(draft),
      history: structuredClone(history),
    };
    setBusy(true);
    setError("");
    try {
      try {
        decodeValue(
          saveSchema,
          asJson({
            config: request.config,
            history: request.history,
            expectedVersion: request.expectedVersion,
          }),
        );
      } catch (reason) {
        throw new SaveRefused(
          reason instanceof Error && reason.message
            ? `配置校验未通过：${reason.message}`
            : "配置校验未通过，请核对上方字段提示。",
        );
      }
      setPending(request);
      const result = decodeValue(
        saveResultSchema,
        await call(
          "save",
          asJson({
            config: request.config,
            history: request.history,
            expectedVersion: request.expectedVersion,
          }),
          request.requestId,
        ),
      );
      if (isRecord(result) && result.kind === "rejected")
        throw new SaveRefused(
          result.code === "conflict"
            ? "配置版本已更新，请核对后保存"
            : String(result.message),
        );
      accept(await read());
    } catch (reason) {
      if (
        reason instanceof SaveRefused ||
        (reason &&
          typeof reason === "object" &&
          "outcome" in reason &&
          reason.outcome === "denied")
      )
        setPending(null);
      setError(failure(reason));
      try {
        const current = await read();
        setView(current);
        if (current.version !== request.expectedVersion) setConflict(current);
      } catch {
        setMessage("服务暂不可得，保留原请求待核对");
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
      const operation = await bindings.operationByRequest(pending.requestId);
      if (
        operation.state === "done" &&
        isRecord(operation.value) &&
        operation.value.kind === "rejected"
      ) {
        const current = await read();
        setView(current);
        setPending(null);
        if (current.version !== pending.expectedVersion) setConflict(current);
        setError(String(operation.value.message));
        return;
      }
      const receipt = decodeValue(
        nullable(receiptSchema),
        await call("reconcile", { requestId: pending.requestId }),
      );
      if (receipt) {
        accept(await read());
      } else {
        const current = await read();
        setView(current);
        if (current.version !== pending.expectedVersion) {
          setConflict(current);
          setPending(null);
          setMessage("保存遇到版本冲突，请核对最新配置");
        } else setMessage("尚未找到原保存回执，请稍后再次核对");
      }
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setBusy(false);
    }
  }
  async function action(kind: string) {
    if (!editable) return;
    if (
      kind === "compress" &&
      !window.confirm("生成新摘要会发起模型调用。继续？")
    )
      return;
    setBusy(true);
    setError("");
    const requestId = crypto.randomUUID();
    try {
      const result = readView(await call("run", { kind }, requestId));
      setView(result);
      setMessage("操作已完成");
    } catch (reason) {
      setError(
        `${failure(reason)}；原请求 ${requestId}。刷新状态前请勿重复执行。`,
      );
    } finally {
      setBusy(false);
    }
  }
  const number = (
    name: keyof DynamiteConfig,
    title: string,
    min = 0,
    description?: string,
    max?: number,
  ) => {
    const rangeText =
      max !== undefined
        ? `有效范围：${min} 至 ${max} 的整数。`
        : `有效范围：不小于 ${min} 的整数。`;
    const fullDescription = description
      ? `${description} ${rangeText}`
      : rangeText;
    return (
      draft && (
        <Field
          id={`${formId}-${name}`}
          title={title}
          description={fullDescription}
          error={fieldErrors[name]}
        >
          {(control) => (
            <input
              {...control}
              type="number"
              min={min}
              max={max}
              step="1"
              value={String(draft[name])}
              disabled={!editable}
              onChange={(event) => {
                if (event.target.value !== "")
                  change(name, Number(event.target.value) as never);
              }}
            />
          )}
        </Field>
      )
    );
  };
  if (!view || !draft)
    return (
      <div className="dynamite-page">
        <p role={error ? "alert" : "status"}>
          {error || "正在读取 Dynamite 配置…"}
        </p>
      </div>
    );
  return (
    <div className="dynamite-page">
      <header className="dynamite-heading">
        <Gear />
        <div>
          <h1>Dynamite</h1>
          <p>
            Conversation {view.target.conversationId} · 所属 Session：
            {view.target.sessionId}
          </p>
        </div>
        <button
          onClick={() => {
            if (!ui.resource) return;
            void ui
              .navigate(ui.resource)
              .then((result) => {
                if (result.status === "ready") ui.close();
                else
                  setError(
                    result.status === "unloaded"
                      ? "原对话尚未加载"
                      : (result.message ?? "原对话当前不可用"),
                  );
              })
              .catch((reason) => {
                if (!ui.signal.aborted) setError(failure(reason));
              });
          }}
        >
          返回对话
        </button>
      </header>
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
              <Field
                id={`${formId}-forceThresholdPercentage`}
                title="Force-Compact 线"
                description="预计请求达到该比例时应用一轮就绪摘要；仍超限会暂停请求并说明原因。留空沿用宿主溢出处理。有效范围：81 至 99。"
                error={fieldErrors.forceThresholdPercentage}
              >
                {(control) => (
                  <input
                    {...control}
                    type="number"
                    min="81"
                    max="99"
                    step="1"
                    placeholder="未启用"
                    value={draft.forceThresholdPercentage ?? ""}
                    disabled={!editable}
                    onChange={(event) =>
                      change(
                        "forceThresholdPercentage",
                        event.target.value === ""
                          ? null
                          : Number(event.target.value),
                      )
                    }
                  />
                )}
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
                    id={`${formId}-threshold`}
                    aria-label="触发阈值"
                    aria-invalid={fieldErrors.threshold ? true : undefined}
                    aria-describedby={
                      fieldErrors.threshold
                        ? `${formId}-threshold-error`
                        : undefined
                    }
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
                {fieldErrors.threshold && (
                  <p
                    id={`${formId}-threshold-error`}
                    className="dynamite-error dynamite-field-error"
                  >
                    {fieldErrors.threshold}
                  </p>
                )}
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
                <p>使用最近一次实际输入用量，缺少报告时不推算触发。</p>
              </section>
              <section className="dynamite-setting">
                <h3>最近内容保护</h3>
                <div className="dynamite-inline">
                  {(["steps", "tokens"] as const).map((name) => {
                    const fieldKey = `protectedTail.${name}`;
                    const fieldError = fieldErrors[fieldKey];
                    const errId = `${formId}-${fieldKey}-error`;
                    return (
                      <label key={name}>
                        {name === "steps" ? "步骤（至少 2）" : "Token（至少 1）"}
                        <input
                          id={`${formId}-${fieldKey}`}
                          type="number"
                          min={name === "steps" ? 2 : 1}
                          aria-invalid={fieldError ? true : undefined}
                          aria-describedby={fieldError ? errId : undefined}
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
                        {fieldError && (
                          <span
                            id={errId}
                            className="dynamite-error dynamite-field-error"
                          >
                            {fieldError}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
                <p>
                  两项保护取并集。一步包含完整助手响应及其工具结果，至少保留 2
                  步。
                </p>
              </section>
              <details open={Boolean(fieldErrors.queueThresholdTokens) || undefined}>
                <summary>高级触发条件</summary>
                {number("queueThresholdTokens", "可精简队列阈值", 1)}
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
                    undefined,
                    128,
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
              <details
                open={
                  Boolean(
                    fieldErrors.compressionWindowTokens ||
                      fieldErrors.compressionMaxWindowTokens ||
                      fieldErrors.compressionContextSteps ||
                      fieldErrors.compressionMaxOutputTokens,
                  ) || undefined
                }
              >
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
                  <Field
                    id={`${formId}-history.maxCalls`}
                    title="单批调用上限"
                    description="有效范围：1 至 32 的整数。"
                    error={fieldErrors["history.maxCalls"]}
                  >
                    {(control) => (
                      <input
                        {...control}
                        type="number"
                        min="1"
                        max="32"
                        value={history.maxCalls}
                        disabled={!editable}
                        onChange={(event) => {
                          setHistory({
                            ...history,
                            maxCalls: Number(event.target.value),
                          });
                          clearFieldError("history.maxCalls");
                        }}
                      />
                    )}
                  </Field>
                  <Field
                    id={`${formId}-history.maxAttempts`}
                    title="Book 累计调用上限"
                    description="已消耗次数在重开后保留；调整上限不会清空用量。有效范围：不小于 1 的整数。"
                    error={fieldErrors["history.maxAttempts"]}
                  >
                    {(control) => (
                      <input
                        {...control}
                        type="number"
                        min={history.maxCalls}
                        value={history.maxAttempts}
                        disabled={!editable}
                        onChange={(event) => {
                          setHistory({
                            ...history,
                            maxAttempts: Number(event.target.value),
                          });
                          clearFieldError("history.maxAttempts");
                        }}
                      />
                    )}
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
                      disabled={!editable || dirty}
                      onClick={() => void action("history-enable")}
                    >
                      从后续产物启用
                    </button>
                    <button
                      disabled={!editable || view.historian.mode !== "enabled"}
                      onClick={() => void action("history-pause")}
                    >
                      暂停
                    </button>
                    <button
                      disabled={!editable || view.historian.mode === "disabled"}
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
          {tab === "status" && (
            <>
              <h2>工作状态</h2>
              {view.error && <p role="alert">{view.error}</p>}
              {view.status ? (
                <>
                  <dl className="dynamite-status">
                    <div>
                      <dt>压缩</dt>
                      <dd>
                        {view.status.compression === "in flight"
                          ? "运行中"
                          : "空闲"}
                      </dd>
                    </div>
                    <div>
                      <dt>当前输入占用</dt>
                      <dd>
                        {view.status.occupancy
                          ? `${view.status.occupancy.tokens.toLocaleString()} Token · ${view.status.occupancy.percent.toFixed(1)}%`
                          : "尚无测量"}
                      </dd>
                    </div>
                    <div>
                      <dt>已提交摘要块</dt>
                      <dd>{view.status.blocks.count}</dd>
                    </div>
                    <div>
                      <dt>待精简队列</dt>
                      <dd>
                        {view.status.queue.count} 项 ·{" "}
                        {view.status.queue.tokens} Token
                      </dd>
                    </div>
                    {view.status.lastRun && (
                      <div>
                        <dt>最近一批</dt>
                        <dd>
                          {view.status.lastRun.outcome} ·{" "}
                          {view.status.lastRun.usageStatus === "unknown"
                            ? "用量未知"
                            : `${view.status.lastRun.input} 输入 / ${view.status.lastRun.output} 输出`}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {view.status.lastFailure && (
                    <p role="alert">{view.status.lastFailure}</p>
                  )}
                  <div className="dynamite-inline">
                    <button
                      disabled={
                        !editable || view.status.compression === "in flight"
                      }
                      onClick={() => void action("compress")}
                    >
                      生成新摘要
                    </button>
                    <button
                      disabled={!editable}
                      onClick={() => void action("flush")}
                    >
                      应用就绪候选
                    </button>
                    <button
                      disabled={
                        !editable || view.status.compression !== "in flight"
                      }
                      onClick={() => void action("cancel")}
                    >
                      停止后续尝试
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void read()
                          .then(setView)
                          .catch((reason) => setError(failure(reason)))
                      }
                    >
                      刷新状态
                    </button>
                  </div>
                </>
              ) : (
                <p>工作状态暂不可用。</p>
              )}
            </>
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
              ? "保存结果待核对"
              : message || dirty
                ? message || "有未保存修改"
                : "配置未修改"}
        </p>
        <div>
          {pending ? (
            <button onClick={() => void reconcile()} disabled={busy}>
              核对原保存结果
            </button>
          ) : (
            <>
              <button
                disabled={!editable || !dirty}
                onClick={() => {
                  setDraft(view.config);
                  setHistory(view.history);
                  setFieldErrors({});
                  setError("");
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
