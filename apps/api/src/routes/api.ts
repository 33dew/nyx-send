import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireApiKey, requireFullAccess, type ApiEnv } from "../auth.ts";
import { newApiKey, newId } from "../crypto.ts";
import { all, one, run } from "../db.ts";
import { addDomain, domainFor, publicDomain, removeDomain, verifyDomain, visibleDomains } from "../domains.ts";
import { ApiError, cancelScheduled, getEmail, publicEmail, reschedule, sendEmail, type EmailRow, type SendInput } from "../emails.ts";
import { createTemplate, deleteTemplate, publicTemplate, templateFor, updateTemplate, type TemplateInput } from "../templateStore.ts";

export const api = new Hono<ApiEnv>();

export function apiError(c: Context, error: unknown, translate: (message: string) => string = (m) => m) {
  if (error instanceof ApiError) {
    return c.json({ statusCode: error.status, name: error.name, message: translate(error.message) }, error.status as 400);
  }
  if (error instanceof SyntaxError) return c.json({ statusCode: 400, name: "invalid_json", message: translate("The request body is not valid JSON.") }, 400);
  console.error(error);
  return c.json({ statusCode: 500, name: "internal_server_error", message: translate("Something went wrong.") }, 500);
}

api.onError((error, c) => apiError(c, error));
api.use("*", requireApiKey);

async function body<T>(c: Context): Promise<T> {
  const text = await c.req.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

api.post("/emails", bodyLimit({ maxSize: 45 * 1024 * 1024 }), async (c) => {
  const input = await body<SendInput>(c);
  const result = await sendEmail(
    { user: c.get("user"), apiKey: c.get("apiKey"), source: "api", idempotencyKey: c.req.header("Idempotency-Key") || undefined },
    input,
  );
  return c.json(result);
});

api.post("/emails/batch", bodyLimit({ maxSize: 45 * 1024 * 1024 }), async (c) => {
  const inputs = await body<SendInput[]>(c);
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 100) {
    throw new ApiError(422, "validation_error", "Send an array of 1 to 100 emails.");
  }
  const key = c.req.header("Idempotency-Key");
  const data: { id: string }[] = [];
  for (const [index, input] of inputs.entries()) {
    if (input.attachments?.length || input.scheduled_at) throw new ApiError(422, "validation_error", "Batch emails cannot have attachments or scheduled_at.");
    data.push(await sendEmail({ user: c.get("user"), apiKey: c.get("apiKey"), source: "api", idempotencyKey: key ? `${key}:${index}` : undefined }, input));
  }
  return c.json({ data });
});

function ownedEmail(c: Context<ApiEnv>, id: string): EmailRow {
  const row = getEmail(id);
  if (!row || row.user_id !== c.get("user").id) throw new ApiError(404, "not_found", "Email not found.");
  return row;
}

api.get("/emails", requireFullAccess, (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 20), 1), 100);
  const before = c.req.query("after");
  const cursor = before ? getEmail(before)?.created_at : undefined;
  const rows = cursor
    ? all<EmailRow>("SELECT * FROM emails WHERE user_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?", c.get("user").id, cursor, limit + 1)
    : all<EmailRow>("SELECT * FROM emails WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", c.get("user").id, limit + 1);
  return c.json({ object: "list", has_more: rows.length > limit, data: rows.slice(0, limit).map(publicEmail) });
});

api.get("/emails/:id", requireFullAccess, (c) => c.json(publicEmail(ownedEmail(c, c.req.param("id")))));

api.patch("/emails/:id", async (c) => {
  const row = ownedEmail(c, c.req.param("id"));
  const input = await body<{ scheduled_at?: string }>(c);
  if (!input.scheduled_at || !reschedule(c.get("user").id, row.id, input.scheduled_at)) {
    throw new ApiError(422, "validation_error", "Only scheduled emails can be rescheduled.");
  }
  return c.json({ object: "email", id: row.id });
});

api.post("/emails/:id/cancel", (c) => {
  const row = ownedEmail(c, c.req.param("id"));
  if (!cancelScheduled(c.get("user").id, row.id)) throw new ApiError(422, "validation_error", "Only scheduled emails can be canceled.");
  return c.json({ object: "email", id: row.id });
});

