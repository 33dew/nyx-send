import type { ApiKey, User } from "./auth.ts";
import { config } from "./config.ts";
import { uuid } from "./crypto.ts";
import { all, json, one, run } from "./db.ts";
import { addressOnly, domainOf, submit, submitRaw, SubmitError, type Attachment } from "./mailer.ts";
import { htmlToText, render, TemplateError, type Variables } from "./templates.ts";
import { emit } from "./webhooks.ts";

export type EmailStatus = "scheduled" | "queued" | "sent" | "delivered" | "delivery_delayed" | "bounced" | "failed" | "canceled";

export class ApiError extends Error {
  status: number;
  name: string;
  constructor(status: number, name: string, message: string) {
    super(message);
    this.status = status;
    this.name = name;
  }
}

export interface AttachmentInput {
  filename?: string;
  content?: string;
  path?: string;
  content_type?: string;
  contentType?: string;
  content_id?: string;
}

export interface SendInput {
  from?: string;
  to?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string | string[];
  replyTo?: string | string[];
  subject?: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: AttachmentInput[];
  tags?: { name: string; value: string }[];
  scheduled_at?: string;
  scheduledAt?: string;
  template?: { id?: string; alias?: string; variables?: Variables } | string;
  variables?: Variables;
}

export interface SendContext {
  user: User;
  apiKey?: ApiKey;
  source: "api" | "smtp" | "panel" | "test";
  idempotencyKey?: string;
}

export interface EmailRow {
  id: string;
  user_id: string;
  api_key_id: string | null;
  domain_id: string | null;
  source: string;
  from_address: string;
  to_addresses: string;
  cc: string;
  bcc: string;
  reply_to: string;
  subject: string;
  html: string | null;
  text: string | null;
  template_id: string | null;
  tags: string;
  status: EmailStatus;
  queue_id: string | null;
  message_id: string | null;
  idempotency_key: string | null;
  error: string | null;
  scheduled_at: number | null;
  attachments: string | null;
  created_at: number;
  updated_at: number;
}

export interface TemplateRow {
  id: string;
  user_id: string;
  alias: string;
  name: string;
  subject: string;
  html: string;
  text: string | null;
  from_address: string | null;
  reply_to: string | null;
  variables: string;
  created_at: number;
  updated_at: number;
}

interface DomainRow {
  id: string;
  name: string;
  user_id: string;
  status: string;
}

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;

function list(value: string | string[] | undefined): string[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.map((item) => String(item).trim()).filter(Boolean);
}

function checkAddresses(field: string, values: string[]): void {
  for (const value of values) {
    if (!EMAIL.test(addressOnly(value))) throw new ApiError(422, "validation_error", `Invalid \`${field}\` address: ${value}`);
    if (/[\r\n]/.test(value)) throw new ApiError(422, "validation_error", `Invalid \`${field}\` address: ${value}`);
  }
}

export function findTemplate(userId: string, ref: string): TemplateRow | undefined {
  return one<TemplateRow>("SELECT * FROM templates WHERE user_id = ? AND (id = ? OR alias = ?)", userId, ref, ref);
}

export function domainForAddress(user: User, address: string): DomainRow | undefined {
  const name = domainOf(address);
  const domain = one<DomainRow>("SELECT id, name, user_id, status FROM domains WHERE name = ?", name);
  if (!domain) return undefined;
  if (user.role !== "admin" && domain.user_id !== user.id) return undefined;
  return domain;
}

function monthStart(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
}

function checkLimit(user: User, count: number): void {
  if (!user.monthly_limit) return;
  const used = one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM emails WHERE user_id = ? AND created_at >= ? AND status NOT IN ('failed', 'canceled')",
    user.id,
    monthStart(),
  )!.n;
  if (used + count > user.monthly_limit) {
    throw new ApiError(429, "monthly_quota_exceeded", `Monthly limit of ${user.monthly_limit} emails reached.`);
  }
}

