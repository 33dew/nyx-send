import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import net from "node:net";
import tls from "node:tls";

const BASE = process.env.E2E_BASE ?? "http://localhost:8790";
const MAILPIT = process.env.E2E_MAILPIT ?? "http://localhost:18025";
const STALWART_SMTP = Number(process.env.E2E_STALWART_SMTP ?? 12525);
const RELAY_PORT = Number(process.env.SMTP_PORT ?? 2587);
const ADMIN = { email: process.env.ADMIN_EMAIL ?? "admin@nyxsend.test", password: process.env.ADMIN_PASSWORD ?? "admin-dev-pass" };
const DOMAIN = `e2e-${Date.now().toString(36)}.test`;

let cookie = "";
let key = "";
let domainId = "";
let keyId = "";
const templateIds: string[] = [];

async function panel<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0]!;
  return { status: response.status, data: (await response.json().catch(() => ({}))) as T };
}

async function v1<T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const response = await fetch(`${BASE}/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json().catch(() => ({}))) as T };
}

interface MailpitMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
  From: { Address: string };
}

async function mailpit(predicate: (m: MailpitMessage) => boolean, timeout = 15_000): Promise<MailpitMessage> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/messages?limit=200`)).json()) as { messages: MailpitMessage[] };
    const found = list.messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Message did not arrive in Mailpit");
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeout = 15_000): Promise<T> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await fn();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Timed out");
}

function smtpSession(port: number, commands: string[], secure = false): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const replies: string[] = [];
    const socket: net.Socket = secure ? tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }) : net.connect(port, "127.0.0.1");
    let buffer = "";
    let index = -1;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      while (/^\d{3} .*\r\n/m.test(buffer)) {
        const match = /^(?:\d{3}-.*\r\n)*\d{3} .*\r\n/.exec(buffer);
        if (!match) break;
        buffer = buffer.slice(match[0].length);
        replies.push(match[0].trim());
        index++;
        if (index < commands.length) socket.write(commands[index] + "\r\n");
        else socket.end();
      }
    });
    socket.on("end", () => resolve(replies));
    socket.on("error", reject);
  });
}

async function deliverInbound(subject: string): Promise<void> {
  const row = await waitFor(async () => {
    const { data } = await panel<{ data: { id: string; subject: string; status: string; can_release: boolean }[] }>("GET", `/inbound?domain=${domainId}`);
    return data.data.find((r) => r.subject === subject && r.status !== "received");
  }, 20_000);
  if (row.status === "held") {
    const released = await panel("POST", `/inbound/${row.id}/release`);
    assert.equal(released.status, 200, JSON.stringify(released.data));
  } else {
    assert.equal(row.status, "forwarded");
  }
}

