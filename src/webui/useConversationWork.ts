import { useEffect, useMemo, useRef, useState } from "react";
import { inspectPolicy, readPolicyInputs, type PolicyInputs, type PolicyKey } from "./policyFields.ts";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import {
  decodeValue,
  isRecord,
  type ExtensionJson,
} from "@pakka/protocol/extensions";
import type { DynamiteWorkbenchView, FlushReceipt } from "../workbench.ts";
import type { DynamiteConfig } from "../config.ts";
import { workNames } from "./WorkStatus.tsx";
import { draftStorageKey } from "./client.ts";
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
  if (isRecord(raw) && raw.applicationMode === "agent") raw = { ...raw, applicationMode: "only-force-push" };
  return decodeValue(configSchema, raw) as unknown as DynamiteConfig;
}
export function useConversationWork({ ui, bindings }: Props, onChange: () => void) {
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
    [base, setDraft] = useState<DynamiteConfig | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [conflict, setConflict] = useState<DynamiteWorkbenchView | null>(null),
    [query, setQuery] = useState("");
  const [book, setBook] = useState<HistorianConfiguration | null>(null);
  const [inputs, setInputs] = useState<PolicyInputs>({});
  const policy = useMemo(() => base && inspectPolicy(base, book, inputs), [base, book, inputs]);
  const draft = policy?.config ?? null;
  const history = policy?.history ?? null;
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
        setBook(current.history);
        setInputs({});
        version.current = current.version;
        let restored: DynamiteConfig | null = null;
        try {
          const raw = JSON.parse(sessionStorage.getItem(key) ??
            (target ? sessionStorage.getItem(draftStorageKey(bindings.personId, target)) : null) ?? "null");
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
              setBook(readHistory(raw.history));
            if (!raw.pending) setInputs(readPolicyInputs(raw.inputs));
            if (Number.isSafeInteger(raw.version)) version.current = raw.version;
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
                target: readTarget(p.target ?? target), config: readConfig(p.config), history: readHistory(p.history),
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
    if (!draft || !key || !target) return;
    try {
      if (!request && !conflict && !dirty) sessionStorage.removeItem(key);
      else {
        // An in-progress edit may be blank or malformed. Keep its text outside
        // the decoded snapshot. A sent request always owns the exact typed values.
        const local = request
          ? { config: request.config, history: request.history }
          : { config: base, history: book, inputs };
        sessionStorage.setItem(key, JSON.stringify({ ...local, version: version.current, pending: request }));
      }
      sessionStorage.removeItem(draftStorageKey(bindings.personId, target));
    } catch {
      setMessage("本机编辑副本未能保存；离开页面前请核对结果");
    }
  }
  useEffect(() => cacheDraft(pending), [base, book, inputs, pending, key, conflict]);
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
      (!!policy?.invalid.length ||
        JSON.stringify(draft) !== JSON.stringify(view.config) ||
        JSON.stringify(history) !== JSON.stringify(view.history)),
    editable = !!view?.available && !!view?.canConfigure && !busy && !pending && !stale;
  function editInput(key: PolicyKey, value: string) {
    if (!editable || !base) return;
    setInputs(previous => ({ ...previous, [key]: value }));
    setMessage("");
  }
  function setHistory(value: HistorianConfiguration | null) {
    if (!editable) return;
    if (!value) setInputs(({ "history.maxCalls": _calls, "history.maxAttempts": _attempts, ...rest }) => rest);
    setBook(value);
    setMessage("");
  }
  function change<K extends keyof DynamiteConfig>(
    key: K,
    value: DynamiteConfig[K],
  ) {
    if (!editable || !base) return;
    if (key === "threshold" || key === "forceThresholdPercentage") {
      setInputs(({ [key]: _previous, ...rest }) => rest);
    }
    setDraft({ ...base, [key]: value });
    setMessage("");
  }
  function accept(current: DynamiteWorkbenchView) {
    setView(current);
    version.current = current.version;
    setDraft(current.config);
    setBook(current.history);
    setInputs({});
    setPending(null);
    setStored(null);
    setConflict(null);
    setMessage("已保存配置");
  }
  async function finishSave(receipt: DynamiteSettingsReceipt) {
    if (!view) return;
    onChange();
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
    if (!editable || conflict || !policy || policy.invalid.length) return;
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
        throw new SaveRefused("配置与当前保存格式不匹配，未发送。请核对版本与本地草稿。");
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
      if (result.kind === "stored") setStored(result.receipt);
      else await finishSave(result.receipt);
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
    return editable && !conflict && !unconfirmed.some(item => item.kind === kind);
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
      if (!signal().aborted) { await refresh(); onChange(); }
    } catch (reason) {
      if (!signal().aborted) {
        if (!original && denied(reason)) remember(others);
        setError(failure(reason));
      }
    } finally {
      setBusy(false);
    }
  }
  // Poll only the original request. A stored-only receipt still needs explicit reconciliation.
  useEffect(() => {
    if (!pending || busy || stored) return;
    let closed = false, timer: ReturnType<typeof setTimeout>;
    const start = performance.now();
    async function poll(delay: number) {
      if (closed || performance.now() - start > 30_000) return;
      if (document.visibilityState !== "hidden") {
        const result = await checkSave(bindings, pending!, signal()).catch(() => null);
        if (closed) return;
        if (result) {
          if (result.kind === "saved") await finishSave(result.receipt);
          else if (result.kind === "stored") setStored(result.receipt);
          else { setPending(null); setError(result.message); await refresh(); }
          return;
        }
      }
      timer = setTimeout(() => void poll(Math.min(delay * 2, 6400)), delay);
    }
    timer = setTimeout(() => void poll(1600), 800);
    return () => { closed = true; clearTimeout(timer); };
  }, [pending, busy, stored, bindings]);

  return {
    view, draft, history, policy, editInput, pending, conflict, stored, dirty, busy, error, message, stale,
    editable, query, setQuery, change, setHistory, setMessage, save, reconcile, refresh,
    canRun, action, unconfirmed, lastFlush, version: version.current,
    undo() {
      if (view && !busy && !pending) {
        accept(view); setError(""); setMessage("已载入服务端版本");
      }
    },
    rebase() {
      if (!conflict || pending || busy) return;
      version.current = conflict.version;
      setConflict(null);
      setError("");
      setMessage(`已将草稿基线更新为 v${version.current}，核对后可重新保存。`);
    },
  };
}
export type ConversationWork = ReturnType<typeof useConversationWork>;
