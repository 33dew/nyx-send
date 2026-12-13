import { readFileSync } from "node:fs";
import { simpleParser, type AddressObject } from "mailparser";
import { SMTPServer, type SMTPServerSession } from "smtp-server";
import { authenticateKey, type ApiKey, type User } from "./auth.ts";
import { config } from "./config.ts";
import { ApiError, domainForAddress, sendRaw } from "./emails.ts";

interface Session extends SMTPServerSession {
  user: unknown;
}

const MAX_SIZE = 40 * 1024 * 1024;

function addresses(value: AddressObject | AddressObject[] | undefined): string[] {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((group) => group.value.map((a) => (a.name ? `${a.name} <${a.address}>` : (a.address ?? "")))).filter(Boolean);
}

function smtpError(message: string, code: number): Error {
  const error = new Error(message) as Error & { responseCode: number };
  error.responseCode = code;
  return error;
}

export function startSmtp(): SMTPServer | null {
  if (!config.smtpPort) return null;
  const tls = config.smtpTlsKey && config.smtpTlsCert;
  const server = new SMTPServer({
    name: config.smtpPublicHost,
    banner: "Nyx Send",
    size: MAX_SIZE,
    authMethods: ["PLAIN", "LOGIN"],
    authOptional: false,
    allowInsecureAuth: !config.isProduction && !tls,
    disabledCommands: tls ? [] : ["STARTTLS"],
    ...(tls ? { key: readFileSync(config.smtpTlsKey), cert: readFileSync(config.smtpTlsCert) } : {}),
    socketTimeout: 60_000,
    onAuth(auth, _session, callback) {
      const result = auth.password ? authenticateKey(auth.password) : null;
      if (!result) return callback(smtpError("Invalid API key. Use any username and your API key as the password.", 535));
      callback(null, { user: result });
    },
    onMailFrom(address, session, callback) {
      const { user, apiKey } = (session as Session).user as { user: User; apiKey: ApiKey };
      const domain = domainForAddress(user, address.address);
      if (!domain || (apiKey.domain_id && apiKey.domain_id !== domain.id)) {
        return callback(smtpError(`You cannot send from ${address.address}`, 550));
      }
      callback();
    },
    onRcptTo(_address, session, callback) {
      if (session.envelope.rcptTo.length >= config.maxRecipients) return callback(smtpError("Too many recipients", 452));
      callback();
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_SIZE) chunks.push(chunk);
      });
      stream.on("end", async () => {
        if (size > MAX_SIZE) return callback(smtpError("Message too large", 552));
        const raw = Buffer.concat(chunks);
        const { user, apiKey } = (session as Session).user as { user: User; apiKey: ApiKey };
        try {
          const parsed = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
          const mailFrom = session.envelope.mailFrom;
          const result = await sendRaw(
            { user, apiKey, source: "smtp" },
            {
              envelopeFrom: mailFrom ? mailFrom.address : "",
              recipients: session.envelope.rcptTo.map((r) => r.address),
              raw,
              from: addresses(parsed.from)[0] ?? "",
              to: addresses(parsed.to),
              cc: addresses(parsed.cc),
              subject: parsed.subject ?? "",
              html: typeof parsed.html === "string" ? parsed.html : null,
              text: parsed.text ?? null,
              messageId: parsed.messageId ?? null,
            },
          );
          callback(null, `Message queued as ${result.id}`);
        } catch (error) {
          const code = error instanceof ApiError ? (error.status === 503 ? 451 : 550) : 451;
          callback(smtpError((error as Error).message, code));
        }
      });
    },
  });
  server.on("error", (error) => console.error("SMTP server:", error.message));
  server.listen(config.smtpPort, config.smtpHost, () => console.log(`SMTP relay listening on ${config.smtpHost}:${config.smtpPort}`));
  return server;
}
