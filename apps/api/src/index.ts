import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { bootstrapAdmin } from "./auth.ts";
import { config } from "./config.ts";
import { constantEquals } from "./crypto.ts";
import { recheckPending } from "./domains.ts";
import { pruneLogs, sendDueScheduled } from "./emails.ts";
import { handleStalwartEvents } from "./events.ts";
import { purgeHeld, startInbound, stopInbound } from "./inbound.ts";
import { closeTransport } from "./mailer.ts";
import { api } from "./routes/api.ts";
import { panel } from "./routes/panel.ts";
import { startSmtp } from "./smtp.ts";
import { flush } from "./webhooks.ts";

const app = new Hono();

app.use("*", secureHeaders({ crossOriginResourcePolicy: false }));

app.get("/health", (c) => c.json({ ok: true }));

app.post("/internal/stalwart", bodyLimit({ maxSize: 5 * 1024 * 1024 }), async (c) => {
  const token = c.req.header("X-Nyx-Send-Token") ?? "";
  if (!config.stalwartWebhookToken || !constantEquals(token, config.stalwartWebhookToken)) return c.json({ error: "unauthorized" }, 401);
  const payload = JSON.parse((await c.req.text()).replace(/"(queueId|spanId)":(\d+)/g, '"$1":"$2"'));
  if (process.env.DEBUG_EVENTS === "true") console.log(JSON.stringify(payload));
  const handled = handleStalwartEvents(payload);
  return c.json({ handled });
});

app.route("/v1", api);
app.route("/api", panel);

if (config.webDist) {
  const dist = resolve(config.webDist);
  const indexFile = join(dist, "index.html");
  if (!existsSync(indexFile)) throw new Error(`WEB_DIST has no index.html: ${dist}`);
  const index = readFileSync(indexFile, "utf8");
  const root = relative(process.cwd(), dist) || ".";
  app.use(
    "/assets/*",
    serveStatic({ root, onFound: (_path, c) => c.header("Cache-Control", "public, max-age=31536000, immutable") }),
  );
  app.use("*", serveStatic({ root, onFound: (path, c) => (path.endsWith(".html") ? c.header("Cache-Control", "no-cache") : undefined) }));
  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/v1/")) return c.json({ error: "not_found" }, 404);
    c.header("Cache-Control", "no-cache");
    return c.html(index);
  });
}

await bootstrapAdmin();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Nyx Send API listening on http://${info.address}:${info.port}`);
});
const smtp = startSmtp();
startInbound();

const timers = [
  setInterval(() => void sendDueScheduled().catch((e) => console.error("Scheduler:", e)), 5_000),
  setInterval(() => void flush().catch((e) => console.error("Webhooks:", e)), 5_000),
  setInterval(() => void recheckPending().catch(() => undefined), 5 * 60_000),
  setInterval(() => {
    pruneLogs();
    void purgeHeld().catch(() => undefined);
  }, 3_600_000),
];

function shutdown() {
  timers.forEach(clearInterval);
  stopInbound();
  smtp?.close();
  closeTransport();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
