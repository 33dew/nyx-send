import type { TemplateInput } from "./templateStore.ts";

interface Brand {
  name: string;
  url: string;
  color: string;
}

function layout(brand: Brand, preheader: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${brand.name}</title>
</head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b1f24;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">
  <tr>
    <td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr>
          <td style="padding:0 4px 20px;font-size:17px;font-weight:700;letter-spacing:-0.01em;">
            <a href="${brand.url}" style="color:#1b1f24;text-decoration:none;">${brand.name}</a>
          </td>
        </tr>
        <tr>
          <td style="background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e4e7eb;font-size:15px;line-height:24px;">
${body}
          </td>
        </tr>
        <tr>
          <td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:#7a838e;">
            Wiadomość wysłana przez ${brand.name}. Jeśli to nie Ty, możesz ją zignorować.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

function button(brand: Brand, href: string, label: string): string {
  return `            <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;">
              <tr>
                <td style="border-radius:8px;background:${brand.color};">
                  <a href="${href}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-weight:600;text-decoration:none;border-radius:8px;">${label}</a>
                </td>
              </tr>
            </table>`;
}

function heading(text: string): string {
  return `            <h1 style="margin:0 0 12px;font-size:22px;line-height:30px;font-weight:700;letter-spacing:-0.01em;">${text}</h1>`;
}

function paragraph(text: string): string {
  return `            <p style="margin:0 0 12px;">${text}</p>`;
}

function muted(text: string): string {
  return `            <p style="margin:16px 0 0;font-size:13px;line-height:20px;color:#5d6570;">${text}</p>`;
}

export function STARTERS(brand: Brand): TemplateInput[] {
  return [
    {
      name: "Potwierdzenie adresu e-mail",
      alias: "verify-email",
      subject: "Potwierdź swój adres e-mail",
      html: layout(
        brand,
        "Kliknij, aby potwierdzić adres e-mail.",
        [
          heading("Potwierdź adres e-mail"),
          paragraph("Cześć {{name|\"\"}}, dziękujemy za rejestrację. Kliknij przycisk, żeby potwierdzić adres e-mail."),
          button(brand, "{{{verify_url}}}", "Potwierdzam adres"),
          muted("Link wygaśnie za {{expires_in|\"24 godziny\"}}. Jeśli przycisk nie działa, skopiuj ten adres do przeglądarki:<br><a href=\"{{{verify_url}}}\" style=\"color:#5d6570;word-break:break-all;\">{{verify_url}}</a>"),
        ].join("\n"),
      ),
      variables: [
        { key: "name", sample: "Anna" },
        { key: "verify_url", sample: `${brand.url}/verify?token=abc123` },
        { key: "expires_in", fallback: "24 godziny" },
      ],
    },
    {
      name: "Reset hasła",
      alias: "reset-password",
      subject: "Ustaw nowe hasło",
      html: layout(
        brand,
        "Otrzymaliśmy prośbę o zmianę hasła.",
        [
          heading("Zmiana hasła"),
          paragraph("Otrzymaliśmy prośbę o ustawienie nowego hasła do konta <strong>{{email}}</strong>."),
          button(brand, "{{{reset_url}}}", "Ustaw nowe hasło"),
          muted("Link jest ważny przez {{expires_in|\"60 minut\"}}. Jeśli to nie Ty prosiłeś o zmianę, zignoruj tę wiadomość, a hasło zostanie bez zmian."),
        ].join("\n"),
      ),
      variables: [
        { key: "email", sample: "anna@example.com" },
        { key: "reset_url", sample: `${brand.url}/reset?token=abc123` },
        { key: "expires_in", fallback: "60 minut" },
      ],
    },
    {
      name: "Kod logowania",
      alias: "login-code",
      subject: "Twój kod: {{code}}",
      html: layout(
        brand,
        "Twój jednorazowy kod logowania.",
        [
          heading("Kod logowania"),
          paragraph("Wpisz ten kod, żeby się zalogować:"),
          `            <p style="margin:20px 0;font-size:32px;line-height:40px;font-weight:700;letter-spacing:0.2em;font-family:'SFMono-Regular',Menlo,monospace;">{{code}}</p>`,
          muted("Kod wygaśnie za {{expires_in|\"10 minut\"}}. Nikomu go nie podawaj."),
        ].join("\n"),
      ),
      variables: [
        { key: "code", sample: "482913" },
        { key: "expires_in", fallback: "10 minut" },
      ],
    },
    {
      name: "Zaproszenie",
      alias: "invite",
      subject: "{{inviter}} zaprasza Cię do {{team}}",
      html: layout(
        brand,
        "Masz nowe zaproszenie.",
        [
          heading("Zaproszenie do {{team}}"),
          paragraph("<strong>{{inviter}}</strong> zaprasza Cię do zespołu <strong>{{team}}</strong> w {{product|\"" + brand.name + "\"}}."),
          button(brand, "{{{invite_url}}}", "Dołącz do zespołu"),
          muted("Zaproszenie wygaśnie za {{expires_in|\"7 dni\"}}."),
        ].join("\n"),
      ),
      variables: [
        { key: "inviter", sample: "Michał" },
        { key: "team", sample: "Kodify" },
        { key: "invite_url", sample: `${brand.url}/invite/abc123` },
        { key: "product", fallback: brand.name },
        { key: "expires_in", fallback: "7 dni" },
      ],
    },
    {
      name: "Potwierdzenie zamówienia",
      alias: "order-confirmation",
      subject: "Zamówienie {{order_number}} przyjęte",
      html: layout(
        brand,
        "Dziękujemy za zamówienie.",
        [
          heading("Dziękujemy za zamówienie"),
          paragraph("Cześć {{name}}, przyjęliśmy zamówienie <strong>{{order_number}}</strong>."),
          `            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border-top:1px solid #e4e7eb;">
{{#items}}
              <tr>
                <td style="padding:10px 0;border-bottom:1px solid #e4e7eb;">{{name}} × {{quantity}}</td>
                <td align="right" style="padding:10px 0;border-bottom:1px solid #e4e7eb;white-space:nowrap;">{{price}}</td>
              </tr>
{{/items}}
              <tr>
                <td style="padding:12px 0;font-weight:700;">Razem</td>
                <td align="right" style="padding:12px 0;font-weight:700;white-space:nowrap;">{{total}}</td>
              </tr>
            </table>`,
          button(brand, "{{{order_url}}}", "Zobacz zamówienie"),
          muted("Dostawa: {{shipping_address}}"),
        ].join("\n"),
      ),
      variables: [
        { key: "name", sample: "Anna" },
        { key: "order_number", sample: "#10293" },
        { key: "items", sample: JSON.stringify([{ name: "Kubek", quantity: 2, price: "98,00 zł" }, { name: "Koszulka", quantity: 1, price: "151,00 zł" }]) },
        { key: "total", sample: "249,00 zł" },
        { key: "order_url", sample: `${brand.url}/orders/10293` },
        { key: "shipping_address", sample: "ul. Prosta 1, 00-001 Warszawa" },
      ],
    },
    {
      name: "Wiadomość z formularza kontaktowego",
      alias: "contact-form",
      subject: "Nowa wiadomość od {{name}}",
      reply_to: null,
      html: layout(
        brand,
        "Nowa wiadomość z formularza na stronie.",
        [
          heading("Nowa wiadomość ze strony"),
          `            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;font-size:14px;">
              <tr><td style="padding:4px 0;color:#5d6570;width:110px;">Imię</td><td style="padding:4px 0;">{{name}}</td></tr>
              <tr><td style="padding:4px 0;color:#5d6570;">E-mail</td><td style="padding:4px 0;">{{email}}</td></tr>
              <tr><td style="padding:4px 0;color:#5d6570;">Telefon</td><td style="padding:4px 0;">{{phone|"—"}}</td></tr>
            </table>`,
          `            <div style="padding:16px;background:#f4f5f7;border-radius:8px;white-space:pre-wrap;">{{message}}</div>`,
          muted("Odpowiedz na tę wiadomość, żeby napisać bezpośrednio do nadawcy."),
        ].join("\n"),
      ),
      variables: [
        { key: "name", sample: "Jan Kowalski" },
        { key: "email", sample: "jan@example.com" },
        { key: "phone", fallback: "—" },
        { key: "message", sample: "Dzień dobry, chciałbym zapytać o wycenę strony." },
      ],
    },
  ];
}
