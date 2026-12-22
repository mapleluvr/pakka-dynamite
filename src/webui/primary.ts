import type { AgentRef } from "@pakka/protocol";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import { decodeValue, type ExtensionJson } from "@pakka/protocol/extensions";
import { sameTarget } from "./contract.ts";
import { manifest } from "./manifest.ts";

// UI subset of the optional v1 actions. The paired manifest owns the wire schemas.
export type Attempt = {
  attemptId: string;
  requestId: string;
  model: string;
  api: string;
  projectionReason?: string;
  provider: string;
  status: "preparing" | "local-refusal" | "possible-send" | "response" | "provider-refusal" | "unknown";
  reason: string | null;
  reserved: boolean;
  artifactVersion: number | null;
  adoptionId: string | null;
  inputTokens: number | null;
  lowerBound: number | null;
  hardInputTokens: number | null;
  outputTokens: number | null;
  providerInputTokens: number | null;
  providerLimit: number | null;
  continuationId: string | null;
  retryOf: string | null;
};
export type Work = {
  workId: string;
  revision: string;
  inputs: { entryId: string; receiptId: string | null }[];
  toolGroups: { entryId: string; resultEntryIds: string[]; complete: boolean }[];
  continuations: { continuationId: string; status: "placed" | "unknown" | "done" | "unanswered"; cut: boolean }[];
  attempts: Attempt[];
  omitted?: { inputs: number; toolGroups: number; attempts: number; continuations: number };
  unresolved: boolean;
  eligibility: { status: "continue" | "cut" | "denied"; reason: string };
};
export type HistoryView = {
  version: string;
  firstTag: number | null;
  lastTag: number | null;
  marker: string | null;
  ranges: { start: number; end: number }[];
  truncated: boolean;
  requestId?: string;
  adoptionId?: string;
  inputBefore?: number;
  inputAfter?: number;
};
export type Inspection = {
  target: AgentRef;
  availability: "available" | "unavailable";
  canContinue: boolean;
  work: Work | null;
  history: HistoryView | null;
};
export type Lookup = { workId?: string; continuationId?: string; receiptId?: string };
// Older tabs may still have query identities without the version they confirmed.
export type Ticket = { workId: string; continuationId: string; revision?: string };
type Source = { version: string; tag: number; offset: number };
export type Page = Source & { text: string; nextOffset: number | null; target: AgentRef };

const attemptLabels = {
  "local-refusal": "已在本地停止，未发送",
  "possible-send": "可能已发送，结果待核对",
  "provider-refusal": "已发送，服务商拒绝",
  response: "已发送，收到匹配响应",
  preparing: "准备中，发送状态待核对",
  unknown: "发送结果尚未确认",
};
const reasons: Record<string, string> = {
  projection: "上下文投影受阻", budget: "预算不足", authority: "权限受限",
  source: "来源已变化", capacity: "容量检查未通过", protocol: "协议检查未通过",
  unavailable: "依据暂不可用", "input-limit": "输入超限", "joint-limit": "输入与输出合计超限",
  inconsistent: "证据不一致", transport: "传输中断",
};
const refusals: Record<string, string> = {
  "dynamite:capacity-unknown": "缺少完整的计量或协议依据",
  "dynamite:capacity-uncertain": "扣除不确定估值后无法确认输入超限",
  "dynamite:capacity-exceeded": "保留必要内容后仍超出输入上限",
  "dynamite:unmanaged-history": "尚未核实本分支的历史归属",
  "dynamite:history-unavailable": "原文来源暂不可用",
  "dynamite:history-incomplete": "历史记录无法安全分组",
};

export function workCounts(work: Work) {
  const { omitted } = work;
  return {
    inputs: work.inputs.length + (omitted?.inputs ?? 0),
    toolGroups: work.toolGroups.length + (omitted?.toolGroups ?? 0),
    attempts: work.attempts.length + (omitted?.attempts ?? 0),
    continuations: work.continuations.length + (omitted?.continuations ?? 0),
    excerpt: !!omitted && Object.values(omitted).some(count => count > 0),
  };
}

