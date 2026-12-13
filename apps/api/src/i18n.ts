const FIELDS: Record<string, string> = {
  name: "nazwa",
  subject: "temat",
  html: "treść HTML",
  text: "treść",
  from: "nadawca",
  to: "odbiorca",
  cc: "DW",
  bcc: "UDW",
  reply_to: "odpowiedź do",
  alias: "alias",
  scheduled_at: "termin wysyłki",
};

const field = (name: string) => FIELDS[name] ?? name;

const RULES: [RegExp, (...groups: string[]) => string][] = [
  [/^The domain (.+) is not verified yet\..*$/, (d) => `Domena ${d} nie jest jeszcze zweryfikowana. Ustaw rekordy DNS i kliknij „Sprawdź DNS”.`],
  [/^The domain (.+) is not added to your account\.$/, (d) => `Domena ${d} nie jest dodana do Twojego konta.`],
  [/^This API key can only send from its own domain\.$/, () => "Ten klucz API może wysyłać tylko ze swojej domeny."],
  [/^API key not found\.$/, () => "Nie znaleziono klucza."],
  [/^Domain not found\.$/, () => "Nie znaleziono domeny."],
  [/^Email not found\.$/, () => "Nie znaleziono wiadomości."],
  [/^Template (?:(.+) )?not found\.$/, (t) => (t ? `Nie znaleziono szablonu ${t}.` : "Nie znaleziono szablonu.")],
  [/^The forwarding rule no longer exists\.$/, () => "To przekierowanie już nie istnieje."],
  [/^This message is no longer stored\.$/, () => "Ta wiadomość nie jest już przechowywana."],
  [/^This address already has a forwarding rule\..*$/, () => "Ten adres ma już przekierowanie."],
  [/^This address is already a mailbox or alias\.$/, () => "Ten adres jest już skrzynką albo aliasem."],
  [/^This address is already used on the mail server\.$/, () => "Ten adres jest już używany na serwerze pocztowym."],
  [/^This mailbox already exists\.$/, () => "Taka skrzynka już istnieje."],
  [/^A template with alias (.+) already exists\.$/, (a) => `Szablon z aliasem ${a} już istnieje.`],
  [/^Domain (.+) is already added\.$/, (d) => `Domena ${d} jest już dodana.`],
  [/^Domain (.+) is already used on this server\.$/, (d) => `Domena ${d} jest już używana na tym serwerze.`],
  [/^Missing `(\w+)` field\.$/, (f) => `Uzupełnij pole: ${field(f!)}.`],
  [/^Provide `html`, `text` or a `template`\.$/, () => "Podaj treść wiadomości albo wybierz szablon."],
  [/^`(\w+)` may contain lowercase letters, numbers, _ and -\.$/, (f) => `Pole ${field(f!)} może zawierać tylko małe litery, cyfry, _ i -.`],
  [/^`subject` cannot contain line breaks\.$/, () => "Temat nie może zawierać nowych linii."],
  [/^`scheduled_at` must be an ISO 8601 date.*$/, () => "Nieprawidłowy termin wysyłki."],
  [/^`scheduled_at` can be at most 30 days ahead\.$/, () => "Wysyłkę można zaplanować najwyżej 30 dni naprzód."],
  [/^`template` needs an `id` or `alias`\.$/, () => "Wybierz szablon."],
  [/^Invalid `(\w+)` address: (.*)$/, (f, v) => `Nieprawidłowy adres w polu ${field(f!)}: ${v}`],
  [/^Add at least one destination address\.$/, () => "Dodaj co najmniej jeden adres docelowy."],
  [/^At most 10 destinations per rule\.$/, () => "Przekierowanie może mieć najwyżej 10 adresów docelowych."],
  [/^Attachments exceed 40 MB\.$/, () => "Załączniki przekraczają 40 MB."],
  [/^Attachment `path` must be an https URL\.$/, () => "Adres załącznika musi zaczynać się od https://."],
  [/^Each attachment needs .*$/, () => "Każdy załącznik musi mieć treść (base64) albo adres."],
  [/^Could not download attachment (.+)$/, (p) => `Nie udało się pobrać załącznika ${p}.`],
  [/^Invalid address name\.$/, () => "Nieprawidłowa nazwa adresu."],
  [/^Invalid domain name\.$/, () => "Nieprawidłowa nazwa domeny."],
  [/^Invalid mailbox name\.$/, () => "Nieprawidłowa nazwa skrzynki."],
  [/^Invalid address (.+)$/, (a) => `Nieprawidłowy adres: ${a}`],
  [/^Invalid header (.+)$/, (h) => `Nieprawidłowy nagłówek: ${h}`],
  [/^Only scheduled emails can be canceled\.$/, () => "Można anulować tylko zaplanowane wiadomości."],
  [/^Only scheduled emails can be rescheduled\.$/, () => "Można przełożyć tylko zaplanowane wiadomości."],
  [/^Tag names and values .*$/, () => "Tagi mogą zawierać tylko litery, cyfry, _ i -."],
  [/^The key needs a name of up to 50 characters\.$/, () => "Podaj nazwę klucza, najwyżej 50 znaków."],
  [/^The password must have at least 12 characters\.$/, () => "Hasło musi mieć co najmniej 12 znaków."],
  [/^(.+) is itself forwarded here, which would create a loop\.$/, (d) => `${d} jest przekierowany tutaj, to stworzyłoby pętlę.`],
  [/^Too many recipients \(max (\d+)\)\.$/, (n) => `Za dużo odbiorców (maksymalnie ${n}).`],
  [/^Monthly limit of (\d+) emails reached\.$/, (n) => `Osiągnięto miesięczny limit ${n} wiadomości.`],
  [/^(subject|html|text): Unexpected \{\{\/(.+)\}\}$/, (f, s) => `Błąd w polu ${field(f!)}: nadmiarowe zamknięcie {{/${s}}}.`],
  [/^(subject|html|text): Missing \{\{\/(.+)\}\}$/, (f, s) => `Błąd w polu ${field(f!)}: brakuje zamknięcia {{/${s}}}.`],
  [/^(subject|html|text): (.+)$/, (f, p) => `Błąd w polu ${field(f!)}: ${p}`],
  [/^The request body is not valid JSON\.$/, () => "Nieprawidłowe dane żądania."],
  [/^Something went wrong\.$/, () => "Coś poszło nie tak. Spróbuj ponownie."],
];

export function toPolish(message: string): string {
  for (const [pattern, render] of RULES) {
    const match = pattern.exec(message);
    if (match) return render(...match.slice(1));
  }
  return message;
}
