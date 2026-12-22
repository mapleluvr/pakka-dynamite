import { useMemo, useState } from "react";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch } from "@astryxdesign/core/Switch";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  COMPRESSION_THINKING_LEVELS,
  type CompressionThinkingLevel,
} from "../config.ts";
import { diffSettings } from "./client.ts";
import type { ConversationWork } from "./useConversationWork.ts";

function selectorString(next: unknown): string {
  if (typeof next === "string") return next;
  if (next && typeof next === "object" && "value" in next) {
    const val = (next as { value: unknown }).value;
    return typeof val === "string" ? val : "";
  }
  return "";
}

export function DynamitePolicyEditor({ work }: { work: ConversationWork }) {
  const { pending, conflict, busy: saving, busy: checking, busy: busyAction,
    change: updateField, setHistory: setHistoryDraft, history: historyDraft, editable, dirty,
    query: modelQuery, setQuery: setModelQuery, save: commitSave, undo: undoDraft, version: baseVersion,
    error: err, message: statusMsg, setMessage: setStatusMsg, reconcile: manualReconcile,
    action: onRunAction } = work;
  const draft = work.draft!, view = work.view!;
  const { models, modelsTruncated } = view;
  const [confirmAutoCompress, setConfirmAutoCompress] = useState(false);
  const draftDiffs = diffSettings(view.config, view.history, draft, historyDraft);
  function requestSave() {
    if (!editable || !dirty) return;
    if (draft.autoCompress && !view.config.autoCompress) {
      setConfirmAutoCompress(true);
      return;
    }
    void commitSave();
  }

  const availableModelOptions = useMemo(() => {
    const base = [{ value: "", label: "未指定（跟随宿主 / 不指定）" }];
    for (const model of models) {
      base.push({
        value: model.key,
        label: `${model.name || model.key} (${model.key})${model.available ? "" : " · 不可用"}`,
      });
    }
    if (
      draft.compressionModel &&
      !base.some((o) => o.value === draft.compressionModel)
    ) {
      base.push({
        value: draft.compressionModel,
        label: `${draft.compressionModel}（当前已保存）`,
      });
    }
    return base;
  }, [models, draft.compressionModel]);

  const historyModelOptions = useMemo(() => {
    const base = [{ value: "", label: "不配置 Historian 自动记史" }];
    for (const model of models) {
      base.push({
        value: model.key,
        label: `${model.name || model.key} (${model.key})${model.available ? "" : " · 不可用"}`,
      });
    }
    if (
      historyDraft?.modelKey &&
      !base.some((o) => o.value === historyDraft.modelKey)
    ) {
      base.push({
        value: historyDraft.modelKey,
        label: `${historyDraft.modelKey}（当前已保存）`,
      });
    }
    return base;
  }, [models, historyDraft?.modelKey]);

  const selectedModel = models.find((m) => m.key === draft.compressionModel);
  const thinkingOptions = useMemo(() => {
    const allowed = selectedModel?.thinkingLevels?.length
      ? selectedModel.thinkingLevels
      : [...COMPRESSION_THINKING_LEVELS];
    return [
      { value: "", label: "默认（未指定）" },
      ...allowed.map((level) => ({ value: level, label: level })),
    ];
  }, [selectedModel]);

  const conflictDiffs = useMemo(() => {
    if (!conflict) return [];
    return diffSettings(conflict.config, conflict.history, draft, historyDraft);
  }, [conflict, draft, historyDraft]);

  const showDock = dirty || !!pending || !!conflict || !!statusMsg;
  const forceEnabled = draft.forceThresholdPercentage !== null;

  return (
    <div className="dyn-policy-wrap">
      {!view.canConfigure && (
        <div className="dyn-verdict" data-tone="info">
          <div className="dyn-verdict-copy">
            <h2>只读权限</h2>
            <p>当前身份仅可查看此 Conversation 的 Dynamite 配置与运行状态，不能保存修改或触发执行。</p>
          </div>
        </div>
      )}

      {pending && (
        <div className="dyn-verdict" data-tone="warn" role="status">
          <div className="dyn-verdict-copy">
            <h2>保存结果待核对（写入已锁定）</h2>
            <p>
              {work.stored ? "配置已经写入。确认后将应用当前版本。" : "保留原请求，最多自动核对 30 秒。可随时按原编号查询。"}
            </p>
            <div className="dyn-mono dyn-meta-line">
              requestId={pending.requestId} · expectedVersion=v{pending.expectedVersion}
            </div>
          </div>
          <div className="dyn-verdict-actions">
            <button
              type="button"
              className="dyn-btn"
              data-kind="primary"
              disabled={checking}
              onClick={() => void manualReconcile()}
            >
              {checking ? "核对中…" : work.stored ? "应用当前配置" : "核对原保存结果"}
            </button>
          </div>
        </div>
      )}

      {conflict && !pending && (
        <div className="dyn-verdict" data-tone="err" role="alert">
          <div className="dyn-verdict-copy">
            <h2>配置版本冲突（本地基于 v{baseVersion}，服务端已更新至 v{conflict.version}）</h2>
            <p>请先查看下方字段差异，再选择保留本地草稿并基于 v{conflict.version} 继续编辑，或直接采用服务端配置。</p>
            {conflictDiffs.length > 0 && (
              <div className="dyn-table-scroll">
                <table className="dyn-diff-table" aria-label="配置冲突差异表">
                  <thead>
                    <tr>
                      <th>字段</th>
                      <th>服务端当前 (v{conflict.version})</th>
                      <th>本地草稿</th>
                    </tr>
                  </thead>
                  <tbody>
                    {conflictDiffs.map((row) => (
                      <tr key={row.key}>
                        <td>{row.label}</td>
                        <td className="dyn-diff-old">{row.before}</td>
                        <td className="dyn-diff-new">{row.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="dyn-verdict-actions">
            <button
              type="button"
              className="dyn-btn"
              data-kind="primary"
              onClick={work.rebase}
            >
              保留草稿并改基线
            </button>
            <button type="button" className="dyn-btn" onClick={undoDraft}>
              采用服务端版本
            </button>
          </div>
        </div>
      )}

      {err && !pending && !conflict && (
        <div className="dyn-verdict" data-tone="err" role="alert">
          <div className="dyn-verdict-copy">
            <h2>操作未完成</h2>
            <p>{err}</p>
          </div>
        </div>
      )}

      <section className="dyn-section">
        <div className="dyn-sec-head">
          <h3>核心策略（按当前 Conversation 独立保存 · v{view.version}）</h3>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">启用 Dynamite</div>
            <p className="dyn-field-desc">
              关闭后保留全部历史记录与 sidecar 产物，后续请求投影透传原文。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Switch
              label="启用 Dynamite"
              isLabelHidden
              value={draft.enabled}
              isDisabled={!editable}
              onChange={(checked) => updateField("enabled", checked)}
            />
          </div>
        </div>

        <div className="dyn-field-row dyn-field-col">
          <div className="dyn-field-info">
            <div className="dyn-field-label">
              普通应用模式
              <span
                className="dyn-badge"
                data-tone={draft.applicationMode === "only-force-push" ? "info" : "warn"}
              >
                {draft.applicationMode === "only-force-push"
                  ? "ctx_compress 已启用"
                  : "ctx_compress 已关闭"}
              </span>
            </div>
            <p className="dyn-field-desc">
              默认采用 <code>only-force-push</code>：后台摘要仅在触及 Force-Compact 整理线时推入，普通水位线仅应用 Agent 主动提交的变更。
            </p>
          </div>
          <div className="dyn-mode-cards" role="group" aria-label="普通应用模式">
            <button
              type="button"
              className="dyn-mode-card"
              aria-pressed={draft.applicationMode === "only-force-push"}
              disabled={!editable}
              onClick={() => updateField("applicationMode", "only-force-push")}
            >
              <strong>only-force-push（默认）</strong>
              <span>
                普通触发与 flush 仅应用 Agent 主动提交的 <code>ctx_compress</code> /{" "}
                <code>ctx_reduce</code>；后台 P1 摘要留在候选区，仅在 Force-Compact 线强制推入。
              </span>
            </button>
            <button
              type="button"
              className="dyn-mode-card"
              aria-pressed={draft.applicationMode === "automatic"}
              disabled={!editable}
              onClick={() => updateField("applicationMode", "automatic")}
            >
              <strong>automatic（自动应用）</strong>
              <span>
                普通水位线与 flush 自动应用就绪的后台 P1 摘要，并<strong>关闭新的 ctx_compress 提交</strong>（保留按 id 查询历史回执）。
              </span>
            </button>
          </div>
          {draft.applicationMode === "automatic" && (
            <div className="dyn-residual-note">
              注意：切换为 <code>automatic</code> 后，Agent 与 API 都不能提交新的{" "}
              <code>ctx_compress</code>（<code>ctx_search</code>、<code>ctx_expand</code>、
              <code>ctx_reduce</code> 与已有 <code>ctx_compress(id)</code> 回执查询保持可用）。
            </div>
          )}
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">Force-Compact 整理线（81%–99%）</div>
            <p className="dyn-field-desc">
              估算达到此比例时尝试应用就绪摘要，默认 90%。能否发送取决于模型输入限制与受保护内容。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Switch
              label="启用 Force-Compact"
              isLabelHidden
              value={forceEnabled}
              isDisabled={!editable}
              onChange={(checked) =>
                updateField("forceThresholdPercentage", checked ? 90 : null)
              }
            />
            {forceEnabled && (
              <div className="dyn-input-sm">
                <TextInput
                  label="Force-Compact 百分比"
                  isLabelHidden
                  value={String(draft.forceThresholdPercentage ?? 90)}
                  isDisabled={!editable}
                  placeholder="90"
                  onChange={(raw) => {
                    const n = Number(raw);
                    if (Number.isFinite(n) && n > 80 && n < 100) {
                      updateField("forceThresholdPercentage", n);
                    }
                  }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">后台自动生成摘要（autoCompress）</div>
            <p className="dyn-field-desc">
              开启后会按窗口阈值发起后台压缩模型调用（产生模型用量，首次开启需二次确认）。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Switch
              label="后台自动生成摘要"
              isLabelHidden
              value={draft.autoCompress}
              isDisabled={!editable}
              onChange={(checked) => updateField("autoCompress", checked)}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">整理提示（Sidekick）</div>
            <p className="dyn-field-desc">
              在接近水位线或任务停稳时生成被动建议提示；自动跟进执行需宿主显式装配投递通道。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Switch
              label="整理提示 (Sidekick)"
              isLabelHidden
              value={draft.sidekick}
              isDisabled={!editable}
              onChange={(checked) => updateField("sidekick", checked)}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">普通触发水位线</div>
            <p className="dyn-field-desc">
              百分比模式上限 80%；也可切换为固定 token 数触发。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Selector
              label="水位线单位"
              isLabelHidden
              isDisabled={!editable}
              value={draft.threshold.mode}
              options={[
                { value: "percentage", label: "百分比 (%)" },
                { value: "tokens", label: "固定 tokens" },
              ]}
              onChange={(next) => {
                const mode = selectorString(next);
                if (mode === "percentage") {
                  updateField("threshold", { mode: "percentage", percentage: 65 });
                } else if (mode === "tokens") {
                  updateField("threshold", { mode: "tokens", tokens: 60000 });
                }
              }}
            />
            <div className="dyn-input-sm">
              <TextInput
                label="水位线数值"
                isLabelHidden
                isDisabled={!editable}
                value={String(
                  draft.threshold.mode === "percentage"
                    ? draft.threshold.percentage
                    : draft.threshold.tokens,
                )}
                onChange={(raw) => {
                  const n = Number(raw);
                  if (!Number.isFinite(n) || n <= 0) return;
                  if (draft.threshold.mode === "percentage") {
                    if (n <= 80) updateField("threshold", { mode: "percentage", percentage: n });
                  } else if (Number.isSafeInteger(n)) {
                    updateField("threshold", { mode: "tokens", tokens: n });
                  }
                }}
              />
            </div>
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">尾部保护区（steps / tokens）</div>
            <p className="dyn-field-desc">
              最近步数（至少 2 步）或最近 tokens 始终保留原文，不被压缩或移出。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <div className="dyn-input-xs">
              <TextInput
                label="保护步数"
                value={String(draft.protectedTail.steps)}
                isDisabled={!editable}
                onChange={(raw) => {
                  const n = Math.trunc(Number(raw));
                  if (Number.isSafeInteger(n) && n >= 2) {
                    updateField("protectedTail", { ...draft.protectedTail, steps: n });
                  }
                }}
              />
            </div>
            <div className="dyn-input-sm">
              <TextInput
                label="保护 tokens"
                value={String(draft.protectedTail.tokens)}
                isDisabled={!editable}
                onChange={(raw) => {
                  const n = Math.trunc(Number(raw));
                  if (Number.isSafeInteger(n) && n >= 1) {
                    updateField("protectedTail", { ...draft.protectedTail, tokens: n });
                  }
                }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="dyn-section">
        <div className="dyn-sec-head">
          <h3>压缩模型与产物格式</h3>
          {view.execution && (
            <span className="dyn-badge" data-tone="outline">
              {view.execution.mode === "conversation"
                ? `连续纠错会话（maxCalls=${view.execution.maxCalls ?? "∞"}）`
                : "独立单窗执行"}
            </span>
          )}
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">筛选可用模型</div>
            <p className="dyn-field-desc">
              按名称或 provider/id 过滤宿主已授权模型。
              {modelsTruncated ? "（列表已截断，请输入关键词缩小范围）" : ""}
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <TextInput
              type="search"
              label="筛选可用模型"
              isLabelHidden
              placeholder="输入关键词…"
              value={modelQuery}
              onChange={(val) => setModelQuery(val)}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">主压缩模型</div>
            <p className="dyn-field-desc">用于后台摘要生成与委托式压缩。</p>
          </div>
          <div className="dyn-field-ctrl">
            <Selector
              label="主压缩模型"
              isLabelHidden
              isDisabled={!editable}
              value={draft.compressionModel ?? ""}
              options={availableModelOptions}
              onChange={(next) => {
                const chosen = selectorString(next);
                updateField("compressionModel", chosen || undefined);
              }}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">思考档位（Thinking）</div>
            <p className="dyn-field-desc">仅向支持该档位的宿主模型透传。</p>
          </div>
          <div className="dyn-field-ctrl">
            <Selector
              label="思考档位"
              isLabelHidden
              isDisabled={!editable}
              value={draft.compressionThinkingLevel ?? ""}
              options={thinkingOptions}
              onChange={(next) => {
                const chosen = selectorString(next) as CompressionThinkingLevel | "";
                updateField("compressionThinkingLevel", chosen || undefined);
              }}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">产物格式</div>
            <p className="dyn-field-desc">
              <code>tool</code> 通过一次调用同时产出 P1 摘要与带来源引用的 P2/P3/P4；连续纠错会话强制要求{" "}
              <code>tool</code>。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Selector
              label="产物格式"
              isLabelHidden
              isDisabled={!editable || view.execution?.mode === "conversation"}
              value={draft.compressionFormat}
              options={[
                { value: "tool", label: "tool（结构化 P1–P4）" },
                { value: "text", label: "text（纯 P1 文本）" },
              ]}
              onChange={(next) => {
                const chosen = selectorString(next);
                if (chosen === "tool" || chosen === "text") {
                  updateField("compressionFormat", chosen);
                }
              }}
            />
          </div>
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">允许回退到对话主模型</div>
            <p className="dyn-field-desc">主压缩模型与备选链全部失败后，是否回退至当前对话主模型。</p>
          </div>
          <div className="dyn-field-ctrl">
            <Switch
              label="允许回退到对话主模型"
              isLabelHidden
              value={draft.compressionFallbackToSessionModel}
              isDisabled={!editable}
              onChange={(checked) => updateField("compressionFallbackToSessionModel", checked)}
            />
          </div>
        </div>

        <details className="dyn-details">
          <summary>
            <span>高级窗口与指令参数</span>
            <span className="dyn-badge" data-tone="outline">
              {draft.compressionWindowTokens}–{draft.compressionMaxWindowTokens} tok
            </span>
          </summary>
          <div className="dyn-details-body">
            <div className="dyn-field-row">
              <div className="dyn-field-info">
                <div className="dyn-field-label">目标窗口 / 单窗上限 / 输出上限</div>
                <p className="dyn-field-desc">输出上限为 0 表示交由宿主模型决定。</p>
              </div>
              <div className="dyn-field-ctrl">
                <div className="dyn-input-sm">
                  <TextInput
                    label="目标窗口"
                    value={String(draft.compressionWindowTokens)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= 1) {
                        updateField("compressionWindowTokens", n);
                      }
                    }}
                  />
                </div>
                <div className="dyn-input-sm">
                  <TextInput
                    label="单窗上限"
                    value={String(draft.compressionMaxWindowTokens)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= draft.compressionWindowTokens) {
                        updateField("compressionMaxWindowTokens", n);
                      }
                    }}
                  />
                </div>
                <div className="dyn-input-xs">
                  <TextInput
                    label="输出上限"
                    value={String(draft.compressionMaxOutputTokens)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= 0) {
                        updateField("compressionMaxOutputTokens", n);
                      }
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="dyn-field-row">
              <div className="dyn-field-info">
                <div className="dyn-field-label">队列阈值 / 前文步数 / 单模型尝试</div>
                <p className="dyn-field-desc">控制待移出队列自动触发线、上下文连贯步数与重试预算。</p>
              </div>
              <div className="dyn-field-ctrl">
                <div className="dyn-input-sm">
                  <TextInput
                    label="队列阈值"
                    value={String(draft.queueThresholdTokens)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= 1) {
                        updateField("queueThresholdTokens", n);
                      }
                    }}
                  />
                </div>
                <div className="dyn-input-xs">
                  <TextInput
                    label="前文步数"
                    value={String(draft.compressionContextSteps)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= 0) {
                        updateField("compressionContextSteps", n);
                      }
                    }}
                  />
                </div>
                <div className="dyn-input-xs">
                  <TextInput
                    label="最大尝试"
                    value={String(draft.compressionAttemptsPerModel)}
                    isDisabled={!editable}
                    onChange={(raw) => {
                      const n = Math.trunc(Number(raw));
                      if (Number.isSafeInteger(n) && n >= 1 && n <= 128) {
                        updateField("compressionAttemptsPerModel", n);
                      }
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="dyn-field-row dyn-field-col">
              <div className="dyn-field-info">
                <div className="dyn-field-label">压缩补充指令（P1 摘要指引）</div>
                <p className="dyn-field-desc">附带给摘要模型的领域约束，不能为空白。</p>
              </div>
              <TextArea
                label="压缩补充指令"
                isLabelHidden
                rows={4}
                isDisabled={!editable}
                value={draft.compressionInstructions}
                onChange={(val) => updateField("compressionInstructions", val)}
              />
            </div>
          </div>
        </details>
      </section>

      <section className="dyn-section">
        <div className="dyn-sec-head">
          <h3>History Book 自动记史配置</h3>
          {view.historian && (
            <span
              className="dyn-badge"
              data-tone={
                view.historian.mode === "enabled"
                  ? "ok"
                  : view.historian.mode === "paused"
                    ? "warn"
                    : "outline"
              }
            >
              Historian: {view.historian.mode}
            </span>
          )}
        </div>

        <div className="dyn-field-row">
          <div className="dyn-field-info">
            <div className="dyn-field-label">Historian 模型</div>
            <p className="dyn-field-desc">
              选择模型以装配自动记史控制器；清除配置或停用自动记史都会<strong>保留已发表的 Book</strong>。
            </p>
          </div>
          <div className="dyn-field-ctrl">
            <Selector
              label="Historian 模型"
              isLabelHidden
              isDisabled={!editable}
              value={historyDraft?.modelKey ?? ""}
              options={historyModelOptions}
              onChange={(next) => {
                const key = selectorString(next);
                if (!key) {
                  setHistoryDraft(null);
                } else {
                  setHistoryDraft({
                    modelKey: key,
                    maxCalls: historyDraft?.maxCalls ?? 4,
                    maxAttempts: Math.max(
                      historyDraft?.maxCalls ?? 4,
                      historyDraft?.maxAttempts ?? 16,
                    ),
                  });
                }
                setStatusMsg("");
              }}
            />
          </div>
        </div>

        {historyDraft && (
          <div className="dyn-field-row">
            <div className="dyn-field-info">
              <div className="dyn-field-label">记史预算（maxCalls / maxAttempts）</div>
              <p className="dyn-field-desc">
                <code>maxCalls</code> 上限 32；<code>maxAttempts</code> 须大于等于{" "}
                <code>maxCalls</code>。
              </p>
            </div>
            <div className="dyn-field-ctrl">
              <div className="dyn-input-xs">
                <TextInput
                  label="单批调用"
                  value={String(historyDraft.maxCalls)}
                  isDisabled={!editable}
                  onChange={(raw) => {
                    const n = Math.trunc(Number(raw));
                    if (Number.isSafeInteger(n) && n >= 1 && n <= 32) {
                      setHistoryDraft({
                        ...historyDraft,
                        maxCalls: n,
                        maxAttempts: Math.max(n, historyDraft.maxAttempts),
                      });
                    }
                  }}
                />
              </div>
              <div className="dyn-input-sm">
                <TextInput
                  label="总尝试上限"
                  value={String(historyDraft.maxAttempts)}
                  isDisabled={!editable}
                  onChange={(raw) => {
                    const n = Math.trunc(Number(raw));
                    if (Number.isSafeInteger(n) && n >= historyDraft.maxCalls) {
                      setHistoryDraft({ ...historyDraft, maxAttempts: n });
                    }
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {view.historian && view.canConfigure && (
          <div className="dyn-row">
            <div className="dyn-row-body">
              <div className="dyn-row-title">Historian 运行控制</div>
              <div className="dyn-row-meta">
                afterVersion={view.historian.afterVersion}
                {view.historian.through !== null ? ` · through=${view.historian.through}` : ""}
                {view.historian.running ? " · 正在运行" : ""}
              </div>
            </div>
            <div className="dyn-row-actions">
              {view.historian.mode !== "enabled" && (
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="sm"
                  disabled={busyAction || !!pending}
                  onClick={() => void onRunAction("history-enable")}
                >
                  启用（从未来）
                </button>
              )}
              {view.historian.mode === "enabled" && (
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="sm"
                  disabled={busyAction || !!pending}
                  onClick={() => void onRunAction("history-pause")}
                >
                  暂停
                </button>
              )}
              {view.historian.mode !== "disabled" && (
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="ghost"
                  disabled={busyAction || !!pending}
                  onClick={() => void onRunAction("history-disable")}
                >
                  停用
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {dirty && !conflict && (
        <section className="dyn-section">
          <div className="dyn-sec-head">
            <h3>待保存变更预览（{draftDiffs.length} 项）</h3>
          </div>
          <div className="dyn-table-scroll">
            <table className="dyn-diff-table" aria-label="待保存字段差异">
              <thead>
                <tr>
                  <th>字段</th>
                  <th>当前已保存 (v{view.version})</th>
                  <th>新值</th>
                </tr>
              </thead>
              <tbody>
                {draftDiffs.map((row) => (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    <td className="dyn-diff-old">{row.before}</td>
                    <td className="dyn-diff-new">{row.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {showDock && (
        <div
          className="dyn-save-dock"
          data-state={pending ? "unknown" : conflict ? "conflict" : "dirty"}
        >
          <div className="dyn-save-status">
            <strong>
              {pending
                ? "保存结果待核对"
                : conflict
                  ? "存在版本冲突"
                  : dirty
                    ? `有 ${draftDiffs.length} 项未保存更改`
                    : statusMsg}
            </strong>
            <small>
              {pending
                ? "已锁定写入；系统不会自动重发保存请求。"
                : conflict
                  ? "请先在上方冲突表中确认保留草稿或采用服务端版本。"
                  : dirty
                    ? `仅保存至当前 Conversation（基线 v${baseVersion}）`
                    : `当前版本 v${view.version}`}
            </small>
          </div>
          <div className="dyn-verdict-actions">
            {pending ? (
              <button
                type="button"
                className="dyn-btn"
                data-kind="sm"
                disabled={checking}
                onClick={() => void manualReconcile()}
              >
                {checking ? "核对中…" : work.stored ? "应用当前配置" : "重新查询回执"}
              </button>
            ) : conflict ? (
              <button type="button" className="dyn-btn" data-kind="sm" onClick={undoDraft}>
                放弃草稿
              </button>
            ) : dirty ? (
              <>
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="ghost"
                  disabled={saving}
                  onClick={undoDraft}
                >
                  撤销修改
                </button>
                <button
                  type="button"
                  className="dyn-btn"
                  data-kind="primary"
                  disabled={!editable}
                  onClick={requestSave}
                >
                  {saving ? "保存中…" : "保存配置"}
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}

      <Dialog
        isOpen={confirmAutoCompress}
        width={460}
        onOpenChange={(open) => {
          if (!open) setConfirmAutoCompress(false);
        }}
        aria-label="确认开启后台自动生成摘要"
      >
        <div className="dyn-dialog-pad">
          <h3>确认开启后台自动生成摘要？</h3>
          <p>
            开启 <code>autoCompress</code> 后，当对话窗口达到阈值时，Dynamite
            将自动调用已配置的压缩模型生成 P1–P4 候选产物，并产生相应的模型费用。
            {draft.applicationMode === "only-force-push"
              ? "在当前 only-force-push 模式下，生成的候选产物默认留在候选区，仅在触及 Force-Compact 线时自动推入。"
              : "在当前 automatic 模式下，生成的候选产物将在普通水位线触发时自动应用。"}
          </p>
          <div className="dyn-dialog-actions">
            <button
              type="button"
              className="dyn-btn"
              onClick={() => setConfirmAutoCompress(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="dyn-btn"
              data-kind="primary"
              onClick={() => {
                setConfirmAutoCompress(false);
                void commitSave();
              }}
            >
              确认开启并保存
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
