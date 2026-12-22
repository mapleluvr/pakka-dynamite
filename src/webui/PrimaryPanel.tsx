import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import type { DynamiteWorkbenchView } from "../workbench.ts";
import { HistoryReader } from "./HistoryReader.tsx";
import {
  adoptedCut, continueWork, describe, inspectWork, matches, nextStep, pendingFor, retrySummary, supports,
  ticketQuery, unsettledTickets, workCounts,
  type HistoryView, type Inspection, type Lookup, type Ticket, type Work,
} from "./primary.ts";

const continuationStatus = {
  placed: "已登记，等待结果", done: "已完成", unanswered: "未取得回答", unknown: "结果待核对",
};

function Evidence({ work, history, counts }: {
  work: Work;
  history?: HistoryView | null;
  counts: ReturnType<typeof workCounts>;
}) {
  return (
    <details className="dynamite-evidence">
      <summary>核对输入、工具与 {counts.attempts} 次模型尝试{counts.excerpt && "（节选）"}</summary>
      <p>工作 {work.workId} · 版本 {work.revision}</p>
      <p>{work.omitted?.inputs ? "部分输入记录" : "已纳入输入"}：{work.inputs.map(i => i.entryId).join("、") || "未报告"}</p>
      {work.toolGroups.map(group => (
        <p key={group.entryId}>工具调用 {group.entryId} → 结果 {group.resultEntryIds.join("、") || "未报告"}
          {group.complete ? " · 记录完整" : " · 记录不完整"}</p>
      ))}
      {work.toolGroups.length > 0 && <p>记录只说明工具回执情况。外部操作是否生效，请以对应服务为准。</p>}
      {work.continuations.map(item => (
        <p key={item.continuationId}>继续请求 {item.continuationId} · {continuationStatus[item.status]}
          {item.cut && " · 曾授权本次裁切"}</p>
      ))}
      <ol role="list" className={work.omitted?.attempts ? "dynamite-excerpt" : undefined}>
        {work.attempts.map(a => (
          <li key={a.attemptId}>
            <strong>{describe(a)}</strong>
            <p>{[a.provider, a.model, a.api].filter(Boolean).join(" / ") || "未报告模型连接"}
              {a.reserved ? " · 已预留预算" : " · 未记录预留"}
              {a.artifactVersion !== null && " · 投影版本 " + a.artifactVersion}
              {adoptedCut(a, history) ? " · 已采纳本分支最近一次裁切" : a.adoptionId && " · 已采纳投影变更"}</p>
            <p>本地输入 {a.inputTokens ?? "未知"}{a.lowerBound !== null && "（下界 " + a.lowerBound + "）"}
              {" · "}输入硬上限 {a.hardInputTokens ?? "未报告"} · 输出参数 {a.outputTokens ?? "未知"}</p>
            {a.providerInputTokens !== null && <p>服务商报告输入 {a.providerInputTokens} · 上限 {a.providerLimit ?? "未报告"}</p>}
            <p>主请求 {a.requestId} · 尝试 {a.attemptId}
              {a.retryOf && " · 重试自 " + a.retryOf}{a.continuationId && " · 继续请求 " + a.continuationId}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

function excerptNote(work: Work, counts: ReturnType<typeof workCounts>) {
  const m = work.omitted;
  if (!m || !counts.excerpt) return null;
  const skipped = [
    m.inputs && `${counts.inputs} 条输入中有 ${m.inputs} 条`,
    m.toolGroups && `${counts.toolGroups} 组工具中有 ${m.toolGroups} 组`,
    m.attempts && `${counts.attempts} 次模型尝试中有 ${m.attempts} 次`,
    m.continuations && `${counts.continuations} 条继续请求中有 ${m.continuations} 条`,
  ].filter(Boolean);
  return <p>记录为节选：{skipped.join("、")}未列出。工作状态和继续条件按全部记录核对。</p>;
}

function pendingTickets(key: string): Ticket[] {
  try {
    const rows = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(rows)) return rows.flatMap(row =>
      typeof row?.workId === "string" && row.workId && row.workId.length <= 512 &&
      typeof row.continuationId === "string" && row.continuationId && row.continuationId.length <= 512
        ? [{ workId: row.workId, continuationId: row.continuationId,
          revision: typeof row.revision === "string" && row.revision.length <= 512 ? row.revision : undefined,
        }] : []);
  } catch { /* Authorized server lookup remains available. */ }
  return [];
}

export function PrimaryPanel({
  client, view, busy, stale, unsaved, fallback,
}: {
  client: ExtensionServiceBinding;
  view?: DynamiteWorkbenchView;
  busy: boolean;
  stale: boolean;
  unsaved: boolean;
  fallback: ReactNode;
}) {
  const t = client.target!;
  const key = "pakka.dynamite.continue." + JSON.stringify([client.personId, t.sessionId, t.conversationId, t.profile, t.key, t.incarnation]);
  const [tickets, setTickets] = useState(() => pendingTickets(key));
  const [selection, setSelection] = useState<{ query: Lookup; latest?: boolean }>(() => ({
    query: tickets[0] ? ticketQuery(tickets[0]) : {},
  }));
  const { query: lookup, latest: viewingLatest } = selection;
  const [data, setData] = useState<Inspection | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  const dispatched = useRef(false);

  function select(query: Lookup, mode: "latest" | "refresh" | "lookup" = "lookup") {
    setChecking(true);
    setConfirm(false);
    if (mode !== "refresh") setData(null);
    setSelection({ query, latest: mode === "latest" });
  }

  function remember(rows: Ticket[]) {
    setTickets(rows);
    try {
      if (rows.length) sessionStorage.setItem(key, JSON.stringify(rows));
      else sessionStorage.removeItem(key);
    } catch {
      setNotice("本页无法保存查询编号，请在离开前核对本次结果。");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([client.signal, controller.signal]);
    setChecking(true);
    dispatched.current = false;
    setSending(false);
    setConfirm(false);
    setFailed(false);
    void inspectWork(client, lookup, signal).then(result => {
      if (signal.aborted) return;
      setData(result);
      const work = result.work;
      if (work) {
        const remaining = unsettledTickets(tickets, work);
        if (remaining.length !== tickets.length) remember(remaining);
      }
    }).catch(reason => {
      if (signal.aborted) return;
      if (reason?.outcome === "denied") setData(null);
      setFailed(true);
    }).finally(() => {
      if (!signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [client, lookup, view]);

  const work = data?.work;
  const counts = work && workCounts(work);
  const interrupted = view?.interruption;
  const pending = lookup.continuationId ? tickets.find(t => t.continuationId === lookup.continuationId)
    : work ? pendingFor(tickets, work) : undefined;
  const related = !interrupted || work?.inputs.some(row => row.entryId === interrupted.entryId &&
    (!row.receiptId || row.receiptId === interrupted.inputId));
  const step = work && nextStep(work, !!view && data?.canContinue === true && supports("continue-primary"),
    tickets, viewingLatest);
  const retry = work && retrySummary(work.attempts);
  const locked = busy || checking || sending;
  const cut = step?.action === "cut";
  const offer = step?.action && !failed && !stale && (related || !!lookup.workId)
    && data?.availability === "available";

  async function checkBeforeConfirm() {
    const controller = request.current;
    if (!work || !offer || locked || !controller || controller.signal.aborted) return;
    const signal = AbortSignal.any([client.signal, controller.signal]);
    setChecking(true);
    try {
      const latest = await inspectWork(client, { workId: work.workId }, signal);
      if (signal.aborted) return;
      setData(latest);
      // A changed route may turn an ordinary continuation into a one-time Cut or vice versa.
      setConfirm(!!latest.work && latest.availability === "available" &&
        nextStep(latest.work, latest.canContinue, tickets, viewingLatest).action === step?.action);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason && typeof reason === "object" && "outcome" in reason && reason.outcome === "denied") setData(null);
      setFailed(true);
    } finally {
      if (!signal.aborted) setChecking(false);
    }
  }

  async function proceed() {
    const controller = request.current;
    if (!work || !offer || !confirm || locked || unsaved || dispatched.current || !controller || controller.signal.aborted) return;
    const ticket = { workId: work.workId, continuationId: crypto.randomUUID(), revision: work.revision };
    const signal = AbortSignal.any([client.signal, controller.signal]);
    dispatched.current = true;
    setSending(true);
    setConfirm(false);
    setNotice("");
    remember([ticket, ...tickets]);
    try {
      const result = await continueWork(client, ticket, cut, signal);
      if (!signal.aborted) setData(result);
    } catch {
      // An unobserved reply may already have started work. Only read its durable identity below.
    } finally {
      if (!signal.aborted) {
        setSending(false);
        select(ticketQuery(ticket), "refresh");
      }
    }
  }

  return (
    <>
      {!related && fallback}
      <section className="dynamite-review" aria-label="原工作">
        <div className="dynamite-status-heading">
          <h3>{failed && "上次核对 · "}{work && counts
            ? counts.inputs > 3 || work.omitted?.inputs ? "原工作 · " + counts.inputs + " 条输入"
              : "输入记录 " + work.inputs.map(row => row.entryId).join("、")
            : "原工作"}</h3>
          <button disabled={locked} onClick={() => select(
            pending ? ticketQuery(pending) : work ? { workId: work.workId } : { ...lookup }, "refresh",
          )}>
            核对原工作
          </button>
        </div>
        <div role="status">
          {sending ? <p>正在提交继续请求…</p> : checking ? <p>正在核对原工作…</p>
            : failed ? <p>未能重新核实原工作。可稍后再查，或返回原对话核对结果。</p>
              : !work && <p>{data?.availability === "unavailable" ? "当前宿主未能提供尝试记录。"
                : lookup.continuationId ? "未查到这次继续的记录。可查看最新工作，核对进度和当前版本能否继续。"
                : lookup.workId || lookup.receiptId ? "未查到匹配的原工作，无法确认操作结果。" : "此对话尚未查到工作记录。"}</p>}
          {notice && <p>{notice}</p>}
          {pending && <p>你的继续请求 {pending.continuationId} 待核对。查询不会重新发送。
            {work && !matches(work, pending) && "以下为原工作记录，尚未关联到你的继续请求。"}</p>}
          {work && step && <>
            <strong>{counts && counts.attempts > 1 && !work.unresolved && "最后一次 · "}{step.label}</strong>
            {retry && <p>{retry}</p>}
            {step.hint && !failed && <p>{step.hint}</p>}
          </>}
        </div>
        {work && counts && excerptNote(work, counts)}
        {work && counts && <Evidence work={work} history={data?.history} counts={counts} />}
        {offer && (unsaved ? <p>请先核对并保存配置，或撤销本机编辑，再继续原工作。</p>
          : confirm ? (
            <section className="dynamite-callout">
              <h3>{cut ? "授权本次裁切并继续？" : "继续这项工作？"}</h3>
              {pending && <p>旧请求仍待核对。本次将按新版本单独发起一次继续，保留原编号供查回。</p>}
              <p>使用已保存的设置从原停点继续，可能调用模型并产生费用。沿用原输入和已完成的工具结果，避免重复执行。</p>
              {cut && <p>仅本次允许裁切发给模型的早期历史。当前任务、纠偏、必要工具结果和原文会保留。继续后可核对实际裁切范围。</p>}
              <div className="dynamite-inline">
                <button className="dynamite-primary" disabled={locked} onClick={() => void proceed()}>
                  {cut ? "授权一次裁切并继续" : "确认继续原工作"}
                </button>
                <button disabled={locked} onClick={() => setConfirm(false)}>取消</button>
              </div>
            </section>
          ) : <button className="dynamite-primary" disabled={locked} onClick={() => void checkBeforeConfirm()}>
            {cut ? "查看裁切授权" : "继续原工作"}
          </button>)}
        <div className="dynamite-inline">
          {interrupted && !related && !lookup.receiptId && (
            <button disabled={locked} onClick={() => select({ receiptId: interrupted.inputId })}>核对受阻输入</button>
          )}
          {(lookup.workId || lookup.receiptId || pending || failed) && (
            <button disabled={locked} onClick={() => select({}, "latest")}>查看最新工作</button>
          )}
        </div>
        {tickets.some(ticket => ticket !== pending) && <details>
          <summary>其他待核对的继续请求</summary>
          {tickets.filter(ticket => ticket !== pending).map(ticket =>
            <button key={ticket.continuationId} disabled={locked} onClick={() => select(ticketQuery(ticket))}>
              核对 {ticket.continuationId}
            </button>)}
        </details>}
        {!checking && !failed && (data?.history
          ? <HistoryReader key={data.history.version} history={data.history} client={client} />
          : <p>未取得历史版本。可返回原对话查阅已保留的消息。</p>)}
      </section>
    </>
  );
}