export function describe(attempt: Attempt) {
  const code = attempt.status === "local-refusal" && attempt.projectionReason;
  const reason = code && Object.hasOwn(refusals, code) ? refusals[code]
    : attempt.reason && Object.hasOwn(reasons, attempt.reason) && reasons[attempt.reason];
  const label = attemptLabels[attempt.status] ?? attemptLabels.unknown;
  return reason ? label + " · " + reason : label;
}

export function retrySummary(attempts: Attempt[]) {
  const last = attempts.at(-1);
  if (!last?.retryOf || !last.outputTokens) return null;
  const original = attempts.slice(0, -1).find(a => a.attemptId === last.retryOf && a.requestId === last.requestId);
  if (original?.status !== "provider-refusal" || original.reason !== "joint-limit" ||
      !original.outputTokens || original.outputTokens <= last.outputTokens) return null;
  return "输入与输出合计超限，重试时把输出上限从 " +
    original.outputTokens.toLocaleString("zh-CN") + " 降至 " + last.outputTokens.toLocaleString("zh-CN") + " Token。";
}

export function adoptedCut(a: Attempt, history?: HistoryView | null) {
  return !!a.adoptionId && a.adoptionId === history?.adoptionId && a.requestId === history.requestId;
}

const limits: Record<string, string> = {
  queue: "仍有排队输入。请先核对原对话中的队列。",
  active: "工作仍在进行，请稍后核对。",
  stale: "原工作依据已变化，请核对最新工作。",
  incomplete: "尚未确认整段工作可接续，请回到原对话核对。",
  unavailable: "暂时无法核实续行条件。",
  unresolved: "仍有结果待核对，请勿重复提交原输入。",
  settled: "",
};

export function nextStep(work: Work, allowed: boolean, tickets: Ticket[] = [], viewingLatest = false) {
  const { eligibility, attempts, continuations } = work;
  const last = attempts.at(-1);
  const label = last ? describe(last) : "发送情况尚未确认";
  const pending = work.unresolved || attempts.some(a => a.status === "unknown" || a.status === "possible-send")
    || continuations.some(c => c.status === "unknown");
  if (pending || attempts.some(a => a.status === "preparing")) {
    const possible = attempts.some(a => a.status === "possible-send" || a.status === "unknown");
    return {
      label: possible ? "可能已发送，仍有尝试待核对" : pending ? "仍有尝试待核对" : "正在准备请求，发送状态待核对",
      action: null, hint: "请先核对每次尝试。不要重复提交原输入。",
    };
  }
  if (continuations.some(c => c.status === "placed")) {
    return { label: "继续请求已登记", action: null, hint: limits.active };
  }
  if (work.toolGroups.some(g => !g.complete)) return { label, action: null, hint: "工具组记录不完整，请回到原对话核对结果。" };
  if (eligibility.status === "denied") return {
    label, action: null, hint: Object.hasOwn(limits, eligibility.reason) ? limits[eligibility.reason] : limits.unavailable,
  };
  if (!allowed || !last || (last.status !== "local-refusal" && last.status !== "provider-refusal")) {
    return { label, action: null, hint: "当前未取得继续原工作的许可。" };
  }
  const local = unsettledTickets(tickets, work).filter(t => t.workId === work.workId);
  if (local.some(t => !t.revision))
    return { label, action: null, hint: "旧请求缺少提交版本，请继续按原编号核对。" };
  if (local.some(t => t.revision === work.revision))
    return { label, action: null, hint: "当前版本已有待核对的继续请求，请先按原编号核对。" };
  if (local.length && !viewingLatest)
    return { label, action: null, hint: "请查看最新工作，核对当前版本能否继续。" };
  if (local.length && eligibility.status === "continue")
    return { label, action: eligibility.status, hint: "工作版本已变化。可以按当前版本单独继续，旧请求仍可按原编号核对。" };
  return { label, action: eligibility.status, hint: eligibility.status === "cut"
    ? "可在原对话换用合适的模型，或仅为本次继续授权裁切早期历史。"
    : eligibility.reason === "route-changed" ? "模型连接已变化，可用当前连接继续原工作。"
    : last.projectionReason === "dynamite:capacity-exceeded" ? "请先选用输入上限更高的模型，或核对可应用的整理材料。"
    : "可调整配置后继续。将从停点接上，不重复提交原输入。" };
}

