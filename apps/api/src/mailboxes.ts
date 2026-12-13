import { config } from "./config.ts";
import { newId, randomPassword } from "./crypto.ts";
import { all, one, run } from "./db.ts";
import type { DomainRow } from "./domains.ts";
import { ApiError } from "./emails.ts";
import * as stalwart from "./stalwart.ts";

export interface MailboxRow {
  id: string;
  domain_id: string;
  stalwart_id: string;
  local_part: string;
  name: string;
  quota: number | null;
  created_at: number;
}

const LOCAL = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export function connection(address: string) {
  return {
    username: address,
    imap: { host: config.mailHost, port: 993, security: "SSL/TLS" },
    smtp: { host: config.mailHost, port: 465, security: "SSL/TLS", alt_port: 587, alt_security: "STARTTLS" },
    webmail: config.nyxMailUrl || null,
  };
}

export function publicMailbox(row: MailboxRow, domainName: string, usage?: number) {
  const address = `${row.local_part}@${domainName}`;
  return {
    id: row.id,
    domain_id: row.domain_id,
    address,
    name: row.name,
    quota: row.quota,
    used: usage ?? null,
    created_at: new Date(row.created_at).toISOString(),
    connection: connection(address),
  };
}

export async function usageFor(rows: MailboxRow[]): Promise<Map<string, number>> {
  const accounts = await stalwart.getAccounts(rows.map((r) => r.stalwart_id)).catch(() => []);
  return new Map(accounts.map((a) => [a.id, a.usedDiskQuota]));
}

export async function createMailbox(domain: DomainRow, input: { local_part: string; name?: string; quota?: number | null; password?: string }) {
  const local = input.local_part.trim().toLowerCase();
  if (!LOCAL.test(local)) throw new ApiError(422, "validation_error", "Invalid mailbox name.");
  if (one("SELECT id FROM forwards WHERE domain_id = ? AND local_part = ?", domain.id, local)) {
    throw new ApiError(409, "already_exists", "This address already has a forwarding rule. Remove it first.");
  }
  if (one("SELECT id FROM mailboxes WHERE domain_id = ? AND local_part = ?", domain.id, local)) {
    throw new ApiError(409, "already_exists", "This mailbox already exists.");
  }
  const password = input.password?.trim() || randomPassword(20);
  if (password.length < 12) throw new ApiError(422, "validation_error", "The password must have at least 12 characters.");
  const quota = input.quota && input.quota > 0 ? Math.round(input.quota) : null;
  let stalwartId: string;
  try {
    stalwartId = await stalwart.createAccount({
      name: local,
      domainId: domain.stalwart_id,
      password,
      description: input.name?.trim() || undefined,
      quota,
    });
  } catch (error) {
    const message = (error as Error).message;
    if (/primaryKey|already|duplicate/i.test(message)) throw new ApiError(409, "already_exists", "This address is already used on the mail server.");
    throw new ApiError(422, "validation_error", message);
  }
  await stalwart.invalidateCaches();
  const id = newId("mbx_");
  run(
    "INSERT INTO mailboxes (id, domain_id, stalwart_id, local_part, name, quota, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    domain.id,
    stalwartId,
    local,
    input.name?.trim() || local,
    quota,
    Date.now(),
  );
  const row = one<MailboxRow>("SELECT * FROM mailboxes WHERE id = ?", id)!;
  return { mailbox: publicMailbox(row, domain.name, 0), password };
}

export async function resetPassword(row: MailboxRow, password?: string): Promise<string> {
  const next = password?.trim() || randomPassword(20);
  if (next.length < 12) throw new ApiError(422, "validation_error", "The password must have at least 12 characters.");
  await stalwart.setAccountPassword(row.stalwart_id, next);
  return next;
}

export async function updateMailbox(row: MailboxRow, patch: { name?: string; quota?: number | null }): Promise<void> {
  const quota = patch.quota === undefined ? row.quota : patch.quota && patch.quota > 0 ? Math.round(patch.quota) : null;
  const name = patch.name?.trim() || row.name;
  await stalwart.updateAccount(row.stalwart_id, { description: name, quotas: quota ? { maxDiskQuota: quota } : {} });
  run("UPDATE mailboxes SET name = ?, quota = ? WHERE id = ?", name, quota, row.id);
}

export async function deleteMailbox(row: MailboxRow): Promise<void> {
  await stalwart.destroyAccount(row.stalwart_id).catch((error: Error) => {
    if (!/notFound/i.test(error.message)) throw error;
  });
  run("DELETE FROM mailboxes WHERE id = ?", row.id);
}

export function mailboxesOf(domainIds: string[]): MailboxRow[] {
  if (!domainIds.length) return [];
  return all<MailboxRow>(`SELECT * FROM mailboxes WHERE domain_id IN (${domainIds.map(() => "?").join(",")}) ORDER BY local_part`, ...domainIds);
}
