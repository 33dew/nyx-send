import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createUser, endSession, endUserSessions, getUser, login, requireAdmin, requireSession, startSession, type PanelEnv, type User } from "../auth.ts";
import { config } from "../config.ts";
import { toPolish } from "../i18n.ts";
import { hashPassword, newId, newWebhookSecret } from "../crypto.ts";
import { all, json, one, run } from "../db.ts";
import type { DnsReport } from "../dns.ts";
import { addDomain, domainFor, publicDomain, removeDomain, verifyDomain, visibleDomains, type DomainRow } from "../domains.ts";
import { ApiError, cancelScheduled, getEmail, publicEmail, sendEmail, type EmailRow, type SendInput, type TemplateRow } from "../emails.ts";
import { createForward, deleteForward, forwardStored, publicForward, updateForward, type ForwardRow } from "../inbound.ts";
import { createMailbox, deleteMailbox, mailboxesOf, publicMailbox, resetPassword, updateMailbox, usageFor, type MailboxRow } from "../mailboxes.ts";
import { render, TemplateError } from "../templates.ts";
import { createTemplate, deleteTemplate, installStarters, publicTemplate, sampleVariables, templateFor, updateTemplate, type TemplateInput } from "../templateStore.ts";
import { sendTest, WEBHOOK_EVENTS } from "../webhooks.ts";
import { apiError, createKey } from "./api.ts";

export const panel = new Hono<PanelEnv>();

panel.onError((error, c) => apiError(c, error, toPolish));

panel.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("Origin");
    const host = c.req.header("X-Forwarded-Host") ?? c.req.header("Host");
    if (origin && origin !== new URL(config.publicUrl).origin && new URL(origin).host !== host) {
      return c.json({ error: "bad_origin" }, 403);
    }
  }
  await next();
});

async function body<T>(c: Context): Promise<T> {
  const text = await c.req.text();
  return (text ? JSON.parse(text) : {}) as T;
}

const attempts = new Map<string, { count: number; until: number }>();

function clientIp(c: Context): string {
  if (config.trustProxy) return c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress ?? "unknown";
}

panel.post("/auth/login", bodyLimit({ maxSize: 4096 }), async (c) => {
  const ip = clientIp(c);
  const state = attempts.get(ip);
  if (state && state.count >= 8 && state.until > Date.now()) {
    return c.json({ error: "too_many_attempts", message: "Za dużo prób. Spróbuj za kilka minut." }, 429);
  }
  const input = await body<{ email?: string; password?: string }>(c);
  const user = input.email && input.password ? await login(input.email, input.password) : null;
  if (!user) {
    const next = state && state.until > Date.now() ? state.count + 1 : 1;
    attempts.set(ip, { count: next, until: Date.now() + 10 * 60_000 });
    return c.json({ error: "invalid_credentials", message: "Nieprawidłowy e-mail lub hasło." }, 401);
  }
  attempts.delete(ip);
  startSession(c, user.id);
  return c.json({ user });
});

panel.post("/auth/logout", (c) => {
  endSession(c);
  return c.json({ ok: true });
});

panel.use("*", requireSession);

panel.get("/me", (c) =>
  c.json({
    user: c.get("user"),
    server: {
      mailHost: config.mailHost,
      apiBase: `${config.publicUrl}/v1`,
      smtp: config.smtpPort ? { host: config.smtpPublicHost, port: config.smtpPort } : null,
      nyxMailUrl: config.nyxMailUrl || null,
      allowUnverified: config.allowUnverified,
    },
  }),
);

panel.post("/me/password", async (c) => {
  const input = await body<{ current?: string; next?: string }>(c);
  const user = c.get("user");
  if (!input.current || !(await login(user.email, input.current))) throw new ApiError(422, "validation_error", "Obecne hasło jest nieprawidłowe.");
  if (!input.next || input.next.length < 10) throw new ApiError(422, "validation_error", "Nowe hasło musi mieć co najmniej 10 znaków.");
  run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(input.next), user.id);
  return c.json({ ok: true });
});

