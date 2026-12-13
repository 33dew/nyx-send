import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = (process.env.STALWART_URL ?? "http://localhost:18080").replace(/\/$/, "");
const container = process.env.STALWART_CONTAINER ?? "nyxsend-stalwart";
const mailpitHost = process.env.MAILPIT_HOST ?? "nyxsend-mailpit";
const [user, password] = (process.env.STALWART_RECOVERY_ADMIN ?? "recovery:dev-recovery-pass").split(":") as [string, string];
const domain = process.env.DEV_DOMAIN ?? "nyxsend.test";
const hostname = `mail.${domain}`;
const envFile = process.env.ENV_FILE ?? join(root, "apps/api/.env");
const auth = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
const USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"];

let accountId = "";

function step(message: string) {
  console.log(`• ${message}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitReady(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    const response = await fetch(`${url}/jmap/session`, { headers: { Authorization: auth } }).catch(() => null);
    if (response?.ok) {
      const session = (await response.json()) as { primaryAccounts: Record<string, string> };
      accountId = session.primaryAccounts["urn:stalwart:jmap"] ?? "";
      if (accountId) return;
    }
    await sleep(1000);
  }
  throw new Error(`Stalwart is not answering on ${url}. Start it with: docker compose -f dev/compose.yaml up -d`);
}

type Args = Record<string, unknown>;

async function call(method: string, args: Args): Promise<Args> {
  const response = await fetch(`${url}/jmap/`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ using: USING, methodCalls: [[method, { accountId, ...args }, "0"]] }),
  });
  if (!response.ok) throw new Error(`${method} failed with HTTP ${response.status}`);
  const [[name, result]] = ((await response.json()) as { methodResponses: [string, Args, string][] }).methodResponses as [[string, Args, string]];
  if (name === "error") throw new Error(`${method}: ${JSON.stringify(result)}`);
  const failed = (result.notCreated ?? result.notUpdated) as Args | undefined;
  if (failed && Object.keys(failed).length) throw new Error(`${method}: ${JSON.stringify(failed)}`);
  return result;
}

async function list<T>(type: string, ids?: string[]): Promise<T[]> {
  return (await call(`${type}/get`, ids ? { ids } : {})).list as T[];
}

async function restart(): Promise<void> {
  step(`Restarting ${container}`);
  execFileSync("docker", ["restart", container], { stdio: "ignore" });
  await sleep(2000);
  await waitReady();
}

async function main() {
  step(`Waiting for Stalwart on ${url}`);
  await waitReady();

  const bootstrap = await list<Args>("x:Bootstrap");
  if (bootstrap.length) {
    step(`First run: finishing setup with hostname ${hostname} and domain ${domain}`);
    await call("x:Bootstrap/set", { update: { singleton: { defaultHostname: hostname, defaultDomain: domain, requestTlsCertificate: false } } });
    await restart();
  } else {
    step("Stalwart is already set up");
  }

  const domains = await list<{ id: string; name: string }>("x:Domain");
  if (!domains.some((d) => d.name === domain)) {
    step(`Adding domain ${domain}`);
    await call("x:Domain/set", { create: { d: { name: domain } } });
  }

  let needsRestart = false;
  const listeners = await list<{ bind: Record<string, boolean> }>("x:NetworkListener");
  if (!listeners.some((l) => Object.keys(l.bind ?? {}).some((b) => b.endsWith(":587")))) {
    step("Adding the submission listener on port 587");
    await call("x:NetworkListener/set", { create: { l: { name: "submission", bind: { "[::]:587": true }, protocol: "smtp", useTls: true, implicitTls: false } } });
    needsRestart = true;
  }

  const routes = await list<{ name: string }>("x:MtaRoute");
  if (!routes.some((r) => r.name === "mailpit")) {
    step(`Adding a relay route to Mailpit (${mailpitHost}:1025)`);
    await call("x:MtaRoute/set", { create: { r: { "@type": "Relay", name: "mailpit", host: mailpitHost, port: 1025, implicitTls: false } } });
  }

  step("Sending all outgoing mail to Mailpit");
  await call("x:MtaOutboundStrategy/set", {
    update: { singleton: { route: { match: { "0": { if: "is_local_domain(rcpt_domain)", then: "'local'" } }, else: "'mailpit'" } } },
  });
  await call("x:Action/set", { create: { a: { "@type": "ReloadSettings" } } });
  if (needsRestart) await restart();

  if (existsSync(envFile)) {
    step(`${envFile} already exists, leaving it as it is`);
  } else {
    step(`Writing ${envFile}`);
    const secret = (n: number) => randomBytes(n).toString("hex");
    const example = readFileSync(join(root, "apps/api/.env.example"), "utf8");
    const values: Record<string, string> = {
      SECRET_KEY: secret(32),
      STALWART_URL: url,
      STALWART_ADMIN: user,
      STALWART_ADMIN_PASSWORD: password,
      MAIL_HOST: hostname,
      SERVICE_ACCOUNT: `nyxsend@${domain}`,
      SERVICE_PASSWORD: `Dev-${secret(12)}`,
      STALWART_WEBHOOK_TOKEN: secret(24),
    };
    const content = example.replace(/^([A-Z_]+)=(.*)$/gm, (line, key: string) => (key in values ? `${key}=${values[key]}` : line));
    writeFileSync(envFile, content);
  }

  console.log("\nDone. Next: pnpm -C apps/api setup && pnpm dev");
}

main().catch((error: Error) => {
  console.error(`Dev setup failed: ${error.message}`);
  process.exit(1);
});
