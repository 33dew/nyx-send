import { recordDelivery } from "./emails.ts";

interface StalwartEvent {
  type?: string;
  data?: Record<string, unknown>;
}

const BOUNCE = new Set([
  "delivery.rcpt-to-rejected",
  "delivery.rcpt-to-failed",
  "delivery.message-rejected",
  "delivery.dsn-perm-fail",
  "delivery.double-bounce",
]);

const DELAY = new Set(["queue.rescheduled", "delivery.dsn-temp-fail"]);

function text(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function recipients(data: Record<string, unknown>): (string | null)[] {
  const to = data.to ?? data.rcpt ?? data.recipient;
  if (Array.isArray(to)) return to.map((r) => String(r));
  if (typeof to === "string") return [to];
  return [null];
}

function detailOf(data: Record<string, unknown>): string | null {
  const parts = [data.code, data.details ?? data.reason ?? data.response ?? data.error].map(text).filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

export function handleStalwartEvents(body: unknown): number {
  const events = ((body as { events?: StalwartEvent[] })?.events ?? []) as StalwartEvent[];
  let handled = 0;
  for (const event of events) {
    const data = event.data ?? {};
    const queueId = data.queueId === undefined ? null : String(data.queueId);
    if (!queueId || !event.type) continue;
    let kind: "delivered" | "delivery_delayed" | "bounced" | null = null;
    if (event.type === "delivery.delivered") kind = "delivered";
    else if (BOUNCE.has(event.type)) kind = "bounced";
    else if (DELAY.has(event.type)) kind = "delivery_delayed";
    if (!kind) continue;
    for (const recipient of recipients(data)) {
      if (recordDelivery(queueId, kind, recipient, detailOf(data))) handled++;
    }
  }
  return handled;
}
