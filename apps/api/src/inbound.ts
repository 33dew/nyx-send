import { config } from "./config.ts";
import { newId } from "./crypto.ts";
import { all, json, one, run } from "./db.ts";
import type { DomainRow } from "./domains.ts";
import { ApiError } from "./emails.ts";
import { addressOnly, submitRaw } from "./mailer.ts";
import * as stalwart from "./stalwart.ts";
import { emit } from "./webhooks.ts";

export interface ForwardRow {
  id: string;
  domain_id: string;
  local_part: string;
  destinations: string;
  enabled: number;
  created_at: number;
}

const LOCAL = /^(\*|[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?)$/;
const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;

let serviceAccountId: string | undefined;

async function serviceId(): Promise<string> {
  if (serviceAccountId) return serviceAccountId;
  const account = await stalwart.findAccount(config.serviceAccount);
  if (!account) throw new Error(`Service account ${config.serviceAccount} does not exist in Stalwart. Run the setup command.`);
  serviceAccountId = account.id;
  return account.id;
}

export function publicForward(row: ForwardRow, domainName: string) {
  return {
    id: row.id,
    domain_id: row.domain_id,
    address: row.local_part === "*" ? `*@${domainName}` : `${row.local_part}@${domainName}`,
    local_part: row.local_part,
    catch_all: row.local_part === "*",
    destinations: json<string[]>(row.destinations, []),
    enabled: !!row.enabled,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function managedAddresses(): Set<string> {
  const rows = all<{ local_part: string; name: string }>("SELECT f.local_part, d.name FROM forwards f JOIN domains d ON d.id = f.domain_id");
  return new Set(rows.map((r) => `${r.local_part}@${r.name}`.toLowerCase()));
}

function checkDestinations(destinations: string[], domain: DomainRow): string[] {
  const clean = [...new Set(destinations.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  if (!clean.length) throw new ApiError(422, "validation_error", "Add at least one destination address.");
  if (clean.length > 10) throw new ApiError(422, "validation_error", "At most 10 destinations per rule.");
  const managed = managedAddresses();
  for (const destination of clean) {
    if (!EMAIL.test(destination)) throw new ApiError(422, "validation_error", `Invalid address ${destination}`);
    if (managed.has(destination) || destination.endsWith(`@${domain.name}`) && one("SELECT id FROM forwards WHERE domain_id = ? AND local_part = '*'", domain.id)) {
      throw new ApiError(422, "validation_error", `${destination} is itself forwarded here, which would create a loop.`);
    }
  }
  return clean;
}

async function addressTaken(domain: DomainRow, localPart: string): Promise<boolean> {
  if (localPart === "*") return false;
  const address = `${localPart}@${domain.name}`;
  if (one("SELECT id FROM mailboxes WHERE domain_id = ? AND local_part = ?", domain.id, localPart)) return true;
  const accounts = await stalwart.getAccounts();
  const service = await serviceId();
  return accounts.some(
    (a) =>
      a.emailAddress.toLowerCase() === address ||
      (a.id !== service && Object.values(a.aliases ?? {}).some((alias) => alias.name === localPart && alias.domainId === domain.stalwart_id)),
  );
}

export async function createForward(domain: DomainRow, localPart: string, destinations: string[]): Promise<ForwardRow> {
  const local = localPart.trim().toLowerCase();
  if (!LOCAL.test(local)) throw new ApiError(422, "validation_error", "Invalid address name.");
  if (one("SELECT id FROM forwards WHERE domain_id = ? AND local_part = ?", domain.id, local)) {
    throw new ApiError(409, "already_exists", "This address already has a forwarding rule.");
  }
  if (await addressTaken(domain, local)) throw new ApiError(409, "already_exists", "This address is already a mailbox or alias.");
  const clean = checkDestinations(destinations, domain);
  const id = newId("fwd_");
  run("INSERT INTO forwards (id, domain_id, local_part, destinations, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)", id, domain.id, local, JSON.stringify(clean), Date.now());
  try {
    await syncForwards();
  } catch (error) {
    run("DELETE FROM forwards WHERE id = ?", id);
    throw error;
  }
  return one<ForwardRow>("SELECT * FROM forwards WHERE id = ?", id)!;
}

export async function updateForward(row: ForwardRow, domain: DomainRow, patch: { destinations?: string[]; enabled?: boolean }): Promise<ForwardRow> {
  const destinations = patch.destinations ? JSON.stringify(checkDestinations(patch.destinations, domain)) : row.destinations;
  const enabled = patch.enabled === undefined ? row.enabled : patch.enabled ? 1 : 0;
  run("UPDATE forwards SET destinations = ?, enabled = ? WHERE id = ?", destinations, enabled, row.id);
  if (enabled !== row.enabled) await syncForwards();
  return one<ForwardRow>("SELECT * FROM forwards WHERE id = ?", row.id)!;
}

export async function deleteForward(row: ForwardRow): Promise<void> {
  run("DELETE FROM forwards WHERE id = ?", row.id);
  await syncForwards();
}

export async function syncForwards(): Promise<void> {
  const rules = all<{ local_part: string; stalwart_id: string }>(
    "SELECT f.local_part, d.stalwart_id FROM forwards f JOIN domains d ON d.id = f.domain_id WHERE f.enabled = 1",
  );
  const service = await serviceId();
  await stalwart.setAliases(
    service,
    rules.filter((r) => r.local_part !== "*").map((r) => ({ name: r.local_part, domainId: r.stalwart_id, enable: true })),
  );
  const catchAll = new Set(rules.filter((r) => r.local_part === "*").map((r) => r.stalwart_id));
  for (const domain of await stalwart.listDomains()) {
    const wanted = catchAll.has(domain.id);
    const current = domain.catchAllAddress?.toLowerCase() === config.serviceAccount.toLowerCase();
    if (wanted && !current) await stalwart.setCatchAll(domain.id, config.serviceAccount);
    else if (!wanted && current) await stalwart.setCatchAll(domain.id, null);
  }
  await stalwart.invalidateCaches();
}

interface JmapSession {
  accountId: string;
  apiUrl: string;
  downloadUrl: string;
  eventSourceUrl: string;
}

let session: JmapSession | undefined;

function auth(): string {
  return `Basic ${Buffer.from(`${config.serviceAccount}:${config.servicePassword}`).toString("base64")}`;
}

function internal(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, new URL(config.stalwartUrl).origin);
}

async function getSession(): Promise<JmapSession> {
  if (session) return session;
  const response = await fetch(`${config.stalwartUrl}/jmap/session`, { headers: { Authorization: auth() } });
  if (!response.ok) throw new Error(`Service account login failed with ${response.status}`);
  const body = (await response.json()) as { apiUrl: string; downloadUrl: string; eventSourceUrl: string; primaryAccounts: Record<string, string> };
  session = {
    accountId: body.primaryAccounts["urn:ietf:params:jmap:mail"]!,
    apiUrl: internal(body.apiUrl),
    downloadUrl: internal(body.downloadUrl),
    eventSourceUrl: internal(body.eventSourceUrl),
  };
  return session;
}

async function jmap(calls: [string, Record<string, unknown>, string][]): Promise<Record<string, Record<string, unknown>>> {
  const s = await getSession();
  const response = await fetch(s.apiUrl, {
    method: "POST",
    headers: { Authorization: auth(), "Content-Type": "application/json" },
    body: JSON.stringify({
      using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
      methodCalls: calls.map(([name, args, tag]) => [name, { accountId: s.accountId, ...args }, tag]),
    }),
  });
  if (!response.ok) throw new Error(`JMAP request failed with ${response.status}`);
  const body = (await response.json()) as { methodResponses: [string, Record<string, unknown>, string][] };
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, result, tag] of body.methodResponses) {
    if (name === "error") throw new Error(`JMAP error: ${String(result.type)}`);
    out[tag] = result;
  }
  return out;
}

async function downloadRaw(blobId: string): Promise<Buffer> {
  const s = await getSession();
  const url = s.downloadUrl
    .replace("{accountId}", encodeURIComponent(s.accountId))
    .replace("{blobId}", encodeURIComponent(blobId))
    .replace("{name}", "message.eml")
    .replace("{type}", encodeURIComponent("message/rfc822"));
  const response = await fetch(url, { headers: { Authorization: auth() } });
  if (!response.ok) throw new Error(`Download failed with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

interface IncomingEmail {
  id: string;
  blobId: string;
  subject: string | null;
  from: { email: string; name: string | null }[] | null;
  "header:X-Original-To:asText": string | null;
  "header:Delivered-To:asText:all": string[] | null;
  "header:X-Spam-Status:asText": string | null;
  "header:X-Nyx-Send-Forwarded:asText:all": string[] | null;
  "header:Return-Path": string | null;
}

function findRule(recipient: string): { rule: ForwardRow; domain: { id: string; name: string; user_id: string } } | null {
  const [local, domainName] = recipient.toLowerCase().split("@");
  if (!local || !domainName) return null;
  const domain = one<{ id: string; name: string; user_id: string }>("SELECT id, name, user_id FROM domains WHERE name = ?", domainName);
  if (!domain) return null;
  const base = local.split("+")[0]!;
  const rule =
    one<ForwardRow>("SELECT * FROM forwards WHERE domain_id = ? AND local_part = ? AND enabled = 1", domain.id, local) ??
    one<ForwardRow>("SELECT * FROM forwards WHERE domain_id = ? AND local_part = ? AND enabled = 1", domain.id, base) ??
    one<ForwardRow>("SELECT * FROM forwards WHERE domain_id = ? AND local_part = '*' AND enabled = 1", domain.id);
  return rule ? { rule, domain } : null;
}

export async function forwardStored(inboundId: string): Promise<void> {
  const row = one<{ id: string; email_id: string; blob_id: string; forward_id: string; recipient: string; sender: string; subject: string; domain_id: string }>(
    "SELECT * FROM inbound WHERE id = ?",
    inboundId,
  );
  if (!row?.blob_id) throw new ApiError(404, "not_found", "This message is no longer stored.");
  const rule = one<ForwardRow>("SELECT * FROM forwards WHERE id = ?", row.forward_id);
  const owner = one<{ user_id: string }>("SELECT user_id FROM domains WHERE id = ?", row.domain_id);
  if (!rule || !owner) throw new ApiError(404, "not_found", "The forwarding rule no longer exists.");
  const destinations = json<string[]>(rule.destinations, []);
  const raw = await downloadRaw(row.blob_id);
  const result = await submitRaw({ from: config.serviceAccount, to: destinations }, Buffer.concat([Buffer.from(`X-Nyx-Send-Forwarded: ${row.id}\r\n`), raw]));
  run("UPDATE inbound SET status = 'forwarded', destinations = ?, queue_id = ?, error = NULL WHERE id = ?", JSON.stringify(destinations), result.queueId, row.id);
  await jmap([["Email/set", { destroy: [row.email_id] }, "d"]]).catch(() => undefined);
  run("UPDATE inbound SET blob_id = NULL WHERE id = ?", row.id);
  emit(owner.user_id, "email.forwarded", { inbound_id: row.id, from: row.sender, to: row.recipient, subject: row.subject, destinations });
}

async function handle(email: IncomingEmail): Promise<"delete" | "keep"> {
  const service = config.serviceAccount.toLowerCase();
  const delivered = (email["header:Delivered-To:asText:all"] ?? []).map((a) => a.trim().toLowerCase());
  const original = (email["header:X-Original-To:asText"] ?? "").trim().toLowerCase();
  const first = delivered[0];
  const recipient = first && first !== service ? first : original;
  const sender = email.from?.[0]?.email ?? addressOnly(email["header:Return-Path"] ?? "") ?? "";
  const subject = (email.subject ?? "").slice(0, 500);
  const spam = /^\s*yes/i.test(email["header:X-Spam-Status:asText"] ?? "");
  const hops = (email["header:X-Nyx-Send-Forwarded:asText:all"] ?? []).length;
  const id = newId("in_");
  const now = Date.now();

  if (!recipient || recipient === service) {
    run(
      "INSERT INTO inbound (id, domain_id, recipient, sender, subject, status, spam, created_at) VALUES (?, NULL, ?, ?, ?, 'bounce', ?, ?)",
      id,
      recipient || config.serviceAccount,
      sender,
      subject,
      spam ? 1 : 0,
      now,
    );
    return "delete";
  }

  const match = findRule(recipient);
  if (!match) {
    run("INSERT INTO inbound (id, domain_id, recipient, sender, subject, status, spam, created_at) VALUES (?, NULL, ?, ?, ?, 'dropped', ?, ?)", id, recipient, sender, subject, spam ? 1 : 0, now);
    return "delete";
  }
  const { rule, domain } = match;
  const destinations = json<string[]>(rule.destinations, []);

  if (hops >= 3) {
    run(
      "INSERT INTO inbound (id, domain_id, forward_id, recipient, sender, subject, destinations, status, spam, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'dropped', ?, 'Forwarding loop detected', ?)",
      id, domain.id, rule.id, recipient, sender, subject, JSON.stringify(destinations), spam ? 1 : 0, now,
    );
    return "delete";
  }

  if (spam && !config.forwardSpam) {
    run(
      "INSERT INTO inbound (id, domain_id, forward_id, recipient, sender, subject, destinations, status, spam, blob_id, email_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'held', 1, ?, ?, ?)",
      id, domain.id, rule.id, recipient, sender, subject, JSON.stringify(destinations), email.blobId, email.id, now,
    );
    return "keep";
  }

  run(
    "INSERT INTO inbound (id, domain_id, forward_id, recipient, sender, subject, destinations, status, spam, blob_id, email_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?)",
    id, domain.id, rule.id, recipient, sender, subject, JSON.stringify(destinations), spam ? 1 : 0, email.blobId, email.id, now,
  );
  try {
    const raw = await downloadRaw(email.blobId);
    const result = await submitRaw({ from: config.serviceAccount, to: destinations }, Buffer.concat([Buffer.from(`X-Nyx-Send-Forwarded: ${id}\r\n`), raw]));
    run("UPDATE inbound SET status = 'forwarded', queue_id = ?, blob_id = NULL WHERE id = ?", result.queueId, id);
    emit(domain.user_id, "email.forwarded", { inbound_id: id, from: sender, to: recipient, subject, destinations });
    return "delete";
  } catch (error) {
    const message = (error as Error).message;
    run("UPDATE inbound SET status = 'failed', error = ? WHERE id = ?", message, id);
    emit(domain.user_id, "email.forward_failed", { inbound_id: id, from: sender, to: recipient, subject, destinations, error: message });
    return "keep";
  }
}

let processing: Promise<void> | null = null;
let again = false;

export function processInbox(): Promise<void> {
  if (processing) {
    again = true;
    return processing;
  }
  processing = (async () => {
    do {
      again = false;
      await processOnce();
    } while (again);
  })().finally(() => {
    processing = null;
  });
  return processing;
}

async function processOnce(): Promise<void> {
  const known = new Set(all<{ email_id: string }>("SELECT email_id FROM inbound WHERE email_id IS NOT NULL AND status IN ('held', 'failed')").map((r) => r.email_id));
  const result = await jmap([
    ["Email/query", { sort: [{ property: "receivedAt", isAscending: true }], limit: 100 }, "q"],
    [
      "Email/get",
      {
        "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
        properties: [
          "id",
          "blobId",
          "subject",
          "from",
          "header:X-Original-To:asText",
          "header:Delivered-To:asText:all",
          "header:X-Spam-Status:asText",
          "header:X-Nyx-Send-Forwarded:asText:all",
          "header:Return-Path",
        ],
      },
      "g",
    ],
  ]);
  const emails = ((result.g?.list ?? []) as IncomingEmail[]).filter((e) => !known.has(e.id));
  const toDelete: string[] = [];
  for (const email of emails) {
    try {
      if ((await handle(email)) === "delete") toDelete.push(email.id);
    } catch (error) {
      console.error("Inbound processing failed:", (error as Error).message);
    }
  }
  if (toDelete.length) await jmap([["Email/set", { destroy: toDelete }, "d"]]);
}

export async function purgeHeld(): Promise<void> {
  const cutoff = Date.now() - 7 * 86_400_000;
  const old = all<{ id: string; email_id: string }>("SELECT id, email_id FROM inbound WHERE status IN ('held', 'failed') AND blob_id IS NOT NULL AND created_at < ?", cutoff);
  if (!old.length) return;
  await jmap([["Email/set", { destroy: old.map((r) => r.email_id) }, "d"]]).catch(() => undefined);
  for (const row of old) run("UPDATE inbound SET blob_id = NULL WHERE id = ?", row.id);
}

let stopped = false;

async function listen(): Promise<void> {
  let delay = 1000;
  while (!stopped) {
    try {
      const s = await getSession();
      const url = s.eventSourceUrl.replace("{types}", "Email").replace("{closeafter}", "no").replace("{ping}", "60");
      const response = await fetch(url, { headers: { Authorization: auth(), Accept: "text/event-stream" } });
      if (!response.ok || !response.body) throw new Error(`EventSource failed with ${response.status}`);
      delay = 1000;
      await processInbox();
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        if (stopped) return;
        buffer += decoder.decode(chunk, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (/^event:\s*state/m.test(block)) void processInbox().catch((e) => console.error("Inbound:", (e as Error).message));
        }
      }
    } catch (error) {
      session = undefined;
      if (!stopped) console.warn("Inbound listener:", (error as Error).message);
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 60_000);
  }
}

export function startInbound(): void {
  if (!config.inboundEnabled || !config.serviceAccount) return;
  void listen();
  setInterval(() => void processInbox().catch(() => undefined), 60_000).unref();
}

export function stopInbound(): void {
  stopped = true;
}
