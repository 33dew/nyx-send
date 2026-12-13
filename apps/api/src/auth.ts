import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { config } from "./config.ts";
import { hashPassword, newId, newToken, sha256, verifyPassword } from "./crypto.ts";
import { one, run } from "./db.ts";

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "client";
  monthly_limit: number | null;
  disabled: number;
  created_at: number;
}

export interface ApiKey {
  id: string;
  user_id: string;
  domain_id: string | null;
  name: string;
  prefix: string;
  permission: "full_access" | "sending_access";
  last_used_at: number | null;
  created_at: number;
}

export type PanelEnv = { Variables: { user: User } };
export type ApiEnv = { Variables: { user: User; apiKey: ApiKey } };

const COOKIE = "nyxsend_session";
const USER_COLUMNS = "id, email, name, role, monthly_limit, disabled, created_at";

export async function createUser(input: { email: string; name: string; password: string; role: User["role"]; monthlyLimit?: number | null }): Promise<User> {
  const id = newId("usr_");
  run(
    "INSERT INTO users (id, email, name, password_hash, role, monthly_limit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    input.email.trim().toLowerCase(),
    input.name.trim(),
    await hashPassword(input.password),
    input.role,
    input.monthlyLimit ?? null,
    Date.now(),
  );
  return getUser(id)!;
}

export function getUser(id: string): User | undefined {
  return one<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, id);
}

export async function bootstrapAdmin(): Promise<void> {
  if (one("SELECT id FROM users WHERE role = 'admin' LIMIT 1")) return;
  if (!config.bootstrapEmail || !config.bootstrapPassword) {
    console.warn("No admin user exists. Set ADMIN_EMAIL and ADMIN_PASSWORD to create one on start.");
    return;
  }
  await createUser({ email: config.bootstrapEmail, name: "Administrator", password: config.bootstrapPassword, role: "admin" });
  console.log(`Created admin user ${config.bootstrapEmail}`);
}

export async function login(email: string, password: string): Promise<User | null> {
  const row = one<User & { password_hash: string }>(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = ?`, email.trim().toLowerCase());
  if (!row) {
    await verifyPassword(password, "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    return null;
  }
  if (row.disabled || !(await verifyPassword(password, row.password_hash))) return null;
  const { password_hash: _, ...user } = row;
  return user;
}

export function startSession(c: Context, userId: string): void {
  const token = newToken();
  const now = Date.now();
  const expires = now + config.sessionTtlDays * 86_400_000;
  run("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", sha256(token), userId, now, expires);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "Lax",
    path: "/",
    expires: new Date(expires),
  });
}

export function endSession(c: Context): void {
  const token = getCookie(c, COOKIE);
  if (token) run("DELETE FROM sessions WHERE id = ?", sha256(token));
  deleteCookie(c, COOKIE, { path: "/" });
}

export function endUserSessions(userId: string): void {
  run("DELETE FROM sessions WHERE user_id = ?", userId);
}

export function sessionUser(c: Context): User | undefined {
  const token = getCookie(c, COOKIE);
  if (!token) return undefined;
  const row = one<User & { expires_at: number }>(
    `SELECT u.id, u.email, u.name, u.role, u.monthly_limit, u.disabled, u.created_at, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    sha256(token),
  );
  if (!row || row.expires_at < Date.now() || row.disabled) return undefined;
  const { expires_at: _, ...user } = row;
  return user;
}

export const requireSession: MiddlewareHandler<PanelEnv> = async (c, next) => {
  const user = sessionUser(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  c.set("user", user);
  await next();
};

export const requireAdmin: MiddlewareHandler<PanelEnv> = async (c, next) => {
  if (c.get("user").role !== "admin") return c.json({ error: "forbidden" }, 403);
  await next();
};

export function authenticateKey(key: string): { user: User; apiKey: ApiKey } | null {
  const apiKey = one<ApiKey>(
    "SELECT id, user_id, domain_id, name, prefix, permission, last_used_at, created_at FROM api_keys WHERE hash = ?",
    sha256(key),
  );
  if (!apiKey) return null;
  const user = getUser(apiKey.user_id);
  if (!user || user.disabled) return null;
  if (!apiKey.last_used_at || Date.now() - apiKey.last_used_at > 60_000) {
    run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", Date.now(), apiKey.id);
  }
  return { user, apiKey };
}

export const requireApiKey: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  const auth = match ? authenticateKey(match[1]!) : null;
  if (!auth) {
    return c.json({ statusCode: 401, name: "missing_api_key", message: "Missing or invalid API key. Use Authorization: Bearer <key>." }, 401);
  }
  c.set("user", auth.user);
  c.set("apiKey", auth.apiKey);
  await next();
};

export const requireFullAccess: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (c.get("apiKey").permission !== "full_access") {
    return c.json({ statusCode: 401, name: "restricted_api_key", message: "This API key can only send emails." }, 401);
  }
  await next();
};