async function loadAttachments(inputs: AttachmentInput[] | undefined): Promise<Attachment[]> {
  if (!inputs?.length) return [];
  let total = 0;
  const out: Attachment[] = [];
  for (const input of inputs) {
    let content: Buffer;
    if (input.content !== undefined) {
      content = Buffer.from(input.content, "base64");
    } else if (input.path) {
      if (!/^https:\/\//i.test(input.path)) throw new ApiError(422, "validation_error", "Attachment `path` must be an https URL.");
      const response = await fetch(input.path, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new ApiError(422, "validation_error", `Could not download attachment ${input.path}`);
      content = Buffer.from(await response.arrayBuffer());
    } else {
      throw new ApiError(422, "validation_error", "Each attachment needs `content` (base64) or `path`.");
    }
    total += content.length;
    if (total > 40 * 1024 * 1024) throw new ApiError(422, "validation_error", "Attachments exceed 40 MB.");
    const filename = input.filename ?? input.path?.split("/").pop() ?? "attachment";
    out.push({ filename, content, contentType: input.content_type ?? input.contentType, cid: input.content_id });
  }
  return out;
}

function serializeAttachments(attachments: Attachment[]): string | null {
  if (!attachments.length) return null;
  return JSON.stringify(attachments.map((a) => ({ ...a, content: a.content.toString("base64") })));
}

function deserializeAttachments(value: string | null): Attachment[] {
  return json<(Omit<Attachment, "content"> & { content: string })[]>(value, []).map((a) => ({ ...a, content: Buffer.from(a.content, "base64") }));
}

function parseSchedule(value: string | undefined): number | null {
  if (!value) return null;
  const relative = /^in\s+(\d+)\s*(min|minute|minutes|h|hour|hours|d|day|days)$/i.exec(value.trim());
  let at: number;
  if (relative) {
    const n = Number(relative[1]);
    const unit = relative[2]!.toLowerCase()[0];
    at = Date.now() + n * (unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000);
  } else {
    at = Date.parse(value);
    if (Number.isNaN(at)) throw new ApiError(422, "validation_error", "`scheduled_at` must be an ISO 8601 date or e.g. \"in 10 min\".");
  }
  if (at > Date.now() + 30 * 86_400_000) throw new ApiError(422, "validation_error", "`scheduled_at` can be at most 30 days ahead.");
  return at <= Date.now() + 5_000 ? null : at;
}

export function publicEmail(row: EmailRow) {
  return {
    object: "email",
    id: row.id,
    from: row.from_address,
    to: json<string[]>(row.to_addresses, []),
    cc: json<string[]>(row.cc, []),
    bcc: json<string[]>(row.bcc, []),
    reply_to: json<string[]>(row.reply_to, []),
    subject: row.subject,
    html: row.html,
    text: row.text,
    tags: json<{ name: string; value: string }[]>(row.tags, []),
    last_event: row.status,
    template_id: row.template_id,
    scheduled_at: row.scheduled_at ? new Date(row.scheduled_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function eventData(row: EmailRow, extra: Record<string, unknown> = {}) {
  return {
    email_id: row.id,
    from: row.from_address,
    to: json<string[]>(row.to_addresses, []),
    subject: row.subject,
    tags: json<{ name: string; value: string }[]>(row.tags, []),
    created_at: new Date(row.created_at).toISOString(),
    ...extra,
  };
}

export function addEvent(emailId: string, type: string, recipient: string | null, detail: string | null): void {
  run("INSERT INTO email_events (email_id, type, recipient, detail, created_at) VALUES (?, ?, ?, ?, ?)", emailId, type, recipient, detail, Date.now());
}

export function getEmail(id: string): EmailRow | undefined {
  return one<EmailRow>("SELECT * FROM emails WHERE id = ?", id);
}

export async function sendEmail(ctx: SendContext, input: SendInput): Promise<{ id: string }> {
  if (ctx.idempotencyKey) {
    const existing = one<{ id: string }>("SELECT id FROM emails WHERE user_id = ? AND idempotency_key = ?", ctx.user.id, ctx.idempotencyKey);
    if (existing) return existing;
  }

  let subject = input.subject;
  let html = input.html;
  let text = input.text;
  let from = input.from;
  let replyTo = list(input.reply_to ?? input.replyTo);
  let templateId: string | null = null;

  if (input.template) {
    const ref = typeof input.template === "string" ? input.template : (input.template.id ?? input.template.alias);
    if (!ref) throw new ApiError(422, "validation_error", "`template` needs an `id` or `alias`.");
    const template = findTemplate(ctx.user.id, ref);
    if (!template) throw new ApiError(404, "not_found", `Template ${ref} not found.`);
    const variables = { ...(input.variables ?? {}), ...(typeof input.template === "object" ? (input.template.variables ?? {}) : {}) };
    try {
      subject ??= render(template.subject, variables, { html: false });
      html ??= render(template.html, variables, { html: true });
      text ??= template.text ? render(template.text, variables, { html: false }) : undefined;
    } catch (error) {
      if (error instanceof TemplateError) throw new ApiError(422, "template_error", error.message);
      throw error;
    }
    from ??= template.from_address ?? undefined;
    if (!replyTo.length && template.reply_to) replyTo = [template.reply_to];
    templateId = template.id;
  }

  if (!from) throw new ApiError(422, "missing_required_field", "Missing `from` field.");
  if (!subject) throw new ApiError(422, "missing_required_field", "Missing `subject` field.");
  if (!html && !text) throw new ApiError(422, "missing_required_field", "Provide `html`, `text` or a `template`.");
  if (/[\r\n]/.test(subject)) throw new ApiError(422, "validation_error", "`subject` cannot contain line breaks.");

  const to = list(input.to);
  const cc = list(input.cc);
  const bcc = list(input.bcc);
  if (!to.length) throw new ApiError(422, "missing_required_field", "Missing `to` field.");
  checkAddresses("from", [from]);
  checkAddresses("to", to);
  checkAddresses("cc", cc);
  checkAddresses("bcc", bcc);
  checkAddresses("reply_to", replyTo);
  if (to.length + cc.length + bcc.length > config.maxRecipients) {
    throw new ApiError(422, "validation_error", `Too many recipients (max ${config.maxRecipients}).`);
  }

  const domain = domainForAddress(ctx.user, from);
  if (!domain) {
    throw new ApiError(403, "invalid_from_address", `The domain ${domainOf(from)} is not added to your account.`);
  }
  if (ctx.apiKey?.domain_id && ctx.apiKey.domain_id !== domain.id) {
    throw new ApiError(403, "invalid_from_address", `This API key can only send from its own domain.`);
  }
  if (domain.status !== "verified" && !config.allowUnverified) {
    throw new ApiError(403, "domain_not_verified", `The domain ${domain.name} is not verified yet. Add the DNS records and verify it.`);
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (!/^[A-Za-z0-9-]+$/.test(key) || /[\r\n]/.test(String(value))) throw new ApiError(422, "validation_error", `Invalid header ${key}`);
    if (/^(from|to|cc|bcc|subject|message-id|date|content-type|mime-version)$/i.test(key)) continue;
    headers[key] = String(value);
  }
  const tags = (input.tags ?? []).map((tag) => ({ name: String(tag.name), value: String(tag.value) }));
  for (const tag of tags) {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(tag.name) || !/^[A-Za-z0-9_-]{0,256}$/.test(tag.value)) {
      throw new ApiError(422, "validation_error", "Tag names and values may only contain letters, numbers, _ and -.");
    }
  }

  checkLimit(ctx.user, 1);
  const attachments = await loadAttachments(input.attachments);
  const scheduledAt = parseSchedule(input.scheduled_at ?? input.scheduledAt);

  const id = uuid();
  const now = Date.now();
  const messageId = `<${id}@${domain.name}>`;
  const finalText = text ?? (html ? htmlToText(html) : null);
  run(
    `INSERT INTO emails (id, user_id, api_key_id, domain_id, source, from_address, to_addresses, cc, bcc, reply_to, subject, html, text,
      template_id, tags, status, message_id, idempotency_key, scheduled_at, attachments, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    ctx.user.id,
    ctx.apiKey?.id ?? null,
    domain.id,
    ctx.source,
    from,
    JSON.stringify(to),
    JSON.stringify(cc),
    JSON.stringify(bcc),
    JSON.stringify(replyTo),
    subject,
    html ?? null,
    finalText,
    templateId,
    JSON.stringify(tags),
    scheduledAt ? "scheduled" : "queued",
    messageId,
    ctx.idempotencyKey ?? null,
    scheduledAt,
    scheduledAt ? serializeAttachments(attachments) : null,
    now,
    now,
  );
  if (Object.keys(headers).length) run("INSERT INTO kv (key, value) VALUES (?, ?)", `headers:${id}`, JSON.stringify(headers));

  if (scheduledAt) {
    addEvent(id, "scheduled", null, new Date(scheduledAt).toISOString());
    return { id };
  }
  await deliver(getEmail(id)!, attachments, headers);
  return { id };
}

async function deliver(row: EmailRow, attachments: Attachment[], headers: Record<string, string>): Promise<void> {
  const tagHeader = json<{ name: string; value: string }[]>(row.tags, [])
    .map((t) => `${t.name}=${t.value}`)
    .join("; ");
  try {
    const result = await submit({
      from: row.from_address,
      to: json(row.to_addresses, []),
      cc: json(row.cc, []),
      bcc: json(row.bcc, []),
      replyTo: json(row.reply_to, []),
      subject: row.subject,
      html: row.html,
      text: row.text,
      messageId: row.message_id!,
      attachments,
      headers: { ...headers, "X-Nyx-Send-Id": row.id, ...(tagHeader ? { "X-Nyx-Send-Tags": tagHeader } : {}) },
    });
    run("UPDATE emails SET status = 'sent', queue_id = ?, attachments = NULL, updated_at = ? WHERE id = ?", result.queueId, Date.now(), row.id);
    addEvent(row.id, "sent", null, result.response);
    for (const rejected of result.rejected) addEvent(row.id, "bounced", rejected, "Rejected by the mail server");
    emit(row.user_id, "email.sent", eventData(row));
  } catch (error) {
    const message = error instanceof SubmitError ? error.message : (error as Error).message;
    run("UPDATE emails SET status = 'failed', error = ?, attachments = NULL, updated_at = ? WHERE id = ?", message, Date.now(), row.id);
    addEvent(row.id, "failed", null, message);
    emit(row.user_id, "email.failed", eventData(row, { error: message }));
    if (!(error instanceof SubmitError)) throw error;
    throw new ApiError(error.permanent ? 422 : 503, "send_failed", message);
  } finally {
    run("DELETE FROM kv WHERE key = ?", `headers:${row.id}`);
  }
}

let sweeping = false;

export async function sendDueScheduled(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const due = all<EmailRow>("SELECT * FROM emails WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 50", Date.now());
    for (const row of due) {
      const claimed = run("UPDATE emails SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'scheduled'", Date.now(), row.id);
      if (!claimed.changes) continue;
      const headers = json<Record<string, string>>(one<{ value: string }>("SELECT value FROM kv WHERE key = ?", `headers:${row.id}`)?.value, {});
      await deliver({ ...row, status: "queued" }, deserializeAttachments(row.attachments), headers).catch(() => undefined);
    }
  } finally {
    sweeping = false;
  }
}

export function cancelScheduled(userId: string, id: string): boolean {
  const changed = run("UPDATE emails SET status = 'canceled', attachments = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'scheduled'", Date.now(), id, userId);
  if (changed.changes) addEvent(id, "canceled", null, null);
  return changed.changes > 0;
}

export function reschedule(userId: string, id: string, when: string): boolean {
  const at = parseSchedule(when) ?? Date.now();
  const changed = run("UPDATE emails SET scheduled_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'scheduled'", at, Date.now(), id, userId);
  if (changed.changes) addEvent(id, "scheduled", null, new Date(at).toISOString());
  return changed.changes > 0;
}

type RecipientState = "delivered" | "delayed" | "bounced";

function recipientStates(emailId: string): Map<string, RecipientState> {
  const states = new Map<string, RecipientState>();
  for (const event of all<{ type: string; recipient: string | null }>("SELECT type, recipient FROM email_events WHERE email_id = ? ORDER BY id", emailId)) {
    if (!event.recipient) continue;
    const key = event.recipient.toLowerCase();
    if (event.type === "delivered") states.set(key, "delivered");
    else if (event.type === "bounced") states.set(key, "bounced");
    else if (event.type === "delivery_delayed" && states.get(key) !== "delivered" && states.get(key) !== "bounced") states.set(key, "delayed");
  }
  return states;
}

function overallStatus(row: EmailRow): EmailStatus {
  const recipients = [...json<string[]>(row.to_addresses, []), ...json<string[]>(row.cc, []), ...json<string[]>(row.bcc, [])].map((r) => addressOnly(r).toLowerCase());
  const states = recipientStates(row.id);
  const values = recipients.map((r) => states.get(r));
  if (values.some((v) => v === "bounced")) return "bounced";
  if (values.every((v) => v === "delivered")) return "delivered";
  if (values.some((v) => v === "delayed")) return "delivery_delayed";
  return row.status === "queued" ? "queued" : "sent";
}

export function recordDelivery(queueId: string, type: "delivered" | "delivery_delayed" | "bounced", recipient: string | null, detail: string | null): boolean {
  const row = one<EmailRow>("SELECT * FROM emails WHERE queue_id = ?", queueId);
  if (!row) return false;
  const recipients = recipient
    ? [recipient]
    : [...json<string[]>(row.to_addresses, []), ...json<string[]>(row.cc, []), ...json<string[]>(row.bcc, [])].map(addressOnly);
  for (const r of recipients) addEvent(row.id, type, r, detail);
  const next = overallStatus(row);
  if (next !== row.status) {
    run("UPDATE emails SET status = ?, updated_at = ? WHERE id = ?", next, Date.now(), row.id);
    const webhook = next === "delivered" ? "email.delivered" : next === "bounced" ? "email.bounced" : next === "delivery_delayed" ? "email.delivery_delayed" : null;
    if (webhook) emit(row.user_id, webhook, eventData(row, recipient ? { recipient, detail } : { detail }));
  }
  return true;
}

export function pruneLogs(): void {
  const cutoff = Date.now() - config.logRetentionDays * 86_400_000;
  run("DELETE FROM emails WHERE created_at < ? AND status NOT IN ('scheduled')", cutoff);
  run("DELETE FROM inbound WHERE created_at < ?", cutoff);
  run("DELETE FROM webhook_deliveries WHERE created_at < ?", cutoff);
  run("DELETE FROM sessions WHERE expires_at < ?", Date.now());
}

export interface RawSend {
  envelopeFrom: string;
  recipients: string[];
  raw: Buffer;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  html: string | null;
  text: string | null;
  messageId: string | null;
}

export async function sendRaw(ctx: SendContext, input: RawSend): Promise<{ id: string }> {
  checkAddresses("from", [input.envelopeFrom]);
  checkAddresses("to", input.recipients);
  if (input.recipients.length > config.maxRecipients) throw new ApiError(422, "validation_error", `Too many recipients (max ${config.maxRecipients}).`);
  const domain = domainForAddress(ctx.user, input.envelopeFrom);
  const headerDomain = input.from ? domainForAddress(ctx.user, input.from) : domain;
  if (!domain || !headerDomain) throw new ApiError(403, "invalid_from_address", `The domain ${domainOf(input.envelopeFrom)} is not added to your account.`);
  if (ctx.apiKey?.domain_id && (ctx.apiKey.domain_id !== domain.id || ctx.apiKey.domain_id !== headerDomain.id)) {
    throw new ApiError(403, "invalid_from_address", "This API key can only send from its own domain.");
  }
  if (domain.status !== "verified" && !config.allowUnverified) throw new ApiError(403, "domain_not_verified", `The domain ${domain.name} is not verified yet.`);
  checkLimit(ctx.user, 1);

  const id = uuid();
  const now = Date.now();
  const listed = new Set([...input.to, ...input.cc].map((a) => addressOnly(a).toLowerCase()));
  const bcc = input.recipients.filter((r) => !listed.has(r.toLowerCase()));
  run(
    `INSERT INTO emails (id, user_id, api_key_id, domain_id, source, from_address, to_addresses, cc, bcc, subject, html, text, status, message_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'smtp', ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
    id,
    ctx.user.id,
    ctx.apiKey?.id ?? null,
    domain.id,
    input.from || input.envelopeFrom,
    JSON.stringify(input.to.length ? input.to : input.recipients),
    JSON.stringify(input.cc),
    JSON.stringify(bcc),
    input.subject,
    input.html,
    input.text,
    input.messageId,
    now,
    now,
  );
  const row = getEmail(id)!;
  try {
    const result = await submitRaw({ from: input.envelopeFrom, to: input.recipients }, Buffer.concat([Buffer.from(`X-Nyx-Send-Id: ${id}\r\n`), input.raw]));
    run("UPDATE emails SET status = 'sent', queue_id = ?, updated_at = ? WHERE id = ?", result.queueId, Date.now(), id);
    addEvent(id, "sent", null, result.response);
    emit(row.user_id, "email.sent", eventData(row));
  } catch (error) {
    const message = (error as Error).message;
    run("UPDATE emails SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", message, Date.now(), id);
    addEvent(id, "failed", null, message);
    emit(row.user_id, "email.failed", eventData(row, { error: message }));
    throw new ApiError(error instanceof SubmitError && error.permanent ? 422 : 503, "send_failed", message);
  }
  return { id };
}
