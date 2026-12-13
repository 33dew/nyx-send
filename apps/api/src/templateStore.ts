import { newId } from "./crypto.ts";
import { json, one, run } from "./db.ts";
import { ApiError, type TemplateRow } from "./emails.ts";
import { STARTERS } from "./starters.ts";
import { validate, variablesOf } from "./templates.ts";

export interface TemplateInput {
  name?: string;
  alias?: string;
  subject?: string;
  html?: string;
  text?: string | null;
  from?: string | null;
  reply_to?: string | null;
  variables?: { key: string; fallback?: string; sample?: string }[];
}

export interface TemplateVariable {
  key: string;
  fallback?: string;
  sample?: string;
}

const ALIAS = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function publicTemplate(row: TemplateRow) {
  return {
    object: "template",
    id: row.id,
    alias: row.alias,
    name: row.name,
    subject: row.subject,
    html: row.html,
    text: row.text,
    from: row.from_address,
    reply_to: row.reply_to,
    variables: json<TemplateVariable[]>(row.variables, []),
    detected_variables: variablesOf(row.subject, row.html, row.text ?? ""),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export function templateFor(userId: string, ref: string): TemplateRow {
  const row = one<TemplateRow>("SELECT * FROM templates WHERE user_id = ? AND (id = ? OR alias = ?)", userId, ref, ref);
  if (!row) throw new ApiError(404, "not_found", "Template not found.");
  return row;
}

function clean(input: TemplateInput, current?: TemplateRow) {
  const name = (input.name ?? current?.name ?? "").trim();
  const alias = (input.alias ?? current?.alias ?? "").trim().toLowerCase();
  const subject = input.subject ?? current?.subject ?? "";
  const html = input.html ?? current?.html ?? "";
  const text = input.text === undefined ? (current?.text ?? null) : input.text?.trim() ? input.text : null;
  if (!name) throw new ApiError(422, "missing_required_field", "Missing `name` field.");
  if (!ALIAS.test(alias)) throw new ApiError(422, "validation_error", "`alias` may contain lowercase letters, numbers, _ and -.");
  if (!subject.trim()) throw new ApiError(422, "missing_required_field", "Missing `subject` field.");
  if (!html.trim()) throw new ApiError(422, "missing_required_field", "Missing `html` field.");
  for (const [field, source] of [["subject", subject], ["html", html], ["text", text ?? ""]] as const) {
    const problem = validate(source);
    if (problem) throw new ApiError(422, "template_error", `${field}: ${problem}`);
  }
  const variables = (input.variables ?? json<TemplateVariable[]>(current?.variables, [])).map((v) => ({
    key: String(v.key),
    ...(v.fallback ? { fallback: String(v.fallback) } : {}),
    ...(v.sample ? { sample: String(v.sample) } : {}),
  }));
  const from = input.from === undefined ? (current?.from_address ?? null) : input.from?.trim() || null;
  const replyTo = input.reply_to === undefined ? (current?.reply_to ?? null) : input.reply_to?.trim() || null;
  return { name, alias, subject, html, text, variables, from, replyTo };
}

export function createTemplate(userId: string, input: TemplateInput): TemplateRow {
  const t = clean(input);
  if (one("SELECT id FROM templates WHERE user_id = ? AND alias = ?", userId, t.alias)) {
    throw new ApiError(409, "already_exists", `A template with alias ${t.alias} already exists.`);
  }
  const id = newId("tpl_");
  const now = Date.now();
  run(
    "INSERT INTO templates (id, user_id, alias, name, subject, html, text, from_address, reply_to, variables, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    userId,
    t.alias,
    t.name,
    t.subject,
    t.html,
    t.text,
    t.from,
    t.replyTo,
    JSON.stringify(t.variables),
    now,
    now,
  );
  return one<TemplateRow>("SELECT * FROM templates WHERE id = ?", id)!;
}

export function updateTemplate(row: TemplateRow, input: TemplateInput): TemplateRow {
  const t = clean(input, row);
  if (t.alias !== row.alias && one("SELECT id FROM templates WHERE user_id = ? AND alias = ?", row.user_id, t.alias)) {
    throw new ApiError(409, "already_exists", `A template with alias ${t.alias} already exists.`);
  }
  run(
    "UPDATE templates SET alias = ?, name = ?, subject = ?, html = ?, text = ?, from_address = ?, reply_to = ?, variables = ?, updated_at = ? WHERE id = ?",
    t.alias,
    t.name,
    t.subject,
    t.html,
    t.text,
    t.from,
    t.replyTo,
    JSON.stringify(t.variables),
    Date.now(),
    row.id,
  );
  return one<TemplateRow>("SELECT * FROM templates WHERE id = ?", row.id)!;
}

export function deleteTemplate(row: TemplateRow): void {
  run("DELETE FROM templates WHERE id = ?", row.id);
}

export function sampleVariables(row: TemplateRow): Record<string, unknown> {
  const vars: Record<string, unknown> = {};
  for (const v of json<TemplateVariable[]>(row.variables, [])) {
    const value = v.sample ?? v.fallback ?? "";
    vars[v.key] = /^\s*[[{]/.test(value) ? json<unknown>(value, value) : value;
  }
  return vars;
}

export function installStarters(userId: string, brand: { name: string; url: string; color: string }): number {
  let added = 0;
  for (const starter of STARTERS(brand)) {
    if (one("SELECT id FROM templates WHERE user_id = ? AND alias = ?", userId, starter.alias ?? "")) continue;
    createTemplate(userId, starter);
    added++;
  }
  return added;
}
