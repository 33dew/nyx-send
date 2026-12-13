import type { User } from "./auth.ts";
import { config } from "./config.ts";
import { newId } from "./crypto.ts";
import { all, json, one, run } from "./db.ts";
import { checkDns, type CheckedRecord, type DnsReport } from "./dns.ts";
import { ApiError } from "./emails.ts";
import * as stalwart from "./stalwart.ts";

export interface DomainRow {
  id: string;
  name: string;
  user_id: string;
  stalwart_id: string;
  status: "pending" | "verified" | "failed";
  dns_report: string | null;
  checked_at: number | null;
  verified_at: number | null;
  adopted: number;
  created_at: number;
}

const DOMAIN = /^(?=.{3,253}$)(?!-)(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

export function normalizeDomain(name: string): string {
  return name.trim().toLowerCase().replace(/\.$/, "");
}

export function visibleDomains(user: User): DomainRow[] {
  if (user.role === "admin") return all<DomainRow>("SELECT * FROM domains ORDER BY name");
  return all<DomainRow>("SELECT * FROM domains WHERE user_id = ? ORDER BY name", user.id);
}

export function domainFor(user: User, idOrName: string): DomainRow {
  const row = one<DomainRow>("SELECT * FROM domains WHERE id = ? OR name = ?", idOrName, normalizeDomain(idOrName));
  if (!row || (user.role !== "admin" && row.user_id !== user.id)) throw new ApiError(404, "not_found", "Domain not found.");
  return row;
}

export async function addDomain(user: User, rawName: string, ownerId?: string): Promise<DomainRow> {
  const name = normalizeDomain(rawName);
  if (!DOMAIN.test(name)) throw new ApiError(422, "validation_error", "Invalid domain name.");
  if (one("SELECT id FROM domains WHERE name = ?", name)) throw new ApiError(409, "already_exists", `Domain ${name} is already added.`);
  const owner = user.role === "admin" && ownerId ? ownerId : user.id;
  const existing = await stalwart.findDomain(name);
  if (existing && user.role !== "admin") throw new ApiError(409, "already_exists", `Domain ${name} is already used on this server.`);
  const stalwartId = existing ? existing.id : await stalwart.createDomain(name);
  if (!existing) {
    for (let i = 0; i < 20; i++) {
      if ((await stalwart.domainZone(stalwartId)).includes("._domainkey.")) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  await stalwart.invalidateCaches();
  const id = newId("dom_");
  run(
    "INSERT INTO domains (id, name, user_id, stalwart_id, status, adopted, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
    id,
    name,
    owner,
    stalwartId,
    existing ? 1 : 0,
    Date.now(),
  );
  const row = one<DomainRow>("SELECT * FROM domains WHERE id = ?", id)!;
  await verifyDomain(row).catch(() => undefined);
  return one<DomainRow>("SELECT * FROM domains WHERE id = ?", id)!;
}

export async function removeDomain(domain: DomainRow): Promise<void> {
  const { syncForwards } = await import("./inbound.ts");
  const mailboxes = all<{ stalwart_id: string }>("SELECT stalwart_id FROM mailboxes WHERE domain_id = ?", domain.id);
  for (const mailbox of mailboxes) await stalwart.destroyAccount(mailbox.stalwart_id).catch(() => undefined);
  run("DELETE FROM domains WHERE id = ?", domain.id);
  await syncForwards();
  if (!domain.adopted) {
    try {
      await stalwart.destroyDomain(domain.stalwart_id);
    } catch (error) {
      console.warn(`Could not remove ${domain.name} from Stalwart:`, (error as Error).message);
    }
  }
}

export function sendingRecords(report: DnsReport): CheckedRecord[] {
  return report.records.filter((r) => r.kind !== "other");
}

function evaluate(report: DnsReport): { status: DomainRow["status"]; sending: boolean; receiving: boolean } {
  const ok = (r: CheckedRecord) => r.status === "ok" || r.status === "warn";
  const dkim = report.records.filter((r) => r.kind === "dkim");
  const spf = report.records.filter((r) => r.kind === "spf");
  const mx = report.records.filter((r) => r.kind === "mx");
  const sending = dkim.some(ok) && spf.some(ok);
  const receiving = mx.length > 0 && mx.every(ok);
  return { status: sending ? "verified" : "pending", sending, receiving };
}

export async function verifyDomain(domain: DomainRow): Promise<DnsReport> {
  const zone = await stalwart.domainZone(domain.stalwart_id);
  const report = await checkDns(domain.name, zone, config.mailHost);
  const { status } = evaluate(report);
  const now = Date.now();
  run(
    "UPDATE domains SET dns_report = ?, checked_at = ?, status = ?, verified_at = CASE WHEN ? = 'verified' THEN COALESCE(verified_at, ?) ELSE verified_at END WHERE id = ?",
    JSON.stringify(report),
    now,
    status,
    status,
    now,
    domain.id,
  );
  return report;
}

export function publicDomain(row: DomainRow) {
  const report = json<DnsReport | null>(row.dns_report, null);
  const state = report ? evaluate(report) : { status: row.status, sending: false, receiving: false };
  return {
    object: "domain",
    id: row.id,
    name: row.name,
    status: row.status === "verified" ? "verified" : row.checked_at ? "pending" : "not_started",
    sending: state.sending,
    receiving: state.receiving,
    created_at: new Date(row.created_at).toISOString(),
    checked_at: row.checked_at ? new Date(row.checked_at).toISOString() : null,
    records: report
      ? sendingRecords(report).map((r) => ({
          record: r.kind.toUpperCase(),
          name: r.host,
          type: r.type,
          value: r.value,
          priority: r.priority,
          ttl: "Auto",
          status: r.status === "ok" || r.status === "warn" ? "verified" : r.status === "missing" ? "not_started" : "failed",
          found: r.found,
        }))
      : [],
  };
}

let checking = false;

export async function recheckPending(): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const stale = Date.now() - 10 * 60_000;
    const rows = all<DomainRow>("SELECT * FROM domains WHERE (status != 'verified' AND (checked_at IS NULL OR checked_at < ?)) OR checked_at < ?", stale, Date.now() - 24 * 3_600_000);
    for (const row of rows) await verifyDomain(row).catch(() => undefined);
  } finally {
    checking = false;
  }
}
