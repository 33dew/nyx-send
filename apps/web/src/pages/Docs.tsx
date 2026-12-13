import { Card, Tabs } from "@tesseraui/react";
import { useState } from "react";
import { useMe } from "../App.tsx";
import { linkProps } from "../router.ts";
import { Callout, CodeBlock, PageHeader } from "../ui.tsx";

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
        {description && <Card.Description>{description}</Card.Description>}
      </Card.Header>
      <Card.Body>
        <div className="stack">{children}</div>
      </Card.Body>
    </Card>
  );
}

export function DocsPage() {
  const me = useMe();
  const base = me.server.apiBase;
  const [lang, setLang] = useState("curl");
  const smtp = me.server.smtp;

  const send: Record<string, string> = {
    curl: `curl -X POST ${base}/emails \\
  -H "Authorization: Bearer ns_..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Firma <kontakt@twojadomena.pl>",
    "to": ["jan@example.com"],
    "subject": "Witaj",
    "html": "<p>Cześć Jan!</p>"
  }'`,
    node: `const response = await fetch("${base}/emails", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.NYX_SEND_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    from: "Firma <kontakt@twojadomena.pl>",
    to: ["jan@example.com"],
    subject: "Witaj",
    html: "<p>Cześć Jan!</p>",
  }),
});
const { id } = await response.json();`,
    resend: `import { Resend } from "resend";

const resend = new Resend(process.env.NYX_SEND_KEY, {
  baseUrl: "${base}",
});

await resend.emails.send({
  from: "Firma <kontakt@twojadomena.pl>",
  to: ["jan@example.com"],
  subject: "Witaj",
  html: "<p>Cześć Jan!</p>",
});`,
    laravel: `use Illuminate\\Support\\Facades\\Http;

$response = Http::withToken(config('services.nyx_send.key'))
    ->post('${base}/emails', [
        'from' => 'Firma <kontakt@twojadomena.pl>',
        'to' => ['jan@example.com'],
        'subject' => 'Witaj',
        'html' => view('emails.welcome', ['name' => 'Jan'])->render(),
    ])
    ->throw();

$id = $response->json('id');`,
    php: `$ch = curl_init('${base}/emails');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        'Authorization: Bearer ' . getenv('NYX_SEND_KEY'),
        'Content-Type: application/json',
    ],
    CURLOPT_POSTFIELDS => json_encode([
        'from' => 'kontakt@twojadomena.pl',
        'to' => ['jan@example.com'],
        'subject' => 'Witaj',
        'html' => '<p>Cześć Jan!</p>',
    ]),
]);
$result = json_decode(curl_exec($ch), true);`,
  };

  return (
    <div className="page page-narrow">
      <PageHeader
        title="Dokumentacja"
        description="REST API jest zgodne z Resend: te same ścieżki, pola i format błędów. Możesz używać ich SDK, zmieniając tylko adres bazowy."
      />
      <Section title="Pierwsze kroki">
        <ol style={{ margin: 0, paddingLeft: 20, lineHeight: "24px" }}>
          <li>
            Dodaj domenę w zakładce{" "}
            <a {...linkProps("/domains")}>Domeny</a> i ustaw rekordy DNS (DKIM, SPF, opcjonalnie MX i DMARC).
          </li>
          <li>
            Utwórz klucz w zakładce <a {...linkProps("/api-keys")}>Klucze API</a>.
          </li>
          <li>Wyślij pierwszą wiadomość jednym z przykładów poniżej.</li>
        </ol>
        <dl className="kv">
          <dt>Adres API</dt>
          <dd className="mono">{base}</dd>
          <dt>Autoryzacja</dt>
          <dd className="mono">Authorization: Bearer ns_...</dd>
        </dl>
      </Section>
      <Section title="Wysyłka" description="POST /emails. Zwraca { id } wiadomości, której status możesz sprawdzić przez GET /emails/{id} albo webhooki.">
        <Tabs.Root value={lang} onValueChange={setLang} variant="segmented">
          <Tabs.List>
            <Tabs.Trigger value="curl">cURL</Tabs.Trigger>
            <Tabs.Trigger value="node">Node.js</Tabs.Trigger>
            <Tabs.Trigger value="resend">SDK Resend</Tabs.Trigger>
            <Tabs.Trigger value="laravel">Laravel</Tabs.Trigger>
            <Tabs.Trigger value="php">PHP</Tabs.Trigger>
          </Tabs.List>
        </Tabs.Root>
        <CodeBlock code={send[lang]!} />
        <dl className="kv">
          <dt className="mono">from</dt>
          <dd>Adres na Twojej zweryfikowanej domenie, opcjonalnie z nazwą: „Firma &lt;kontakt@firma.pl&gt;”.</dd>
          <dt className="mono">to, cc, bcc</dt>
          <dd>Adres albo lista adresów, łącznie do 50.</dd>
          <dt className="mono">subject</dt>
          <dd>Temat.</dd>
          <dt className="mono">html, text</dt>
          <dd>Treść. Wystarczy jedno z nich, wersję tekstową wygenerujemy z HTML.</dd>
          <dt className="mono">reply_to</dt>
          <dd>Adres do odpowiedzi.</dd>
          <dt className="mono">attachments</dt>
          <dd>
            Lista {"{ filename, content }"} (base64) albo {"{ filename, path }"} (adres https). Łącznie do 40 MB.
          </dd>
          <dt className="mono">headers</dt>
          <dd>Własne nagłówki, np. List-Unsubscribe.</dd>
          <dt className="mono">tags</dt>
          <dd>Lista {"{ name, value }"}, widoczna w historii i webhookach.</dd>
          <dt className="mono">scheduled_at</dt>
          <dd>Data ISO 8601 albo tekst „in 10 min”, „in 2 hours”. Anulujesz przez POST /emails/{"{id}"}/cancel.</dd>
          <dt className="mono">template</dt>
          <dd>Szablon zamiast treści, opisany niżej.</dd>
        </dl>
        <Callout icon="refresh">
          Nagłówek <span className="mono">Idempotency-Key</span> chroni przed podwójną wysyłką: ponowione żądanie z tym samym kluczem zwróci już utworzoną wiadomość zamiast wysyłać nową.
        </Callout>
      </Section>
      <Section title="Szablony" description="Treść trzymasz w panelu, a w kodzie podajesz tylko alias i zmienne.">
        <CodeBlock
          code={`POST ${base}/emails
{
  "from": "kontakt@twojadomena.pl",
  "to": "jan@example.com",
  "template": {
    "id": "reset-password",
    "variables": { "name": "Jan", "url": "https://twojaaplikacja.pl/reset/abc" }
  }
}`}
        />
        <span className="muted">
          W polu <span className="mono">id</span> możesz podać ID albo alias szablonu. Pola <span className="mono">subject</span> i <span className="mono">from</span> są opcjonalne, jeśli szablon ma je ustawione.
        </span>
      </Section>
      <Section title="Wiele wiadomości naraz" description="POST /emails/batch przyjmuje listę do 100 wiadomości w tym samym formacie, bez załączników i planowania.">
        <CodeBlock
          code={`POST ${base}/emails/batch
[
  { "from": "kontakt@twojadomena.pl", "to": "a@example.com", "subject": "Cześć", "text": "..." },
  { "from": "kontakt@twojadomena.pl", "to": "b@example.com", "subject": "Cześć", "text": "..." }
]`}
        />
      </Section>
      <Section title="SMTP" description="Dla aplikacji, które umieją tylko SMTP: WordPress, sklepy, stare systemy, Laravel bez zmian w kodzie.">
        {smtp ? (
          <>
            <dl className="kv">
              <dt>Serwer</dt>
              <dd className="mono">{smtp.host}</dd>
              <dt>Port</dt>
              <dd className="mono">{smtp.port} (STARTTLS)</dd>
              <dt>Użytkownik</dt>
              <dd>dowolny, np. nyxsend</dd>
              <dt>Hasło</dt>
              <dd>Twój klucz API</dd>
            </dl>
            <CodeBlock
              code={`MAIL_MAILER=smtp
MAIL_HOST=${smtp.host}
MAIL_PORT=${smtp.port}
MAIL_USERNAME=nyxsend
MAIL_PASSWORD=ns_...
MAIL_ENCRYPTION=tls
MAIL_FROM_ADDRESS=kontakt@twojadomena.pl`}
            />
          </>
        ) : (
          <Callout tone="warning" icon="warn">
            Przekaźnik SMTP nie jest włączony na tym serwerze.
          </Callout>
        )}
      </Section>
      <Section title="Webhooki" description="Każde żądanie ma nagłówki webhook-id, webhook-timestamp i webhook-signature (format Svix, ten sam co w Resend).">
        <CodeBlock
          code={`import crypto from "node:crypto";

function verify(body, headers, secret) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signed = \`\${headers["webhook-id"]}.\${headers["webhook-timestamp"]}.\${body}\`;
  const expected = crypto.createHmac("sha256", key).update(signed).digest("base64");
  return headers["webhook-signature"]
    .split(" ")
    .some((part) => part.split(",")[1] === expected);
}`}
        />
        <CodeBlock
          code={`{
  "type": "email.delivered",
  "created_at": "2026-12-13T12:00:00.000Z",
  "data": {
    "email_id": "…",
    "from": "kontakt@twojadomena.pl",
    "to": ["jan@example.com"],
    "subject": "Witaj"
  }
}`}
        />
      </Section>
      <Section title="Błędy" description="Błędy mają format { statusCode, name, message }.">
        <dl className="kv">
          <dt className="mono">401</dt>
          <dd>Brak albo zły klucz API.</dd>
          <dt className="mono">403</dt>
          <dd>Domena nadawcy nie jest dodana lub zweryfikowana, albo klucz nie ma uprawnień do tej operacji lub domeny.</dd>
          <dt className="mono">404</dt>
          <dd>Nie znaleziono zasobu.</dd>
          <dt className="mono">422</dt>
          <dd>Błędne dane, np. brak tematu albo zły adres.</dd>
          <dt className="mono">429</dt>
          <dd>Przekroczony miesięczny limit wysyłki.</dd>
        </dl>
      </Section>
    </div>
  );
}