function scope(user: User, alias = "e"): { where: string; params: string[] } {
  return user.role === "admin" ? { where: "1 = 1", params: [] } : { where: `${alias}.user_id = ?`, params: [user.id] };
}

panel.get("/overview", (c) => {
  const user = c.get("user");
  const s = scope(user);
  const since = Date.now() - 30 * 86_400_000;
  const counts = all<{ status: string; n: number }>(`SELECT status, COUNT(*) AS n FROM emails e WHERE ${s.where} AND created_at >= ? GROUP BY status`, ...s.params, since);
  const days = all<{ day: string; status: string; n: number }>(
    `SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, status, COUNT(*) AS n FROM emails e
     WHERE ${s.where} AND created_at >= ? GROUP BY day, status ORDER BY day`,
    ...s.params,
    Date.now() - 14 * 86_400_000,
  );
  const recent = all<EmailRow>(`SELECT * FROM emails e WHERE ${s.where} ORDER BY created_at DESC LIMIT 8`, ...s.params);
  const domains = visibleDomains(user);
  const forwarded = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM inbound i JOIN domains d ON d.id = i.domain_id WHERE ${user.role === "admin" ? "1 = 1" : "d.user_id = ?"} AND i.created_at >= ? AND i.status = 'forwarded'`,
    ...(user.role === "admin" ? [] : [user.id]),
    since,
  )!.n;
  return c.json({
    counts: Object.fromEntries(counts.map((r) => [r.status, r.n])),
    days,
    recent: recent.map(publicEmail),
    domains: { total: domains.length, verified: domains.filter((d) => d.status === "verified").length },
    forwarded,
    limit: user.monthly_limit,
  });
});

panel.get("/emails", (c) => {
  const user = c.get("user");
  const s = scope(user);
  const where = [s.where];
  const params: (string | number)[] = [...s.params];
  const status = c.req.query("status");
  if (status) {
    where.push("e.status = ?");
    params.push(status);
  }
  const domain = c.req.query("domain");
  if (domain) {
    where.push("e.domain_id = ?");
    params.push(domain);
  }
  const q = c.req.query("q")?.trim();
  if (q) {
    where.push("(e.subject LIKE ? OR e.to_addresses LIKE ? OR e.from_address LIKE ? OR e.id = ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, q);
  }
  const before = Number(c.req.query("before") ?? 0);
  if (before) {
    where.push("e.created_at < ?");
    params.push(before);
  }
  const rows = all<EmailRow & { domain_name: string | null; key_name: string | null }>(
    `SELECT e.*, d.name AS domain_name, k.name AS key_name FROM emails e
     LEFT JOIN domains d ON d.id = e.domain_id LEFT JOIN api_keys k ON k.id = e.api_key_id
     WHERE ${where.join(" AND ")} ORDER BY e.created_at DESC LIMIT 51`,
    ...params,
  );
  return c.json({
    data: rows.slice(0, 50).map((r) => ({ ...publicEmail(r), html: undefined, text: undefined, source: r.source, domain: r.domain_name, api_key: r.key_name, error: r.error, created_ms: r.created_at })),
    has_more: rows.length > 50,
  });
});

function visibleEmail(user: User, id: string): EmailRow {
  const row = getEmail(id);
  if (!row || (user.role !== "admin" && row.user_id !== user.id)) throw new ApiError(404, "not_found", "Nie znaleziono wiadomości.");
  return row;
}

panel.get("/emails/:id", (c) => {
  const row = visibleEmail(c.get("user"), c.req.param("id"));
  const events = all<{ type: string; recipient: string | null; detail: string | null; created_at: number }>(
    "SELECT type, recipient, detail, created_at FROM email_events WHERE email_id = ? ORDER BY id",
    row.id,
  );
  const key = row.api_key_id ? one<{ name: string }>("SELECT name FROM api_keys WHERE id = ?", row.api_key_id) : undefined;
  const template = row.template_id ? one<{ name: string; alias: string }>("SELECT name, alias FROM templates WHERE id = ?", row.template_id) : undefined;
  return c.json({
    ...publicEmail(row),
    source: row.source,
    error: row.error,
    message_id: row.message_id,
    api_key: key?.name ?? null,
    template: template ?? null,
    events: events.map((e) => ({ ...e, created_at: new Date(e.created_at).toISOString() })),
  });
});

panel.post("/emails/:id/cancel", (c) => {
  const row = visibleEmail(c.get("user"), c.req.param("id"));
  if (!cancelScheduled(row.user_id, row.id)) throw new ApiError(422, "validation_error", "Można anulować tylko zaplanowane wiadomości.");
  return c.json({ ok: true });
});

panel.post("/emails/send", bodyLimit({ maxSize: 45 * 1024 * 1024 }), async (c) => {
  const input = await body<SendInput>(c);
  return c.json(await sendEmail({ user: c.get("user"), source: "panel" }, input));
});

function domainDetail(row: DomainRow) {
  const forwards = all<ForwardRow>("SELECT * FROM forwards WHERE domain_id = ? ORDER BY local_part = '*', local_part", row.id);
  const mailboxCount = one<{ n: number }>("SELECT COUNT(*) AS n FROM mailboxes WHERE domain_id = ?", row.id)!.n;
  const owner = getUser(row.user_id);
  return {
    ...publicDomain(row),
    owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
    adopted: !!row.adopted,
    forwards: forwards.map((f) => publicForward(f, row.name)),
    mailbox_count: mailboxCount,
    all_records: json<DnsReport | null>(row.dns_report, null)?.records ?? [],
  };
}

panel.get("/domains", (c) => c.json({ data: visibleDomains(c.get("user")).map(domainDetail) }));

panel.post("/domains", async (c) => {
  const input = await body<{ name?: string; user_id?: string }>(c);
  if (!input.name) throw new ApiError(422, "missing_required_field", "Podaj nazwę domeny.");
  return c.json(domainDetail(await addDomain(c.get("user"), input.name, input.user_id)), 201);
});

panel.get("/domains/:id", (c) => c.json(domainDetail(domainFor(c.get("user"), c.req.param("id")))));

panel.post("/domains/:id/verify", async (c) => {
  const row = domainFor(c.get("user"), c.req.param("id"));
  await verifyDomain(row);
  return c.json(domainDetail(domainFor(c.get("user"), row.id)));
});

panel.patch("/domains/:id", requireAdmin, async (c) => {
  const row = domainFor(c.get("user"), c.req.param("id"));
  const input = await body<{ user_id?: string }>(c);
  if (input.user_id) {
    if (!getUser(input.user_id)) throw new ApiError(404, "not_found", "Nie ma takiego użytkownika.");
    run("UPDATE domains SET user_id = ? WHERE id = ?", input.user_id, row.id);
  }
  return c.json(domainDetail(domainFor(c.get("user"), row.id)));
});

panel.delete("/domains/:id", async (c) => {
  await removeDomain(domainFor(c.get("user"), c.req.param("id")));
  return c.json({ ok: true });
});

panel.post("/domains/:id/forwards", async (c) => {
  const domain = domainFor(c.get("user"), c.req.param("id"));
  const input = await body<{ local_part?: string; destinations?: string[] }>(c);
  const row = await createForward(domain, input.local_part ?? "", input.destinations ?? []);
  return c.json(publicForward(row, domain.name), 201);
});

function visibleForward(user: User, id: string): { row: ForwardRow; domain: DomainRow } {
  const row = one<ForwardRow>("SELECT * FROM forwards WHERE id = ?", id);
  if (!row) throw new ApiError(404, "not_found", "Nie znaleziono przekierowania.");
  return { row, domain: domainFor(user, row.domain_id) };
}

panel.patch("/forwards/:id", async (c) => {
  const { row, domain } = visibleForward(c.get("user"), c.req.param("id"));
  const input = await body<{ destinations?: string[]; enabled?: boolean }>(c);
  return c.json(publicForward(await updateForward(row, domain, input), domain.name));
});

panel.delete("/forwards/:id", async (c) => {
  const { row } = visibleForward(c.get("user"), c.req.param("id"));
  await deleteForward(row);
  return c.json({ ok: true });
});

panel.get("/inbound", (c) => {
  const user = c.get("user");
  const domain = c.req.query("domain");
  const where = [user.role === "admin" ? "1 = 1" : "d.user_id = ?"];
  const params: string[] = user.role === "admin" ? [] : [user.id];
  if (domain) {
    where.push("i.domain_id = ?");
    params.push(domain);
  }
  const rows = all<{ id: string; recipient: string; sender: string; subject: string; destinations: string; status: string; spam: number; error: string | null; blob_id: string | null; created_at: number; domain_name: string | null }>(
    `SELECT i.*, d.name AS domain_name FROM inbound i LEFT JOIN domains d ON d.id = i.domain_id
     WHERE ${where.join(" AND ")} ORDER BY i.created_at DESC LIMIT 100`,
    ...params,
  );
  return c.json({
    data: rows.map((r) => ({
      id: r.id,
      recipient: r.recipient,
      sender: r.sender,
      subject: r.subject,
      destinations: json<string[]>(r.destinations, []),
      status: r.status,
      spam: !!r.spam,
      error: r.error,
      can_release: !!r.blob_id && (r.status === "held" || r.status === "failed"),
      domain: r.domain_name,
      created_at: new Date(r.created_at).toISOString(),
    })),
  });
});

panel.post("/inbound/:id/release", async (c) => {
  const row = one<{ id: string; domain_id: string | null }>("SELECT id, domain_id FROM inbound WHERE id = ?", c.req.param("id"));
  if (!row?.domain_id) throw new ApiError(404, "not_found", "Nie znaleziono wiadomości.");
  domainFor(c.get("user"), row.domain_id);
  await forwardStored(row.id);
  return c.json({ ok: true });
});

panel.get("/domains/:id/mailboxes", async (c) => {
  const domain = domainFor(c.get("user"), c.req.param("id"));
  const rows = mailboxesOf([domain.id]);
  const usage = await usageFor(rows);
  return c.json({ data: rows.map((r) => publicMailbox(r, domain.name, usage.get(r.stalwart_id))) });
});

panel.get("/mailboxes", async (c) => {
  const domains = visibleDomains(c.get("user"));
  const names = new Map(domains.map((d) => [d.id, d.name]));
  const rows = mailboxesOf(domains.map((d) => d.id));
  const usage = await usageFor(rows);
  return c.json({ data: rows.map((r) => publicMailbox(r, names.get(r.domain_id)!, usage.get(r.stalwart_id))) });
});

panel.post("/domains/:id/mailboxes", async (c) => {
  const domain = domainFor(c.get("user"), c.req.param("id"));
  const input = await body<{ local_part?: string; name?: string; quota?: number | null; password?: string }>(c);
  return c.json(await createMailbox(domain, { local_part: input.local_part ?? "", name: input.name, quota: input.quota, password: input.password }), 201);
});

function visibleMailbox(user: User, id: string): { row: MailboxRow; domain: DomainRow } {
  const row = one<MailboxRow>("SELECT * FROM mailboxes WHERE id = ?", id);
  if (!row) throw new ApiError(404, "not_found", "Nie znaleziono skrzynki.");
  return { row, domain: domainFor(user, row.domain_id) };
}

panel.patch("/mailboxes/:id", async (c) => {
  const { row } = visibleMailbox(c.get("user"), c.req.param("id"));
  await updateMailbox(row, await body<{ name?: string; quota?: number | null }>(c));
  return c.json({ ok: true });
});

panel.post("/mailboxes/:id/password", async (c) => {
  const { row } = visibleMailbox(c.get("user"), c.req.param("id"));
  const input = await body<{ password?: string }>(c);
  return c.json({ password: await resetPassword(row, input.password) });
});

panel.delete("/mailboxes/:id", async (c) => {
  const { row } = visibleMailbox(c.get("user"), c.req.param("id"));
  await deleteMailbox(row);
  return c.json({ ok: true });
});

panel.get("/templates", (c) => {
  const rows = all<TemplateRow>("SELECT * FROM templates WHERE user_id = ? ORDER BY updated_at DESC", c.get("user").id);
  return c.json({ data: rows.map(publicTemplate) });
});

panel.post("/templates", async (c) => c.json(publicTemplate(createTemplate(c.get("user").id, await body<TemplateInput>(c))), 201));

panel.post("/templates/starters", async (c) => {
  const input = await body<{ name?: string; url?: string; color?: string }>(c);
  const color = /^#[0-9a-f]{6}$/i.test(input.color ?? "") ? input.color! : "#5B43D6";
  const url = /^https?:\/\//.test(input.url ?? "") ? input.url! : "https://example.com";
  const name = (input.name ?? "").trim() || "Twoja firma";
  return c.json({ added: installStarters(c.get("user").id, { name, url, color }) });
});

panel.post("/templates/preview", bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
  const input = await body<{ subject?: string; html?: string; text?: string; variables?: Record<string, unknown> }>(c);
  const vars = input.variables ?? {};
  const out = { subject: "", html: "", text: null as string | null, error: null as string | null };
  for (const [field, source, html] of [["subject", input.subject ?? "", false], ["html", input.html ?? "", true], ["text", input.text ?? "", false]] as const) {
    try {
      const value = source ? render(source, vars, { html }) : "";
      if (field === "text") out.text = source ? value : null;
      else out[field] = value;
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      out.error ??= toPolish(`${field}: ${error.message}`);
    }
  }
  return c.json(out);
});

panel.get("/templates/:id", (c) => {
  const row = templateFor(c.get("user").id, c.req.param("id"));
  return c.json({ ...publicTemplate(row), samples: sampleVariables(row) });
});

panel.patch("/templates/:id", async (c) => {
  const row = templateFor(c.get("user").id, c.req.param("id"));
  return c.json(publicTemplate(updateTemplate(row, await body<TemplateInput>(c))));
});

panel.delete("/templates/:id", (c) => {
  deleteTemplate(templateFor(c.get("user").id, c.req.param("id")));
  return c.json({ ok: true });
});

panel.post("/templates/:id/test", async (c) => {
  const row = templateFor(c.get("user").id, c.req.param("id"));
  const input = await body<{ to?: string; from?: string; variables?: Record<string, unknown> }>(c);
  const result = await sendEmail(
    { user: c.get("user"), source: "test" },
    { to: input.to, from: input.from || undefined, template: { id: row.id, variables: { ...sampleVariables(row), ...(input.variables ?? {}) } } },
  );
  return c.json(result);
});

panel.get("/api-keys", (c) => {
  const rows = all<{ id: string; name: string; prefix: string; permission: string; domain_id: string | null; domain_name: string | null; last_used_at: number | null; created_at: number }>(
    `SELECT k.id, k.name, k.prefix, k.permission, k.domain_id, d.name AS domain_name, k.last_used_at, k.created_at
     FROM api_keys k LEFT JOIN domains d ON d.id = k.domain_id WHERE k.user_id = ? ORDER BY k.created_at DESC`,
    c.get("user").id,
  );
  return c.json({ data: rows });
});

panel.post("/api-keys", async (c) => {
  const input = await body<{ name?: string; permission?: string; domain_id?: string | null }>(c);
  return c.json(createKey(c.get("user").id, c.get("user").role === "admin", input), 201);
});

panel.delete("/api-keys/:id", (c) => {
  const result = run("DELETE FROM api_keys WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user").id);
  if (!result.changes) throw new ApiError(404, "not_found", "Nie znaleziono klucza.");
  return c.json({ ok: true });
});

panel.get("/webhooks", (c) => {
  const rows = all<{ id: string; url: string; secret: string; events: string; enabled: number; created_at: number }>(
    "SELECT * FROM webhooks WHERE user_id = ? ORDER BY created_at DESC",
    c.get("user").id,
  );
  const stats = all<{ webhook_id: string; status: string; n: number }>(
    `SELECT webhook_id, status, COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id IN (SELECT id FROM webhooks WHERE user_id = ?) AND created_at > ? GROUP BY webhook_id, status`,
    c.get("user").id,
    Date.now() - 7 * 86_400_000,
  );
  return c.json({
    events: WEBHOOK_EVENTS,
    data: rows.map((r) => ({
      id: r.id,
      url: r.url,
      secret: r.secret,
      events: json<string[]>(r.events, []),
      enabled: !!r.enabled,
      created_at: new Date(r.created_at).toISOString(),
      stats: Object.fromEntries(stats.filter((s) => s.webhook_id === r.id).map((s) => [s.status, s.n])),
    })),
  });
});

function checkUrl(url: string | undefined): string {
  const value = (url ?? "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(value)) throw new ApiError(422, "validation_error", "Podaj poprawny adres URL.");
  if (config.isProduction && !value.startsWith("https://")) throw new ApiError(422, "validation_error", "Webhook musi używać HTTPS.");
  return value;
}

function checkEvents(events: string[] | undefined): string[] {
  const list = (events ?? []).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e));
  return [...new Set(list)];
}

panel.post("/webhooks", async (c) => {
  const input = await body<{ url?: string; events?: string[] }>(c);
  const id = newId("wh_");
  run(
    "INSERT INTO webhooks (id, user_id, url, secret, events, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
    id,
    c.get("user").id,
    checkUrl(input.url),
    newWebhookSecret(),
    JSON.stringify(checkEvents(input.events)),
    Date.now(),
  );
  return c.json({ id }, 201);
});

function ownWebhook(c: Context<PanelEnv>): string {
  const row = one<{ id: string }>("SELECT id FROM webhooks WHERE id = ? AND user_id = ?", c.req.param("id") ?? "", c.get("user").id);
  if (!row) throw new ApiError(404, "not_found", "Nie znaleziono webhooka.");
  return row.id;
}

panel.patch("/webhooks/:id", async (c) => {
  const id = ownWebhook(c);
  const input = await body<{ url?: string; events?: string[]; enabled?: boolean }>(c);
  if (input.url !== undefined) run("UPDATE webhooks SET url = ? WHERE id = ?", checkUrl(input.url), id);
  if (input.events !== undefined) run("UPDATE webhooks SET events = ? WHERE id = ?", JSON.stringify(checkEvents(input.events)), id);
  if (input.enabled !== undefined) run("UPDATE webhooks SET enabled = ? WHERE id = ?", input.enabled ? 1 : 0, id);
  return c.json({ ok: true });
});

panel.delete("/webhooks/:id", (c) => {
  run("DELETE FROM webhooks WHERE id = ?", ownWebhook(c));
  return c.json({ ok: true });
});

panel.post("/webhooks/:id/test", async (c) => c.json(await sendTest(ownWebhook(c))));

panel.get("/webhooks/:id/deliveries", (c) => {
  const rows = all<{ id: string; event: string; payload: string; attempts: number; status: string; response_code: number | null; next_attempt_at: number | null; created_at: number }>(
    "SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 50",
    ownWebhook(c),
  );
  return c.json({
    data: rows.map((r) => ({
      ...r,
      payload: json(r.payload, {}),
      created_at: new Date(r.created_at).toISOString(),
      next_attempt_at: r.next_attempt_at ? new Date(r.next_attempt_at).toISOString() : null,
    })),
  });
});

panel.post("/webhooks/:id/deliveries/:delivery/retry", (c) => {
  const id = ownWebhook(c);
  run("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ? AND webhook_id = ?", Date.now(), c.req.param("delivery"), id);
  return c.json({ ok: true });
});

panel.get("/users", requireAdmin, (c) => {
  const rows = all<User & { domains: number; sent: number }>(
    `SELECT u.id, u.email, u.name, u.role, u.monthly_limit, u.disabled, u.created_at,
       (SELECT COUNT(*) FROM domains d WHERE d.user_id = u.id) AS domains,
       (SELECT COUNT(*) FROM emails e WHERE e.user_id = u.id AND e.created_at >= ?) AS sent
     FROM users u ORDER BY u.role, u.name`,
    Date.now() - 30 * 86_400_000,
  );
  return c.json({ data: rows });
});

panel.post("/users", requireAdmin, async (c) => {
  const input = await body<{ email?: string; name?: string; password?: string; role?: string; monthly_limit?: number | null }>(c);
  if (!input.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new ApiError(422, "validation_error", "Podaj poprawny e-mail.");
  if (!input.name?.trim()) throw new ApiError(422, "validation_error", "Podaj nazwę.");
  if (!input.password || input.password.length < 10) throw new ApiError(422, "validation_error", "Hasło musi mieć co najmniej 10 znaków.");
  if (one("SELECT id FROM users WHERE email = ?", input.email.trim().toLowerCase())) throw new ApiError(409, "already_exists", "Taki użytkownik już istnieje.");
  const user = await createUser({
    email: input.email,
    name: input.name,
    password: input.password,
    role: input.role === "admin" ? "admin" : "client",
    monthlyLimit: input.monthly_limit ?? null,
  });
  return c.json(user, 201);
});

panel.patch("/users/:id", requireAdmin, async (c) => {
  const target = getUser(c.req.param("id"));
  if (!target) throw new ApiError(404, "not_found", "Nie ma takiego użytkownika.");
  const input = await body<{ name?: string; monthly_limit?: number | null; disabled?: boolean; password?: string; role?: string }>(c);
  const self = target.id === c.get("user").id;
  if (input.name?.trim()) run("UPDATE users SET name = ? WHERE id = ?", input.name.trim(), target.id);
  if (input.monthly_limit !== undefined) run("UPDATE users SET monthly_limit = ? WHERE id = ?", input.monthly_limit || null, target.id);
  if (input.disabled !== undefined && !self) {
    run("UPDATE users SET disabled = ? WHERE id = ?", input.disabled ? 1 : 0, target.id);
    if (input.disabled) endUserSessions(target.id);
  }
  if (input.role && !self) run("UPDATE users SET role = ? WHERE id = ?", input.role === "admin" ? "admin" : "client", target.id);
  if (input.password) {
    if (input.password.length < 10) throw new ApiError(422, "validation_error", "Hasło musi mieć co najmniej 10 znaków.");
    run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(input.password), target.id);
    if (!self) endUserSessions(target.id);
  }
  return c.json(getUser(target.id));
});

panel.delete("/users/:id", requireAdmin, async (c) => {
  const target = getUser(c.req.param("id"));
  if (!target) throw new ApiError(404, "not_found", "Nie ma takiego użytkownika.");
  if (target.id === c.get("user").id) throw new ApiError(422, "validation_error", "Nie możesz usunąć własnego konta.");
  for (const domain of all<DomainRow>("SELECT * FROM domains WHERE user_id = ?", target.id)) await removeDomain(domain);
  run("DELETE FROM users WHERE id = ?", target.id);
  return c.json({ ok: true });
});