describe("nyx send", () => {
  before(async () => {
    const login = await panel("POST", "/auth/login", ADMIN);
    assert.equal(login.status, 200, "admin login");
    const domain = await panel<{ id: string; records: { record: string }[] }>("POST", "/domains", { name: DOMAIN });
    assert.equal(domain.status, 201, JSON.stringify(domain.data));
    domainId = domain.data.id;
    const created = await panel<{ id: string; token: string }>("POST", "/api-keys", { name: "e2e" });
    key = created.data.token;
    keyId = created.data.id;
    assert.match(key, /^ns_/);
  });

  after(async () => {
    for (const id of templateIds) await panel("DELETE", `/templates/${id}`);
    if (domainId) await panel("DELETE", `/domains/${domainId}`);
    if (keyId) await panel("DELETE", `/api-keys/${keyId}`);
  });

  test("domain has DKIM, SPF, MX and DMARC records", async () => {
    const { data } = await v1<{ records: { record: string }[] }>("GET", `/domains/${domainId}`);
    const kinds = new Set(data.records.map((r) => r.record));
    for (const kind of ["MX", "SPF", "DKIM", "DMARC"]) assert.ok(kinds.has(kind), `missing ${kind}`);
  });

  test("sends over the API and tracks delivery", async () => {
    const subject = `API ${Date.now()}`;
    const sent = await v1<{ id: string }>("POST", "/emails", {
      from: `Sklep <hello@${DOMAIN}>`,
      to: ["anna@gmail.com"],
      subject,
      html: "<p>Witaj <b>Anna</b></p>",
      tags: [{ name: "kind", value: "welcome" }],
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const message = await mailpit((m) => m.Subject === subject);
    assert.equal(message.From.Address, `hello@${DOMAIN}`);
    const headers = (await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}/headers`)).json()) as Record<string, string[]>;
    assert.ok(headers["Dkim-Signature"]?.some((h) => h.includes(`d=${DOMAIN}`)), "signed with the domain's DKIM key");
    const status = await waitFor(async () => {
      const { data } = await v1<{ last_event: string }>("GET", `/emails/${sent.data.id}`);
      return data.last_event === "delivered" ? data.last_event : undefined;
    });
    assert.equal(status, "delivered");
  });

  test("idempotency key returns the same email", async () => {
    const body = { from: `hello@${DOMAIN}`, to: "x@example.com", subject: "Idem", text: "x" };
    const a = await v1<{ id: string }>("POST", "/emails", body, { "Idempotency-Key": `idem-${DOMAIN}` });
    const b = await v1<{ id: string }>("POST", "/emails", body, { "Idempotency-Key": `idem-${DOMAIN}` });
    assert.equal(a.data.id, b.data.id);
  });

  test("rejects a from address on someone else's domain", async () => {
    const sent = await v1<{ name: string }>("POST", "/emails", { from: "ceo@gmail.com", to: "x@example.com", subject: "x", text: "x" });
    assert.equal(sent.status, 403);
    assert.equal(sent.data.name, "invalid_from_address");
  });

  test("validates input", async () => {
    const missing = await v1<{ name: string }>("POST", "/emails", { from: `hello@${DOMAIN}`, subject: "x", text: "x" });
    assert.equal(missing.status, 422);
    const bad = await v1("POST", "/emails", { from: `hello@${DOMAIN}`, to: "not-an-address", subject: "x", text: "x" });
    assert.equal(bad.status, 422);
    const noKey = await fetch(`${BASE}/v1/emails`, { method: "POST", body: "{}" });
    assert.equal(noKey.status, 401);
  });

  test("renders templates with variables and sections", async () => {
    const created = await v1<{ id: string }>("POST", "/templates", {
      name: "Order",
      alias: `order-${Date.now().toString(36)}`,
      subject: "Zamówienie {{number}}",
      html: "<p>Cześć {{name|\"kliencie\"}}</p><ul>{{#items}}<li>{{title}} × {{qty}}</li>{{/items}}</ul><p>{{note}}</p>",
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    templateIds.push(created.data.id);
    const sent = await v1<{ id: string }>("POST", "/emails", {
      from: `shop@${DOMAIN}`,
      to: "buyer@example.com",
      template: { id: created.data.id, variables: { number: "#42", items: [{ title: "Kubek", qty: 2 }], note: "<script>x</script>" } },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const { data } = await v1<{ subject: string; html: string; text: string }>("GET", `/emails/${sent.data.id}`);
    assert.equal(data.subject, "Zamówienie #42");
    assert.ok(data.html.includes("Cześć kliencie"));
    assert.ok(data.html.includes("<li>Kubek × 2</li>"));
    assert.ok(data.html.includes("&lt;script&gt;"), "variables are escaped");
    assert.ok(data.text.includes("Kubek × 2"), "text version generated");
  });

  test("schedules and cancels", async () => {
    const sent = await v1<{ id: string }>("POST", "/emails", {
      from: `hello@${DOMAIN}`,
      to: "later@example.com",
      subject: "Later",
      text: "x",
      scheduled_at: "in 1 hour",
    });
    const before = await v1<{ last_event: string }>("GET", `/emails/${sent.data.id}`);
    assert.equal(before.data.last_event, "scheduled");
    const cancel = await v1("POST", `/emails/${sent.data.id}/cancel`);
    assert.equal(cancel.status, 200);
    const after = await v1<{ last_event: string }>("GET", `/emails/${sent.data.id}`);
    assert.equal(after.data.last_event, "canceled");
  });

  test("sends through the SMTP relay with an API key", async () => {
    const subject = `SMTP ${Date.now()}`;
    const auth = Buffer.from(`\0nyxsend\0${key}`).toString("base64");
    const replies = await smtpSession(RELAY_PORT, [
      "EHLO test",
      `AUTH PLAIN ${auth}`,
      `MAIL FROM:<app@${DOMAIN}>`,
      "RCPT TO:<smtp-user@example.com>",
      "DATA",
      `From: App <app@${DOMAIN}>\r\nTo: smtp-user@example.com\r\nSubject: ${subject}\r\n\r\nHello over SMTP\r\n.`,
      "QUIT",
    ]);
    assert.ok(replies.some((r) => r.startsWith("250") && r.includes("queued")), replies.join(" | "));
    await mailpit((m) => m.Subject === subject);
    const denied = await smtpSession(RELAY_PORT, ["EHLO test", `AUTH PLAIN ${auth}`, "MAIL FROM:<boss@gmail.com>", "QUIT"]);
    assert.ok(denied.some((r) => r.startsWith("550")), denied.join(" | "));
  });

  test("forwards mail for an address on the domain", async () => {
    const rule = await panel<{ id: string }>("POST", `/domains/${domainId}/forwards`, { local_part: "kontakt", destinations: ["owner@gmail.com"] });
    assert.equal(rule.status, 201, JSON.stringify(rule.data));
    const subject = `Forward ${Date.now()}`;
    await smtpSession(STALWART_SMTP, [
      "EHLO outside.example",
      "MAIL FROM:<client@outside.example>",
      `RCPT TO:<kontakt@${DOMAIN}>`,
      "DATA",
      `From: Client <client@outside.example>\r\nTo: kontakt@${DOMAIN}\r\nSubject: ${subject}\r\nMessage-ID: <${Date.now()}@outside.example>\r\nDate: ${new Date().toUTCString()}\r\n\r\nDzień dobry, mam pytanie.\r\n.`,
      "QUIT",
    ]);
    await deliverInbound(subject);
    const message = await mailpit((m) => m.Subject === subject, 20_000);
    assert.equal(message.From.Address, "client@outside.example", "keeps the original sender");
  });

  test("catch-all forwards unknown addresses", async () => {
    const rule = await panel("POST", `/domains/${domainId}/forwards`, { local_part: "*", destinations: ["catchall@gmail.com"] });
    assert.equal(rule.status, 201, JSON.stringify(rule.data));
    const subject = `Catch ${Date.now()}`;
    await smtpSession(STALWART_SMTP, [
      "EHLO outside.example",
      "MAIL FROM:<client@outside.example>",
      `RCPT TO:<random-${Date.now()}@${DOMAIN}>`,
      "DATA",
      `From: client@outside.example\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\n\r\nhej\r\n.`,
      "QUIT",
    ]);
    await deliverInbound(subject);
    await mailpit((m) => m.Subject === subject, 20_000);
  });

  test("creates a mailbox with working credentials", async () => {
    const created = await panel<{ mailbox: { address: string }; password: string }>("POST", `/domains/${domainId}/mailboxes`, { local_part: "jan", name: "Jan" });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.mailbox.address, `jan@${DOMAIN}`);
    const response = await fetch(`${process.env.STALWART_URL ?? "http://localhost:18080"}/jmap/session`, {
      headers: { Authorization: `Basic ${Buffer.from(`jan@${DOMAIN}:${created.data.password}`).toString("base64")}` },
    });
    assert.equal(response.status, 200, "mailbox credentials work");
    const conflict = await panel("POST", `/domains/${domainId}/forwards`, { local_part: "jan", destinations: ["x@gmail.com"] });
    assert.equal(conflict.status, 409, "cannot forward an address that is a mailbox");
  });

  test("webhooks are signed", async () => {
    const created = await panel<{ id: string }>("POST", "/webhooks", { url: "http://127.0.0.1:9/hook", events: ["email.sent"] });
    assert.equal(created.status, 201);
    const list = await panel<{ data: { id: string; secret: string }[] }>("GET", "/webhooks");
    assert.match(list.data.data.find((w) => w.id === created.data.id)!.secret, /^whsec_/);
    await panel("DELETE", `/webhooks/${created.data.id}`);
  });

  test("removing the domain cleans up Stalwart", async () => {
    const removed = await panel("DELETE", `/domains/${domainId}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    const gone = await v1("GET", `/domains/${domainId}`);
    assert.equal(gone.status, 404);
    domainId = "";
  });
});
