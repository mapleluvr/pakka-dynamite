import { createHash, randomUUID } from "node:crypto";
import type { RuntimeRecords, JsonObject } from "@pakka/agent";

export type SidekickEvent = {
  kind: "threshold" | "settled";
  revision: string;
  needsAttention: boolean;
  description: string;
  taskComplete?: boolean;
};
export type SidekickNotice = {
  id: string;
  kind: SidekickEvent["kind"];
  signature: string;
  text: string;
  taskComplete: boolean;
  delivery: "pending" | "unknown" | "delivered";
};
export type SidekickDelivery = {
  submit(id: string, text: string): Promise<"delivered" | "unknown">;
  receipt(id: string): Promise<"delivered" | "unknown">;
};
/** Conditions come from authorized material observations. A settled event alone asserts no task completion. */
export function createDynamiteSidekick(options: {
  records: RuntimeRecords;
  key: string;
  check: () => void;
  delivery?: SidekickDelivery;
}) {
  const key =
    "sidekick:" + createHash("sha256").update(options.key).digest("hex");
  async function load() {
    options.check();
    const row = await options.records.get(key, options.check);
    options.check();
    return row;
  }
  function decode(data: JsonObject | null | undefined): SidekickNotice | null {
    if (!data) return null;
    const raw: unknown = data.notice;
    if (raw === null) return null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw Error("Invalid Sidekick state");
    const notice = raw as Record<string, unknown>;
    if (
      !notice ||
      typeof notice !== "object" ||
      Array.isArray(notice) ||
      typeof notice.id !== "string" ||
      typeof notice.signature !== "string" ||
      typeof notice.text !== "string" ||
      !["threshold", "settled"].includes(String(notice.kind)) ||
      !["pending", "unknown", "delivered"].includes(String(notice.delivery)) ||
      typeof notice.taskComplete !== "boolean"
    )
      throw Error("Invalid Sidekick state");
    return {
      id: notice.id,
      kind: notice.kind as SidekickNotice["kind"],
      signature: notice.signature,
      text: notice.text,
      taskComplete: notice.taskComplete,
      delivery: notice.delivery as SidekickNotice["delivery"],
    };
  }
  async function save(
    row: Awaited<ReturnType<typeof load>>,
    notice: SidekickNotice | null,
  ) {
    await options.records.commit(
      {
        requestId: "sidekick:" + randomUUID(),
        reads: [{ key, version: row.version }],
        writes: [
          {
            key,
            data: {
              notice: notice ? JSON.parse(JSON.stringify(notice)) : null,
            },
          },
        ],
        append: [],
      },
      options.check,
    );
    options.check();
  }
  async function current() {
    return decode((await load()).data);
  }
  async function observe(event: SidekickEvent) {
    if (
      !["threshold", "settled"].includes(event.kind) ||
      !event.revision ||
      event.revision.length > 1024 ||
      event.description.length > 2000
    )
      throw Error("Invalid Sidekick observation");
    const row = await load(),
      previous = decode(row.data);
    if (!event.needsAttention) {
      if (previous?.kind === event.kind) await save(row, null);
      return current();
    }
    const signature = createHash("sha256")
      .update(
        JSON.stringify([
          event.kind,
          event.revision,
          event.description,
          event.taskComplete === true,
        ]),
      )
      .digest("hex");
    if (previous?.signature === signature) return previous;
    const notice: SidekickNotice = {
      id: randomUUID(),
      kind: event.kind,
      signature,
      taskComplete: event.taskComplete === true,
      delivery: "pending",
      text:
        event.kind === "threshold"
          ? `Context is near its configured watermark. ${event.description}\nReview obsolete material with ctx_reduce or queue ctx_compress when useful.`
          : `Agent settled; task completion: ${event.taskComplete === true ? "reported complete" : "not established"}. ${event.description}\nReview the referenced material and preserve any still-needed premises before reducing context.`,
    };
    await save(row, notice);
    return notice;
  }
  async function deliver() {
    if (!options.delivery)
      throw Error("Active Sidekick delivery is not configured");
    let row = await load(),
      notice = decode(row.data);
    if (!notice || notice.delivery === "delivered") return notice;
    if (notice.delivery === "pending") {
      // Only the CAS winner may send. A receipt for this write never grants a second send.
      await save(row, { ...notice, delivery: "unknown" });
      options.check();
      try {
        if (
          (await options.delivery.submit(notice.id, notice.text)) ===
          "delivered"
        ) {
          const sent = await load(),
            currentNotice = decode(sent.data);
          if (currentNotice?.id === notice.id)
            await save(sent, { ...currentNotice, delivery: "delivered" });
          return current();
        }
      } catch {
        /* Query the original identity; never replay a possibly admitted turn. */
      }
    }
    const status = await options.delivery.receipt(notice.id);
    options.check();
    row = await load();
    const latest = decode(row.data);
    if (latest?.id === notice.id && status === "delivered")
      await save(row, { ...latest, delivery: "delivered" });
    return current();
  }
  return Object.freeze({ observe, current, deliver });
}
export type DynamiteSidekick = ReturnType<typeof createDynamiteSidekick>;