export function matches(work: Work, query: Lookup) {
  return (!query.workId || work.workId === query.workId)
    && (!query.receiptId || work.inputs.some(row => row.receiptId === query.receiptId))
    && (!query.continuationId || work.continuations.some(row => row.continuationId === query.continuationId));
}

// Another person's successful continuation does not settle this client's ticket.
export function unsettledTickets(tickets: Ticket[], work: Work) {
  return tickets.filter(ticket => ticket.workId !== work.workId || !work.continuations.some(item =>
    item.continuationId === ticket.continuationId && (item.status === "done" || item.status === "unanswered")));
}

export function pendingFor(tickets: Ticket[], work: Work) {
  const local = unsettledTickets(tickets, work).filter(t => t.workId === work.workId);
  return local.find(t => !t.revision || t.revision === work.revision) ?? local[0];
}

// Revision belongs to the submission. The read contract accepts only the original IDs.
export function ticketQuery({ workId, continuationId }: Ticket) {
  return { workId, continuationId };
}

export function validPage(page: Page, source: Source) {
  return page.tag === source.tag && page.version === source.version && page.offset === source.offset
    && (page.nextOffset === null || (page.text.length > 0 && page.nextOffset === source.offset + page.text.length));
}

type Action = "primary-work" | "history-source" | "continue-primary";
function declaration(action: Action) {
  return manifest.actions.find(item => item.id === action && item.version === 1 &&
    item.scope === "conversation" && (action === "continue-primary"
      ? item.effect === "model" && item.permission === "send"
      : item.effect === "read" && item.permission === "read"));
}
export const supports = (action: Action) => !!declaration(action);

async function call<T extends { target: AgentRef }>(
  client: ExtensionServiceBinding, action: Action, input: ExtensionJson, signal: AbortSignal,
): Promise<T> {
  const spec = declaration(action);
  signal.throwIfAborted();
  if (!spec || !client.target) throw Error("当前对话未提供此能力");
  const requestId = crypto.randomUUID();
  const op = await client.call(action, decodeValue(spec.input, input), { requestId, signal });
  signal.throwIfAborted();
  if (op.action !== action || op.requestId !== requestId || op.extension !== client.extensionId ||
      op.actorId !== client.personId || op.state !== "done") throw Error("无法核实操作");
  // SAFETY: v1 schemas validate the complete bounded result; also check its live binding.
  const result = decodeValue(spec.output, op.value) as unknown as T;
  if (!sameTarget(result.target, client.target)) throw Error("原对话已改变");
  return result;
}

export async function sourcePage(client: ExtensionServiceBinding, source: Source, signal: AbortSignal) {
  const page = await call<Page>(client, "history-source", source, signal);
  if (!validPage(page, source)) throw Error("原文版本或位置已变化");
  return page;
}

export async function inspectWork(client: ExtensionServiceBinding, query: Lookup, signal: AbortSignal) {
  const result = await call<Inspection>(client, "primary-work", query, signal);
  if (result.work && !matches(result.work, query)) throw Error("原工作身份已改变");
  return result;
}

export async function continueWork(
  client: ExtensionServiceBinding, ticket: Required<Ticket>, cut: boolean, signal: AbortSignal,
) {
  const result = await call<Inspection>(client, "continue-primary", {
    ...ticket, ...(cut ? { cut: true } : {}),
  }, signal);
  if (!result.work || !matches(result.work, ticket)) throw Error("继续结果待核对");
  return result;
}
