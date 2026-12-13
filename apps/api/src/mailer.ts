import nodemailer, { type Transporter } from "nodemailer";
import type SMTPPool from "nodemailer/lib/smtp-pool/index.js";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import type Mail from "nodemailer/lib/mailer/index.js";
import { config } from "./config.ts";

let transport: Transporter<SMTPPool.SentMessageInfo> | undefined;

function transporter() {
  transport ??= nodemailer.createTransport({
    host: config.submitHost,
    port: config.submitPort,
    secure: config.submitPort === 465,
    requireTLS: config.submitPort !== 465,
    auth: { user: config.serviceAccount, pass: config.servicePassword },
    tls: { servername: config.submitTlsServername, rejectUnauthorized: config.submitTlsVerify },
    pool: true,
    maxConnections: 4,
    maxMessages: 10,
  } satisfies SMTPPool.Options);
  return transport;
}

export interface Attachment {
  filename: string;
  content: Buffer;
  contentType?: string;
  cid?: string;
}

export interface OutgoingMessage {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  html?: string | null;
  text?: string | null;
  headers?: Record<string, string>;
  attachments?: Attachment[];
  messageId: string;
  envelopeFrom?: string;
}

export interface SubmitResult {
  queueId: string | null;
  response: string;
  accepted: string[];
  rejected: string[];
}

export class SubmitError extends Error {
  permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.permanent = permanent;
  }
}

export function parseQueueId(response: string): string | null {
  const match = /queued with id ([0-9a-f]+)/i.exec(response);
  if (!match) return null;
  try {
    return BigInt(`0x${match[1]}`).toString();
  } catch {
    return null;
  }
}

export function addressOnly(value: string): string {
  const match = /<([^>]+)>\s*$/.exec(value);
  return (match ? match[1]! : value).trim();
}

export function domainOf(address: string): string {
  return addressOnly(address).split("@").pop()!.toLowerCase();
}

function wrapError(error: unknown): SubmitError {
  const e = error as { responseCode?: number; response?: string; message?: string };
  const code = e.responseCode ?? 0;
  return new SubmitError(e.response ?? e.message ?? "SMTP submission failed", code >= 500 && code < 600);
}

function result(info: SMTPTransport.SentMessageInfo | SMTPPool.SentMessageInfo): SubmitResult {
  return {
    queueId: parseQueueId(info.response),
    response: info.response,
    accepted: (info.accepted ?? []).map(String),
    rejected: (info.rejected ?? []).map(String),
  };
}

async function withRetry(send: () => Promise<SMTPPool.SentMessageInfo>): Promise<SubmitResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return result(await send());
    } catch (error) {
      const e = error as { responseCode?: number };
      const transient = !e.responseCode || (e.responseCode >= 400 && e.responseCode < 500);
      if (attempt >= 2 || !transient) throw wrapError(error);
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
}

export async function submit(message: OutgoingMessage): Promise<SubmitResult> {
  const options: Mail.Options = {
    from: message.from,
    to: message.to,
    cc: message.cc.length ? message.cc : undefined,
    bcc: message.bcc.length ? message.bcc : undefined,
    replyTo: message.replyTo.length ? message.replyTo : undefined,
    subject: message.subject,
    html: message.html ?? undefined,
    text: message.text ?? undefined,
    headers: message.headers,
    messageId: message.messageId,
    attachments: message.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, cid: a.cid })),
    envelope: {
      from: message.envelopeFrom ?? addressOnly(message.from),
      to: [...message.to, ...message.cc, ...message.bcc].map(addressOnly),
    },
  };
  return withRetry(() => transporter().sendMail(options));
}

export async function submitRaw(envelope: { from: string; to: string[] }, raw: Buffer | string): Promise<SubmitResult> {
  return withRetry(() => transporter().sendMail({ envelope, raw }));
}

export async function verifySubmission(): Promise<void> {
  await transporter().verify();
}

export function closeTransport(): void {
  transport?.close();
  transport = undefined;
}
