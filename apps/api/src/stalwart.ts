import { config } from "./config.ts";

const USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"];

export type Invocation = [string, Record<string, unknown>, string];

export class StalwartError extends Error {
  type: string | undefined;
  constructor(message: string, type?: string) {
    super(message);
    this.type = type;
  }
}

interface SetError {
  type?: string;
  description?: string;
  validationErrors?: { type: string; property: string }[];
}

let adminAccountId: string | undefined;

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

async function accountId(): Promise<string> {
  if (adminAccountId) return adminAccountId;
  const response = await fetch(`${config.stalwartUrl}/jmap/session`, {
    headers: { Authorization: basic(config.stalwartAdmin, config.stalwartAdminPassword) },
  });
  if (!response.ok) throw new StalwartError(`Stalwart session failed with ${response.status}`);
  const body = (await response.json()) as { primaryAccounts: Record<string, string> };
  const id = body.primaryAccounts["urn:stalwart:jmap"];
  if (!id) throw new StalwartError("The Stalwart admin account has no management access");
  adminAccountId = id;
  return id;
}

export async function call(calls: Invocation[]): Promise<Record<string, Record<string, unknown>>> {
  const id = await accountId();
  const methodCalls = calls.map(([name, args, tag]) => [name, { accountId: id, ...args }, tag]);
  const response = await fetch(`${config.stalwartUrl}/jmap/`, {
    method: "POST",
    headers: {
      Authorization: basic(config.stalwartAdmin, config.stalwartAdminPassword),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ using: USING, methodCalls }),
  });
  if (!response.ok) throw new StalwartError(`Stalwart request failed with ${response.status}`);
  const body = (await response.json()) as { methodResponses: [string, Record<string, unknown>, string][] };
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, result, tag] of body.methodResponses) {
    if (name === "error") throw new StalwartError(String(result.description ?? result.type ?? "Stalwart error"), result.type as string);
    out[tag] = result;
  }
  return out;
}

function describe(error: SetError): string {
  if (error.validationErrors?.length) {
    return error.validationErrors.map((v) => `${v.property}: ${v.type}`).join(", ");
  }
  return error.description ?? error.type ?? "Operation failed";
}

function checkSet(result: Record<string, unknown> | undefined): { created: Record<string, { id: string }> } {
  const set = (result ?? {}) as {
    created?: Record<string, { id: string }>;
    notCreated?: Record<string, SetError>;
    notUpdated?: Record<string, SetError>;
    notDestroyed?: Record<string, SetError>;
  };
  const failure = Object.values(set.notCreated ?? {})[0] ?? Object.values(set.notUpdated ?? {})[0] ?? Object.values(set.notDestroyed ?? {})[0];
  if (failure) throw new StalwartError(describe(failure), failure.type);
  return { created: set.created ?? {} };
}

async function set(type: string, args: Record<string, unknown>) {
  const result = await call([[`x:${type}/set`, args, "s"]]);
  return checkSet(result.s);
}

async function get<T>(type: string, args: Record<string, unknown> = {}): Promise<T[]> {
  const result = await call([[`x:${type}/get`, args, "g"]]);
  return (result.g?.list ?? []) as T[];
}

export interface StalwartDomain {
  id: string;
  name: string;
  catchAllAddress: string | null;
  dnsZoneFile?: string;
}

export interface Alias {
  name: string;
  domainId: string;
  enable?: boolean;
  description?: string | null;
}

export interface StalwartAccount {
  id: string;
  name: string;
  domainId: string;
  emailAddress: string;
  description: string | null;
  quotas: Record<string, number>;
  usedDiskQuota: number;
  aliases: Record<string, Alias>;
}

export async function listDomains(): Promise<StalwartDomain[]> {
  return get<StalwartDomain>("Domain", { properties: ["id", "name", "catchAllAddress"] });
}

export async function findDomain(name: string): Promise<StalwartDomain | undefined> {
  const lower = name.toLowerCase();
  return (await listDomains()).find((d) => d.name.toLowerCase() === lower);
}

export async function createDomain(name: string): Promise<string> {
  const { created } = await set("Domain", { create: { d: { name } } });
  const id = created.d?.id;
  if (!id) throw new StalwartError("Stalwart did not return a domain id");
  return id;
}

export async function destroyDomain(id: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await call([["x:Domain/set", { destroy: [id] }, "s"]]);
    const failure = (result.s?.notDestroyed as Record<string, SetError & { linkedObjects?: { object: string; id: string }[] }> | undefined)?.[id];
    if (!failure) return;
    const linked = failure.linkedObjects ?? [];
    const keys = linked.filter((o) => o.object === "DkimSignature").map((o) => o.id);
    if (failure.type !== "objectIsLinked" || !keys.length || keys.length !== linked.length || attempt > 0) {
      throw new StalwartError(describe(failure), failure.type);
    }
    await set("DkimSignature", { destroy: keys });
  }
}

