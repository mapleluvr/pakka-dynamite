import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import type { AgentRef } from "@pakka/protocol";
import { decodeValue, type ExtensionOperation } from "@pakka/protocol/extensions";
import type { DynamiteSettingsReceipt } from "../settings.ts";
import type { ActionReceipt, FlushReceipt } from "../workbench.ts";
import { actionResultSchema, nullable, receiptSchema, sameTarget, saveResultSchema, type ActionKind } from "./contract.ts";

// The host keeps the full former binding for operation lookups. Never submit
// a new action against it, including a domain receipt read or reconciliation.
function originalBinding(bindings: ExtensionServiceBinding, ref = bindings.target) {
  if (!ref || ref.sessionId !== bindings.target?.sessionId || ref.conversationId !== bindings.target.conversationId)
    return null;
  return sameTarget(ref, bindings.target) ? bindings : bindings.forConversation(ref);
}

function checkIdentity(bindings: ExtensionServiceBinding, op: ExtensionOperation, action: string, requestId: string) {
  if (op.requestId !== requestId || op.action !== action ||
      op.extension !== bindings.extensionId || op.actorId !== bindings.personId)
    throw Error("无法确认原操作身份");
}

export type WorkRequest = { kind: ActionKind; requestId: string; target?: AgentRef };

/** At most one mutation. Neither an unconfirmed response nor a view refresh authorizes another. */
export async function resolveRun(
  bindings: ExtensionServiceBinding,
  request: WorkRequest,
  mode: "run" | "check",
  signal: AbortSignal,
): Promise<ActionReceipt | null> {
  const { requestId, kind } = request;
  const source = originalBinding(bindings, request.target);
  if (!source || (mode === "run" && source !== bindings)) return null;
  const original = source.target;
  function decode(op: ExtensionOperation) {
    signal.throwIfAborted();
    checkIdentity(bindings, op, "run", requestId);
    if (op.state !== "done") return null;
    // SAFETY: closed discriminated schema plus the exact operation and target above/below.
    const result = decodeValue(actionResultSchema, op.value) as unknown as ActionReceipt;
    return original && sameTarget(original, result.target) && result.kind === kind ? result : null;
  }
  if (mode === "run" && !signal.aborted) {
    try {
      const result = decode(await bindings.call("run", { kind }, { requestId, signal }));
      if (result) return result;
    } catch (error) {
      if (error && typeof error === "object" && "outcome" in error && error.outcome === "denied")
        throw error;
    }
  }
  try {
    signal.throwIfAborted();
    return decode(await source.operationByRequest(requestId, { signal }));
  } catch {
    return null;
  }
}

export function flushSummary({ ok, applied, remaining }: FlushReceipt) {
  if (!applied) return ok ? "已应用整理，数量未报告" : "本次未应用变更";
  const count = applied.blockCount + applied.reduceCount + applied.pairCount;
  if (!count) return "本次未应用变更";
  const left = remaining && remaining.activeCount + remaining.backgroundCount +
    remaining.reduceCount + remaining.pairCount;
  return left ? `已应用部分变更：${count} 项，另有 ${left} 项待处理` : `已应用 ${count} 项变更`;
}

type SaveRequest = { requestId: string; expectedVersion: number; target?: AgentRef };
type SaveResult =
  | { kind: "rejected"; code: string; message: string }
  | { kind: "saved"; receipt: DynamiteSettingsReceipt }
  | { kind: "stored"; receipt: DynamiteSettingsReceipt };

export function readSave(bindings: ExtensionServiceBinding, request: SaveRequest, op: ExtensionOperation): SaveResult | null {
  checkIdentity(bindings, op, "save", request.requestId);
  if (op.state !== "done") return null;
  // SAFETY: validate the wire union, then verify the domain receipt has the host's scoped id.
  const result = decodeValue(saveResultSchema, op.value) as unknown as SaveResult;
  if (result.kind === "rejected") return result;
  validateReceipt(bindings, request, op.id, result.receipt);
  return result;
}

function validateReceipt(bindings: ExtensionServiceBinding, request: SaveRequest, id: string, receipt: DynamiteSettingsReceipt) {
  if (!bindings.target || receipt.actorId !== bindings.personId || receipt.requestId !== id ||
      receipt.target.sessionId !== bindings.target.sessionId ||
      receipt.target.conversationId !== bindings.target.conversationId ||
      receipt.version !== request.expectedVersion + 1)
    throw Error("无法确认配置回执身份");
}

/** The extension operation is keyed by the client request. The settings store uses BackendContext.requestId. */
export async function checkSave(bindings: ExtensionServiceBinding, request: SaveRequest, signal: AbortSignal): Promise<SaveResult | null> {
  const source = originalBinding(bindings, request.target);
  if (!source) throw Error("原对话身份已改变");
  const op = await source.operationByRequest(request.requestId, { signal });
  signal.throwIfAborted();
  const result = readSave(bindings, request, op);
  if (result) return result;
  const lookup = await bindings.call("receipt", { requestId: op.id }, { signal });
  signal.throwIfAborted();
  if (lookup.state !== "done") return null;
  // SAFETY: closed settings receipt plus scoped operation identity below.
  const receipt = decodeValue(nullable(receiptSchema), lookup.value) as unknown as DynamiteSettingsReceipt | null;
  if (!receipt) return null;
  validateReceipt(bindings, request, op.id, receipt);
  return { kind: "stored", receipt };
}
