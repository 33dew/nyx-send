export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const response = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...rest,
    headers: { "Content-Type": "application/json", ...rest.headers },
    body: json === undefined ? rest.body : JSON.stringify(json),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/login") window.dispatchEvent(new Event("nyx:unauthorized"));
    const code = String(body.name ?? body.error ?? "request_failed");
    throw new ApiError(response.status, code, String(body.message ?? "Coś poszło nie tak. Spróbuj ponownie."));
  }
  return body as T;
}

export const get = <T,>(path: string) => request<T>(path);
export const post = <T,>(path: string, json?: unknown) => request<T>(path, { method: "POST", json: json ?? {} });
export const patch = <T,>(path: string, json: unknown) => request<T>(path, { method: "PATCH", json });
export const del = <T,>(path: string) => request<T>(path, { method: "DELETE" });

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "client";
  monthly_limit: number | null;
  disabled: number;
  created_at: number;
}

export interface Me {
  user: User;
  server: {
    mailHost: string;
    apiBase: string;
    smtp: { host: string; port: number } | null;
    nyxMailUrl: string | null;
    allowUnverified: boolean;
  };
}

export type EmailStatus = "queued" | "scheduled" | "sent" | "delivered" | "delivery_delayed" | "bounced" | "failed" | "canceled";

export interface Email {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  reply_to: string[];
  subject: string;
  html: string | null;
  text: string | null;
  tags: { name: string; value: string }[];
  last_event: EmailStatus;
  template_id: string | null;
  scheduled_at: string | null;
  created_at: string;
  source?: string;
  error?: string | null;
  domain?: string | null;
  api_key?: string | null;
}

export interface EmailDetail extends Email {
  message_id: string | null;
  template: { name: string; alias: string } | null;
  events: { type: string; recipient: string | null; detail: string | null; created_at: string }[];
}

export interface Overview {
  counts: Record<string, number>;
  days: { day: string; status: string; n: number }[];
  recent: Email[];
  domains: { total: number; verified: number };
  forwarded: number;
  limit: number | null;
}

export interface DnsRecord {
  record: string;
  name: string;
  type: string;
  value: string;
  priority?: number;
  ttl: string;
  status: "verified" | "not_started" | "failed";
  found?: string[];
}

export interface FullDnsRecord {
  kind: "mx" | "spf" | "dkim" | "dmarc" | "other";
  type: string;
  name: string;
  host: string;
  value: string;
  priority?: number;
  required: boolean;
  status: "ok" | "warn" | "mismatch" | "missing" | "error";
  found: string[];
}

export interface Forward {
  id: string;
  domain_id: string;
  address: string;
  local_part: string;
  catch_all: boolean;
  destinations: string[];
  enabled: boolean;
  created_at: string;
}

export interface Domain {
  id: string;
  name: string;
  status: "verified" | "pending" | "not_started";
  sending: boolean;
  receiving: boolean;
  created_at: string;
  checked_at: string | null;
  records: DnsRecord[];
  owner: { id: string; name: string; email: string } | null;
  adopted: boolean;
  forwards: Forward[];
  mailbox_count: number;
  all_records: FullDnsRecord[];
}

export interface Inbound {
  id: string;
  recipient: string;
  sender: string;
  subject: string;
  destinations: string[];
  status: "forwarded" | "held" | "dropped" | "failed" | "bounce" | "pending";
  spam: boolean;
  error: string | null;
  can_release: boolean;
  domain: string | null;
  created_at: string;
}

export interface Connection {
  username: string;
  imap: { host: string; port: number; security: string };
  smtp: { host: string; port: number; security: string; alt_port: number; alt_security: string };
  webmail: string | null;
}

export interface Mailbox {
  id: string;
  domain_id: string;
  address: string;
  name: string;
  quota: number | null;
  used: number | null;
  created_at: string;
  connection: Connection;
}

export interface TemplateVariable {
  key: string;
  fallback?: string;
  sample?: string;
}

export interface Template {
  id: string;
  alias: string;
  name: string;
  subject: string;
  html: string;
  text: string | null;
  from: string | null;
  reply_to: string | null;
  variables: TemplateVariable[];
  detected_variables: string[];
  created_at: string;
  updated_at: string;
  samples?: Record<string, unknown>;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  permission: "full_access" | "sending_access";
  domain_id: string | null;
  domain_name: string | null;
  last_used_at: number | null;
  created_at: number;
}

export interface Webhook {
  id: string;
  url: string;
  secret: string;
  events: string[];
  enabled: boolean;
  created_at: string;
  stats: Record<string, number>;
}

export interface WebhookDelivery {
  id: string;
  event: string;
  payload: unknown;
  attempts: number;
  status: "pending" | "delivered" | "failed";
  response_code: number | null;
  next_attempt_at: string | null;
  created_at: string;
}

export interface AdminUser extends User {
  domains: number;
  sent: number;
}