api.get("/domains", requireFullAccess, (c) => c.json({ object: "list", data: visibleDomains(c.get("user")).map(publicDomain) }));

api.post("/domains", requireFullAccess, async (c) => {
  const input = await body<{ name?: string }>(c);
  if (!input.name) throw new ApiError(422, "missing_required_field", "Missing `name` field.");
  return c.json(publicDomain(await addDomain(c.get("user"), input.name)), 201);
});

api.get("/domains/:id", requireFullAccess, (c) => c.json(publicDomain(domainFor(c.get("user"), c.req.param("id")))));

api.post("/domains/:id/verify", requireFullAccess, async (c) => {
  const domain = domainFor(c.get("user"), c.req.param("id"));
  await verifyDomain(domain);
  return c.json(publicDomain(domainFor(c.get("user"), domain.id)));
});

api.delete("/domains/:id", requireFullAccess, async (c) => {
  const domain = domainFor(c.get("user"), c.req.param("id"));
  await removeDomain(domain);
  return c.json({ object: "domain", id: domain.id, deleted: true });
});

api.get("/api-keys", requireFullAccess, (c) => {
  const rows = all<{ id: string; name: string; created_at: number; prefix: string; permission: string; domain_id: string | null; last_used_at: number | null }>(
    "SELECT id, name, created_at, prefix, permission, domain_id, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC",
    c.get("user").id,
  );
  return c.json({
    object: "list",
    data: rows.map((r) => ({
      id: r.id,
      name: r.name,
      permission: r.permission,
      domain_id: r.domain_id,
      created_at: new Date(r.created_at).toISOString(),
      last_used_at: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    })),
  });
});

api.post("/api-keys", requireFullAccess, async (c) => {
  const input = await body<{ name?: string; permission?: string; domain_id?: string }>(c);
  const created = createKey(c.get("user").id, c.get("user").role === "admin", input);
  return c.json({ id: created.id, token: created.token }, 201);
});

api.delete("/api-keys/:id", requireFullAccess, (c) => {
  const result = run("DELETE FROM api_keys WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user").id);
  if (!result.changes) throw new ApiError(404, "not_found", "API key not found.");
  return c.body(null, 200);
});

export function createKey(userId: string, isAdmin: boolean, input: { name?: string; permission?: string; domain_id?: string | null }) {
  const name = (input.name ?? "").trim();
  if (!name || name.length > 50) throw new ApiError(422, "validation_error", "The key needs a name of up to 50 characters.");
  const permission = input.permission === "sending_access" ? "sending_access" : "full_access";
  if (input.domain_id) {
    const domain = one<{ user_id: string }>("SELECT user_id FROM domains WHERE id = ?", input.domain_id);
    if (!domain || (!isAdmin && domain.user_id !== userId)) throw new ApiError(404, "not_found", "Domain not found.");
  }
  const { key, prefix, hash } = newApiKey();
  const id = newId("key_");
  run(
    "INSERT INTO api_keys (id, user_id, domain_id, name, prefix, hash, permission, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    userId,
    input.domain_id ?? null,
    name,
    prefix,
    hash,
    permission,
    Date.now(),
  );
  return { id, token: key };
}

api.get("/templates", requireFullAccess, (c) => {
  const rows = all<Parameters<typeof publicTemplate>[0]>("SELECT * FROM templates WHERE user_id = ? ORDER BY updated_at DESC", c.get("user").id);
  return c.json({ object: "list", data: rows.map(publicTemplate) });
});

api.post("/templates", requireFullAccess, async (c) => c.json(publicTemplate(createTemplate(c.get("user").id, await body<TemplateInput>(c))), 201));

api.get("/templates/:id", requireFullAccess, (c) => c.json(publicTemplate(templateFor(c.get("user").id, c.req.param("id")))));

api.patch("/templates/:id", requireFullAccess, async (c) => {
  const row = templateFor(c.get("user").id, c.req.param("id"));
  return c.json(publicTemplate(updateTemplate(row, await body<TemplateInput>(c))));
});

api.delete("/templates/:id", requireFullAccess, (c) => {
  deleteTemplate(templateFor(c.get("user").id, c.req.param("id")));
  return c.json({ object: "template", id: c.req.param("id"), deleted: true });
});
