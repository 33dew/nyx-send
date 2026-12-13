import { randomBytes } from "node:crypto";

const isProduction = process.env.NODE_ENV === "production";

function env(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing environment variable ${name}`);
}

function secret(name: string): Buffer {
  const value = process.env[name];
  if (!value) {
    if (isProduction) throw new Error(`${name} is required in production`);
    console.warn(`${name} not set, using a random key: sessions and stored secrets will not survive a restart`);
    return randomBytes(32);
  }
  const key = Buffer.from(value, "hex");
  if (key.length !== 32) throw new Error(`${name} must be 32 bytes encoded as 64 hex characters`);
  return key;
}

const stalwartUrl = env("STALWART_URL", "http://127.0.0.1:8080").replace(/\/$/, "");
const mailHost = env("MAIL_HOST", new URL(stalwartUrl).hostname);

export const config = {
  isProduction,
  port: Number(env("PORT", "8790")),
  host: env("HOST", "127.0.0.1"),
  publicUrl: env("PUBLIC_URL", "http://localhost:5174").replace(/\/$/, ""),
  webDist: env("WEB_DIST", ""),
  databasePath: env("DATABASE_PATH", "nyx-send.db"),
  secretKey: secret("SECRET_KEY"),
  secureCookies: process.env.SECURE_COOKIES ? process.env.SECURE_COOKIES === "true" : isProduction,
  trustProxy: process.env.TRUST_PROXY === "true",
  sessionTtlDays: Number(env("SESSION_TTL_DAYS", "30")),

  stalwartUrl,
  stalwartAdmin: env("STALWART_ADMIN", ""),
  stalwartAdminPassword: env("STALWART_ADMIN_PASSWORD", ""),
  mailHost,

  serviceAccount: env("SERVICE_ACCOUNT", ""),
  servicePassword: env("SERVICE_PASSWORD", ""),
  submitHost: env("SUBMIT_HOST", "127.0.0.1"),
  submitPort: Number(env("SUBMIT_PORT", "587")),
  submitTlsServername: env("SUBMIT_TLS_SERVERNAME", mailHost),
  submitTlsVerify: env("SUBMIT_TLS_VERIFY", isProduction ? "true" : "false") === "true",

  stalwartWebhookToken: env("STALWART_WEBHOOK_TOKEN", ""),
  stalwartWebhookUrl: env("STALWART_WEBHOOK_URL", ""),

  smtpPort: Number(env("SMTP_PORT", "0")),
  smtpHost: env("SMTP_HOST", "0.0.0.0"),
  smtpTlsKey: env("SMTP_TLS_KEY", ""),
  smtpTlsCert: env("SMTP_TLS_CERT", ""),
  smtpPublicHost: env("SMTP_PUBLIC_HOST", mailHost),

  inboundEnabled: env("INBOUND_ENABLED", "true") === "true",
  forwardSpam: env("FORWARD_SPAM", "false") === "true",

  bootstrapEmail: env("ADMIN_EMAIL", ""),
  bootstrapPassword: env("ADMIN_PASSWORD", ""),

  nyxMailUrl: env("NYX_MAIL_URL", "").replace(/\/$/, ""),
  logRetentionDays: Number(env("LOG_RETENTION_DAYS", "30")),
  maxRecipients: Number(env("MAX_RECIPIENTS", "50")),
  allowUnverified: env("ALLOW_UNVERIFIED_DOMAINS", isProduction ? "false" : "true") === "true",
};
