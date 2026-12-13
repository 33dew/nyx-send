import { newId, signWebhook } from "./crypto.ts";
import { all, json, run } from "./db.ts";

export const WEBHOOK_EVENTS = [
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.bounced",
  "email.failed",
  "email.forwarded",
  "email.forward_failed",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

interface WebhookRow {
  id: string;
  url: string;
  secret: string;
  events: string;
}

interface DeliveryRow {
  id: string;
  webhook_id: string;
  payload: string;
  attempts: number;
  url: string;
  secret: string;
}

const RETRY_DELAYS = [5_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 5 * 3_600_000, 10 * 3_600_000];

export function emit(userId: string, type: WebhookEvent, data: Record<string, unknown>): void {
  const hooks = all<WebhookRow>("SELECT id, url, secret, events FROM webhooks WHERE user_id = ? AND enabled = 1", userId);
  if (!hooks.length) return;
  const now = Date.now();
  const payload = JSON.stringify({ type, created_at: new Date(now).toISOString(), data });
  for (const hook of hooks) {
    const events = json<string[]>(hook.events, []);
    if (events.length && !events.includes(type)) continue;
    run(
      "INSERT INTO webhook_deliveries (id, webhook_id, event, payload, status, next_attempt_at, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
      newId("msg_"),
      hook.id,
      type,
      payload,
      now,
      now,
    );
  }
  queueMicrotask(() => void flush());
}

async function deliver(row: DeliveryRow): Promise<{ ok: boolean; code: number | null }> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signWebhook(row.secret, row.id, timestamp, row.payload);
  try {
    const response = await fetch(row.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Nyx-Send-Webhooks/1.0",
        "webhook-id": row.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
        "svix-id": row.id,
        "svix-timestamp": String(timestamp),
        "svix-signature": signature,
      },
      body: row.payload,
      signal: AbortSignal.timeout(15_000),
      redirect: "manual",
    });
    return { ok: response.status >= 200 && response.status < 300, code: response.status };
  } catch {
    return { ok: false, code: null };
  }
}

let flushing = false;

export async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const due = all<DeliveryRow>(
      `SELECT d.id, d.webhook_id, d.payload, d.attempts, w.url, w.secret
       FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT 50`,
      Date.now(),
    );
    await Promise.all(
      due.map(async (row) => {
        const outcome = await deliver(row);
        const attempts = row.attempts + 1;
        if (outcome.ok) {
          run("UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, response_code = ?, next_attempt_at = NULL WHERE id = ?", attempts, outcome.code, row.id);
        } else if (attempts > RETRY_DELAYS.length) {
          run("UPDATE webhook_deliveries SET status = 'failed', attempts = ?, response_code = ?, next_attempt_at = NULL WHERE id = ?", attempts, outcome.code, row.id);
        } else {
          run(
            "UPDATE webhook_deliveries SET attempts = ?, response_code = ?, next_attempt_at = ? WHERE id = ?",
            attempts,
            outcome.code,
            Date.now() + RETRY_DELAYS[attempts - 1]!,
            row.id,
          );
        }
      }),
    );
  } finally {
    flushing = false;
  }
}

export async function sendTest(webhookId: string): Promise<{ ok: boolean; code: number | null }> {
  const [hook] = all<WebhookRow>("SELECT id, url, secret, events FROM webhooks WHERE id = ?", webhookId);
  if (!hook) return { ok: false, code: null };
  const payload = JSON.stringify({
    type: "email.delivered",
    created_at: new Date().toISOString(),
    data: { email_id: "test", from: "test@example.com", to: ["test@example.com"], subject: "Webhook test", test: true },
  });
  return deliver({ id: newId("msg_"), webhook_id: hook.id, payload, attempts: 0, url: hook.url, secret: hook.secret });
}
