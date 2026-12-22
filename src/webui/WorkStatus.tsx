import type { DynamiteWorkbenchView, FlushReceipt } from "../workbench.ts";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import { PrimaryPanel } from "./PrimaryPanel.tsx";
import { supports } from "./primary.ts";
import type { ActionKind } from "./contract.ts";
import { flushSummary } from "./receipts.ts";

export const workNames: Record<ActionKind, string> = {
  flush: "应用变更",
  compress: "生成摘要",
  cancel: "停止后续尝试",
  recover: "恢复整理",
  "history-enable": "启用记史",
  "history-pause": "暂停记史",
  "history-disable": "关闭记史",
};

function candidates(c: NonNullable<FlushReceipt["remaining"]>) {
  return `主动摘要 ${c.activeCount} · 后台摘要 ${c.backgroundCount} · 工具编辑 ${c.pairCount} · 排队精简 ${c.reduceCount}`;
}

export function WorkStatus({
  view, client, unsaved, receipt, stale, busy, canRun, run, refresh,
}: {
  client: ExtensionServiceBinding;
  unsaved: boolean;
  view: DynamiteWorkbenchView;
  receipt: { requestId: string; flush: FlushReceipt } | null;
  stale: boolean;
  busy: boolean;
  canRun: (kind: ActionKind) => boolean;
  run: (kind: ActionKind) => void;
  refresh: () => void;
}) {
  const { status, interruption } = view;
  const plan = status?.application;
  const eligible = plan && plan.eligible.blockCount + plan.eligible.pairCount + plan.eligible.reduceCount;
  const applied = receipt?.flush.applied;
  const generationEnabled = view.config.enabled && view.config.autoCompress;
  const interruptionNotice = interruption && (
    <section className="dynamite-callout" role="status">
      <h3>{stale && "上次核对 · "}输入已写入（记录 {interruption.entryId}）· {interruption.status === "blocked" ? "生成受阻" : "生成失败"}</h3>
      <p>
        {interruption.reason === "capacity-exceeded" ? "容量检查未通过，请核对工作与模型设置。"
          : interruption.reason === "capacity-unknown" ? "未能确认容量，请核对工作与模型设置。"
            : "具体原因尚未确认。"}
        请返回原对话核对工具结果。能否从此处继续尚未确认，请勿重复提交原输入。
      </p>
    </section>
  );
  return (
    <>
      <div className="dynamite-status-heading">
        <h2>工作状态</h2>
        <button disabled={busy} onClick={refresh}>刷新状态</button>
      </div>
      {supports("primary-work")
        ? <PrimaryPanel client={client} view={view} busy={busy} stale={stale} unsaved={unsaved} fallback={interruptionNotice} />
        : <>
            {interruptionNotice}
            <p>当前版本未提供原工作核对与编号回读。可返回对话查阅消息。</p>
          </>}
      {receipt && (
        <section className="dynamite-callout" role="status">
          <h3>应用回执 · {flushSummary(receipt.flush)}</h3>
          {receipt.flush.artifactVersion && <p>回执对应整理版本 {receipt.flush.artifactVersion}</p>}
          {applied && <p>摘要 {applied.blockCount} · 工具编辑 {applied.pairCount} · 精简 {applied.reduceCount}</p>}
          {receipt.flush.remaining && <p>当时剩余：{candidates(receipt.flush.remaining)}</p>}
          {receipt.flush.ok && <p>此回执仅确认整理结果。请求采用与发送情况需单独核对。</p>}
          <details>
            <summary>核对应用回执</summary>
            <p>原请求 {receipt.requestId}</p>
            {!!applied?.blockCount && <p>摘要块 {applied.blockIds.join("、")}{applied.blockCount > applied.blockIds.length && "（仅列前 128 项）"}</p>}
            <p>{receipt.flush.message}</p>
          </details>
        </section>
      )}
      {stale && <p role="alert">刷新失败。下方保留上次读取的状态，请刷新后再判断可应用范围。</p>}
      {view.error && <p role="alert">{view.error}</p>}
      {status ? (
        <>
          <section className="dynamite-application">
            <h3>{plan
              ? `${stale ? "上次预览 · 当时" : "按当前策略"}可应用 ${eligible} 项`
              : stale ? "上次读取的应用范围" : "应用范围"}</h3>
            {plan ? (
              <>
                <p>整理版本 {plan.artifactVersion} · {candidates(plan.candidates)}。{plan.candidates.reduceCount > 0 && "排队数也计入受保护项。"}</p>
                <p>可应用：摘要 {plan.eligible.blockCount} · 工具编辑 {plan.eligible.pairCount} · 精简 {plan.eligible.reduceCount}。
                  {plan.estimatedNetTokens === 0 ? "预计材料用量不变" :
                    `预计材料${plan.estimatedNetTokens > 0 ? "减少" : "增加"} ${Math.abs(plan.estimatedNetTokens).toLocaleString()} Token`}。
                </p>
              </>
            ) : <p>可应用数量与预计材料变化尚未报告，以本次回执为准。</p>}
            <p>{view.config.applicationMode === "only-force-push" ? "主动管理模式下，手动应用会保留后台摘要。" : "手动应用会检查主动变更与后台摘要。"}此操作不会触发 Force。</p>
            <div className="dynamite-inline">
              <button className="dynamite-primary" disabled={!canRun("flush") || eligible === 0 || stale} onClick={() => run("flush")}>按当前策略应用</button>
              <button disabled={!generationEnabled || !canRun("compress") || status.compression === "in flight"} onClick={() => run("compress")}>生成新摘要</button>
              <button disabled={!canRun("cancel") || status.compression !== "in flight"} onClick={() => run("cancel")}>停止后续尝试</button>
            </div>
            {!generationEnabled && <p>生成新摘要需要在「上下文策略」中启用策略和自动生成摘要。开启后，达到阈值也会调用模型。</p>}
          </section>
          <dl className="dynamite-status">
            <div><dt>压缩</dt><dd>{status.compression === "in flight" ? "运行中" : "空闲"}</dd></div>
            <div><dt>最近报告的输入占用</dt><dd>{status.occupancy
              ? `${status.occupancy.tokens.toLocaleString()} Token · ${status.occupancy.percent.toFixed(1)}%`
              : "尚无测量"}</dd></div>
            <div><dt>已提交摘要块</dt><dd>{status.blocks.count}</dd></div>
            <div><dt>待精简队列</dt><dd>{status.queue.count} 项 · {status.queue.tokens} Token</dd></div>
            {status.lastRun && (
              <div>
                <dt>最近一批</dt>
                <dd>{status.lastRun.outcome} · {status.lastRun.usageStatus === "unknown" ? "用量未知" :
                  `${status.lastRun.input} 输入 / ${status.lastRun.output} 输出`}</dd>
              </div>
            )}
          </dl>
          {status.lastFailure && <p role="alert">{status.lastFailure}</p>}
        </>
      ) : !view.error && <p>工作状态暂不可用。</p>}
    </>
  );
}