export async function domainZone(id: string): Promise<string> {
  const [domain] = await get<StalwartDomain>("Domain", { ids: [id], properties: ["id", "name", "dnsZoneFile"] });
  return domain?.dnsZoneFile ?? "";
}

export async function setCatchAll(domainId: string, address: string | null): Promise<void> {
  await set("Domain", { update: { [domainId]: { catchAllAddress: address } } });
}

const ACCOUNT_PROPS = ["id", "name", "domainId", "emailAddress", "description", "quotas", "usedDiskQuota", "aliases"];

export async function getAccounts(ids?: string[]): Promise<StalwartAccount[]> {
  if (ids && !ids.length) return [];
  if (ids) return get<StalwartAccount>("Account", { ids, properties: ACCOUNT_PROPS });
  const result = await call([
    ["x:Account/query", {}, "q"],
    ["x:Account/get", { "#ids": { resultOf: "q", name: "x:Account/query", path: "/ids" }, properties: ACCOUNT_PROPS }, "g"],
  ]);
  return (result.g?.list ?? []) as StalwartAccount[];
}

export async function findAccount(email: string): Promise<StalwartAccount | undefined> {
  const lower = email.toLowerCase();
  return (await getAccounts()).find((a) => a.emailAddress.toLowerCase() === lower);
}

export async function createAccount(input: {
  name: string;
  domainId: string;
  password: string;
  description?: string;
  quota?: number | null;
}): Promise<string> {
  const { created } = await set("Account", {
    create: {
      a: {
        "@type": "User",
        name: input.name,
        domainId: input.domainId,
        description: input.description ?? null,
        credentials: { "0": { "@type": "Password", secret: input.password } },
        ...(input.quota ? { quotas: { maxDiskQuota: input.quota } } : {}),
      },
    },
  });
  const id = created.a?.id;
  if (!id) throw new StalwartError("Stalwart did not return an account id");
  return id;
}

export async function updateAccount(id: string, patch: Record<string, unknown>): Promise<void> {
  await set("Account", { update: { [id]: patch } });
}

export async function setAccountPassword(id: string, password: string): Promise<void> {
  await updateAccount(id, { credentials: { "0": { "@type": "Password", secret: password } } });
}

export async function destroyAccount(id: string): Promise<void> {
  await set("Account", { destroy: [id] });
}

export async function setAliases(accountId: string, aliases: Alias[]): Promise<void> {
  const map: Record<string, Alias> = {};
  aliases.forEach((alias, index) => {
    map[String(index)] = alias;
  });
  await updateAccount(accountId, { aliases: map });
}

export async function invalidateCaches(): Promise<void> {
  await set("Action", { create: { a: { "@type": "InvalidateCaches" }, b: { "@type": "InvalidateNegativeCaches" } } }).catch(() => undefined);
}

export async function reloadSettings(): Promise<void> {
  await set("Action", { create: { a: { "@type": "ReloadSettings" } } });
}

interface Expression {
  match: Record<string, { if: string; then: string }>;
  else: string;
}

export async function ensureSenderException(serviceAddress: string): Promise<boolean> {
  const [auth] = await get<{ mustMatchSender: Expression }>("MtaStageAuth", { ids: ["singleton"] });
  const current = auth?.mustMatchSender ?? { match: {}, else: "true" };
  const condition = `authenticated_as == '${serviceAddress}'`;
  const rules = Object.values(current.match);
  if (rules.some((rule) => rule.if === condition && rule.then === "false")) return false;
  const match: Expression["match"] = { "0": { if: condition, then: "false" } };
  rules.forEach((rule, index) => {
    match[String(index + 1)] = rule;
  });
  await set("MtaStageAuth", { update: { singleton: { mustMatchSender: { match, else: current.else } } } });
  return true;
}

export const WEBHOOK_EVENTS = [
  "queue.authenticated-message-queued",
  "queue.message-queued",
  "queue.rescheduled",
  "delivery.delivered",
  "delivery.rcpt-to-rejected",
  "delivery.rcpt-to-failed",
  "delivery.message-rejected",
  "delivery.dsn-perm-fail",
  "delivery.dsn-temp-fail",
  "delivery.double-bounce",
  "delivery.completed",
];

interface StalwartWebhook {
  id: string;
  url: string;
}

export async function ensureWebhook(url: string, token: string): Promise<"created" | "updated"> {
  const hooks = await get<StalwartWebhook>("WebHook");
  const existing = hooks.find((hook) => hook.url === url);
  const body = {
    url,
    enable: true,
    throttle: 1000,
    timeout: 10000,
    httpAuth: { "@type": "Unauthenticated" },
    httpHeaders: { "X-Nyx-Send-Token": token },
    events: Object.fromEntries(WEBHOOK_EVENTS.map((event) => [event, true])),
    eventsPolicy: "include",
  };
  if (existing) {
    await set("WebHook", { update: { [existing.id]: body } });
    return "updated";
  }
  await set("WebHook", { create: { w: body } });
  return "created";
}
