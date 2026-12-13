import { Resolver } from "node:dns/promises";

export type RecordKind = "mx" | "spf" | "dkim" | "dmarc" | "other";
export type RecordStatus = "ok" | "warn" | "mismatch" | "missing" | "error";

interface ZoneRecord {
  name: string;
  type: string;
  value: string;
}

export interface CheckedRecord {
  kind: RecordKind;
  type: string;
  name: string;
  host: string;
  value: string;
  priority?: number;
  required: boolean;
  status: RecordStatus;
  found: string[];
}

export interface DnsReport {
  domain: string;
  checkedAt: string;
  records: CheckedRecord[];
}

const resolver = new Resolver({ timeout: 3000, tries: 2 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

function stripDot(name: string): string {
  return name.replace(/\.$/, "").toLowerCase();
}

function joinTxt(raw: string): string {
  const parts = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(.)/g, "$1"));
  return parts.length ? parts.join("") : raw.trim();
}

export function parseZone(zone: string): ZoneRecord[] {
  const records: ZoneRecord[] = [];
  const lines = zone.split("\n");
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!.trim();
    if (!line || line.startsWith(";")) continue;
    if (line.includes("(") && !line.includes(")")) {
      while (i + 1 < lines.length && !line.includes(")")) line += " " + lines[++i]!.trim();
    }
    line = line.replace(/[()]/g, " ");
    const match = /^(\S+)\s+(?:\d+\s+)?IN\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const type = match[2]!.toUpperCase();
    const value = type === "TXT" ? joinTxt(match[3]!) : match[3]!.trim().replace(/\s+/g, " ");
    records.push({ name: stripDot(match[1]!), type, value });
  }
  return records;
}

function relativeHost(name: string, domain: string): string {
  if (name === domain) return "@";
  return name.endsWith(`.${domain}`) ? name.slice(0, -domain.length - 1) : `${name}.`;
}

function kindOf(record: ZoneRecord, domain: string): RecordKind {
  if (record.type === "MX") return "mx";
  if (record.type !== "TXT") return "other";
  if (record.name.endsWith("._domainkey." + domain)) return "dkim";
  if (record.name === `_dmarc.${domain}`) return "dmarc";
  if (record.name === domain && /^v=spf1/i.test(record.value)) return "spf";
  return "other";
}

function dnsMissing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "ENODATA" || code === "ENOTFOUND" || code === "NXDOMAIN";
}

function tags(value: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of value.split(";")) {
    const [key, ...rest] = part.split("=");
    if (key?.trim()) map.set(key.trim().toLowerCase(), rest.join("=").replace(/\s+/g, ""));
  }
  return map;
}

function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

async function lookup(record: ZoneRecord): Promise<string[]> {
  switch (record.type) {
    case "TXT":
      return (await resolver.resolveTxt(record.name)).map((chunks) => chunks.join(""));
    case "MX":
      return (await resolver.resolveMx(record.name)).sort((a, b) => a.priority - b.priority).map((mx) => `${mx.priority} ${stripDot(mx.exchange)}`);
    case "CNAME":
      return (await resolver.resolveCname(record.name)).map(stripDot);
    case "SRV":
      return (await resolver.resolveSrv(record.name)).map((srv) => `${srv.priority} ${srv.weight} ${srv.port} ${stripDot(srv.name)}`);
    default:
      return [];
  }
}

function evaluate(record: ZoneRecord, kind: RecordKind, found: string[], mailHost: string): RecordStatus {
  if (record.type === "MX") {
    const expected = stripDot(record.value.split(" ")[1] ?? "");
    const hosts = found.map((f) => f.split(" ")[1]);
    if (!hosts.length) return "missing";
    if (!hosts.includes(expected)) return "mismatch";
    return hosts.every((h) => h === expected) ? "ok" : "warn";
  }
  if (record.type === "CNAME") {
    if (!found.length) return "missing";
    return found.includes(stripDot(record.value)) ? "ok" : "mismatch";
  }
  if (record.type === "SRV") {
    if (!found.length) return "missing";
    const [, , port, target] = record.value.split(" ");
    return found.some((f) => f.endsWith(` ${port} ${stripDot(target ?? "")}`)) ? "ok" : "mismatch";
  }
  const prefix = /^v=[^;\s]+/i.exec(record.value)?.[0].toLowerCase();
  const candidates = prefix ? found.filter((f) => f.toLowerCase().replace(/\s+/g, "").startsWith(prefix.replace(/\s+/g, ""))) : found;
  if (!candidates.length) return "missing";
  if (candidates.some((c) => normalizeSpace(c) === normalizeSpace(record.value))) return candidates.length > 1 && kind === "spf" ? "warn" : "ok";
  if (kind === "spf") {
    if (candidates.length > 1) return "mismatch";
    const mechanisms = candidates[0]!.toLowerCase().split(/\s+/);
    const authorizes = mechanisms.some((m) => m === "mx" || m === "+mx" || m === `a:${mailHost}` || m === `include:${mailHost}`);
    return authorizes ? "warn" : "mismatch";
  }
  if (kind === "dkim") {
    const expected = tags(record.value).get("p");
    return candidates.some((c) => tags(c).get("p") === expected) ? "ok" : "mismatch";
  }
  if (kind === "dmarc") {
    const policy = tags(candidates[0]!).get("p")?.toLowerCase();
    if (policy === "reject" || policy === "quarantine") return "ok";
    return policy === "none" ? "warn" : "mismatch";
  }
  return "mismatch";
}

export async function checkDns(domain: string, zone: string, mailHost: string): Promise<DnsReport> {
  const zoneRecords = parseZone(zone).filter((r) => r.type !== "TLSA" && (r.name === domain || r.name.endsWith(`.${domain}`)));
  const records = await Promise.all(
    zoneRecords.map(async (record): Promise<CheckedRecord> => {
      const kind = kindOf(record, domain);
      let found: string[] = [];
      let status: RecordStatus;
      try {
        found = await lookup(record);
        status = evaluate(record, kind, found, stripDot(mailHost));
      } catch (error) {
        status = dnsMissing(error) ? "missing" : "error";
      }
      const mx = record.type === "MX" ? record.value.split(" ") : null;
      return {
        kind,
        type: record.type,
        name: record.name,
        host: relativeHost(record.name, domain),
        value: mx ? mx.slice(1).join(" ") : record.value,
        priority: mx ? Number(mx[0]) : undefined,
        required: kind !== "other",
        status,
        found,
      };
    }),
  );
  const order: RecordKind[] = ["mx", "spf", "dkim", "dmarc", "other"];
  records.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { domain, checkedAt: new Date().toISOString(), records };
}
