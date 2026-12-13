<div align="center">

<img src=".github/assets/icon.svg" width="80" height="80" alt="Nyx Send">

# Nyx Send

**Własny Resend na własnym serwerze.**

Wysyłka maili z aplikacji przez REST API i SMTP, szablony, webhooki o doręczeniu<br>
oraz przekierowania poczty przychodzącej. Na serwerze [Stalwart](https://stalw.art), bez zewnętrznego dostawcy.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Node 24](https://img.shields.io/badge/node-24-5FA04E?logo=nodedotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-API-E36002?logo=hono&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)
![Resend API](https://img.shields.io/badge/API-zgodne%20z%20Resend-000000)

[Funkcje](#funkcje) ·
[Zrzuty ekranu](#zrzuty-ekranu) ·
[Architektura](#architektura) ·
[Uruchomienie](#uruchomienie-lokalnie) ·
[Wdrożenie](#wdrożenie-produkcyjne) ·
[API](#api-w-skrócie)

</div>

<img src="docs/screenshots/overview.webp" alt="Przegląd wysyłki z wykresem i ostatnimi wiadomościami">

---

## Funkcje

**Wysyłka**

- REST API zgodne z Resend (`POST /v1/emails`, `/emails/batch`, domeny, klucze, szablony). Oficjalne SDK Resend działa po zmianie `baseUrl`.
- Przekaźnik SMTP: login dowolny, hasło to klucz API. Dla WordPressa, sklepów i Laravela bez zmian w kodzie.
- Szablony ze zmiennymi `{{name}}`, wartościami domyślnymi `{{name|"tam"}}`, sekcjami `{{#items}}` i podglądem na żywo. Sześć gotowych szablonów po polsku: potwierdzenie adresu, reset hasła, kod logowania, zaproszenie, zamówienie i formularz kontaktowy.
- Planowanie wysyłki (`scheduled_at`), klucz idempotencji, załączniki do 40 MB i tagi.
- Podpis DKIM (ed25519 i RSA) robi Stalwart, a statusy doręczenia (dostarczony, opóźniony, odbity) przychodzą z jego webhooków.
- Webhooki do Twojej aplikacji podpisane w formacie Svix, z ponawianiem przez dobę.

**Poczta przychodząca**

- Przekierowania adresów i catch-all na dowolne skrzynki, np. Gmail.
- Przekazywaniem zajmuje się Nyx Send: pobiera wiadomość ze skrzynki technicznej i wysyła ją dalej z kopertą na własnej domenie, więc SPF u odbiorcy przechodzi bez SRS.
- Spam jest wstrzymywany na 7 dni i można go przekazać ręcznie z zakładki Odebrane.
- Pełne skrzynki IMAP/SMTP z limitem miejsca, do czytania w [Nyx Mail](https://github.com/33dew/nyx-mail) albo w dowolnym programie pocztowym.

**Panel**

- Przegląd z wykresem, historia wiadomości z osią zdarzeń i podglądem treści.
- Kreator domeny z rekordami DNS do skopiowania i automatycznym sprawdzaniem MX, SPF, DKIM i DMARC.
- Konta klientów z limitem miesięcznym. Klient widzi tylko swoje domeny, wiadomości, klucze i szablony.
- Wbudowana dokumentacja z przykładami dla cURL, Node.js, SDK Resend, Laravela i PHP.
- Interfejs po polsku na [Tessera UI](https://33dew.github.io/tessera/).

## Zrzuty ekranu

| | |
| :---: | :---: |
| ![Lista wiadomości](docs/screenshots/emails.webp) | ![Szczegóły wiadomości](docs/screenshots/email.webp) |
| Wiadomości z filtrami i statusem doręczenia | Szczegóły, historia zdarzeń i podgląd treści |
| ![Rekordy DNS domeny](docs/screenshots/domain-dns.webp) | ![Przekierowania](docs/screenshots/forwards.webp) |
| Rekordy DNS ze sprawdzaniem | Przekierowania adresów na zewnętrzne skrzynki |
| ![Edytor szablonu](docs/screenshots/template.webp) | ![Poczta przychodząca](docs/screenshots/inbound.webp) |
| Edytor szablonu z podglądem na żywo | Odebrane: przekazane i wstrzymane wiadomości |
| ![Klucze API](docs/screenshots/api-keys.webp) | ![Klienci](docs/screenshots/clients.webp) |
| Klucze API z zakresem uprawnień | Konta klientów z limitami |

## Architektura

```
     aplikacja klienta              przeglądarka
   REST /v1 · SMTP :2587            panel /api
            │                            │
            └─────────────┬──────────────┘
                   ┌──────▼─────┐
                   │  Nyx Send  │  Hono · node:sqlite
                   │    API     │◀─────────────┐  webhook: kolejka, doręczenia
                   └──────┬─────┘              │
      submission :587 ·   │  JMAP zarządzanie  │
                   ┌──────▼────────────────────┴──┐
                   │           Stalwart           │  DKIM · kolejka · MX · spam
                   └──────────────────────────────┘
```

- **Wysyłka:** API składa wiadomość, nadaje Message-ID i wysyła ją przez port submission Stalwarta jako konto techniczne. Stalwart podpisuje ją DKIM i doręcza.
- **Statusy:** Stalwart wysyła zdarzenia kolejki i doręczenia na `/internal/stalwart`. Nyx Send łączy je z wiadomością po numerze kolejki i wysyła własne webhooki.
- **Przekierowania:** adresy z regułami są aliasami konta technicznego, a catch-all wskazuje na to konto. Nyx Send nasłuchuje zmian przez JMAP (EventSource), przekazuje wiadomości i usuwa je ze skrzynki.
- **Domeny i skrzynki** tworzy przez API zarządzania Stalwarta (JMAP `urn:stalwart:jmap`). Domenę, którą Stalwart już obsługuje, administrator może podpiąć bez ruszania istniejących skrzynek.
- **Bezpieczeństwo:** klucze API przechowywane jako skrót SHA-256, sesje panelu w ciasteczku `HttpOnly`, sprawdzanie `Origin` dla żądań zmieniających dane, podgląd HTML w izolowanej ramce.

## Uruchomienie lokalnie

Wymagania: Node 24, pnpm i Docker.

```sh
git clone https://github.com/33dew/nyx-send.git
cd nyx-send
pnpm install
pnpm dev:stalwart
pnpm -C apps/api setup
pnpm dev
```

- `dev:stalwart` uruchamia Stalwarta (`localhost:18080`) i Mailpita (`localhost:18025`), który łapie całą pocztę wychodzącą. Potem kończy pierwszą konfigurację Stalwarta: domena `nyxsend.test`, nasłuch na porcie 587 i przekierowanie poczty wychodzącej do Mailpita. Jeśli nie ma `apps/api/.env`, tworzy go z losowymi sekretami. Skrypt można uruchamiać wielokrotnie.
- `setup` tworzy konto techniczne, pozwala mu wysyłać z każdego adresu na serwerze, ustawia webhook Stalwarta i sprawdza logowanie SMTP. Też można go uruchamiać wielokrotnie, a `--dry-run` tylko pokazuje kroki.

Panel działa pod http://localhost:5174 (login `admin@nyxsend.test`, hasło `admin-dev-pass`), API pod http://localhost:8790.

Testy end-to-end (wymagają działającego API, Stalwarta i Mailpita):

```sh
pnpm test
```

## Wdrożenie produkcyjne

Przykładowa konfiguracja jest w katalogu [`deploy/`](deploy): usługa systemd, vhost nginx i plik środowiskowy.

1. Skopiuj `apps/api` do `/opt/nyx-send/api` i zainstaluj zależności produkcyjne. Zbuduj panel (`pnpm -C apps/web build`) i skopiuj `apps/web/dist` do `/opt/nyx-send/web`.
2. Utwórz użytkownika `nyxsend` i katalog `/var/lib/nyx-send`.
3. Uzupełnij `/etc/nyx-send.env` na podstawie [`deploy/nyx-send.env.example`](deploy/nyx-send.env.example). `SECRET_KEY` to 64 znaki hex (`openssl rand -hex 32`). Konto techniczne musi być na domenie, którą Stalwart już obsługuje.
4. Uruchom `src/setup.ts` z tym plikiem środowiskowym w `/opt/nyx-send/api`, najpierw z `--dry-run`.
5. Zainstaluj [`deploy/nyx-send.service`](deploy/nyx-send.service) i [`deploy/nginx.conf`](deploy/nginx.conf), uzyskaj certyfikat (np. `certbot --nginx`) i uruchom `systemctl enable --now nyx-send`.

Kolejne aktualizacje robi `pnpm run deploy` ([`scripts/deploy.sh`](scripts/deploy.sh)): typecheck, build, rsync i restart usługi. Host i adres ustawisz zmiennymi `DEPLOY_HOST` i `DEPLOY_URL`.

Uwagi:

- Ścieżka `/internal/stalwart` przyjmuje zdarzenia tylko z tokenem i nie powinna być wystawiona przez nginx. Stalwart woła ją bezpośrednio na `127.0.0.1:8790`.
- Przekaźnik SMTP potrzebuje certyfikatu czytelnego dla użytkownika `nyxsend`, np. kopiowanego hookiem certbota do `/var/lib/nyx-send/tls`. Bez certyfikatu w produkcji logowanie SMTP jest wyłączone. Port przekaźnika trzeba otworzyć w zaporze.
- Zamiast nginx do serwowania panelu można ustawić `WEB_DIST=/opt/nyx-send/web`, wtedy API samo serwuje panel pod tym samym adresem.
- W produkcji wysyłka działa tylko ze zweryfikowanych domen (DKIM i SPF). Lokalnie ten wymóg jest wyłączony (`ALLOW_UNVERIFIED_DOMAINS`).

## API w skrócie

```sh
curl -X POST https://send.example.com/v1/emails \
  -H "Authorization: Bearer ns_..." \
  -H "Content-Type: application/json" \
  -d '{"from":"Firma <kontakt@firma.pl>","to":"jan@example.com","template":{"id":"reset-password","variables":{"email":"jan@example.com","reset_url":"https://..."}}}'
```

Z oficjalnym SDK Resend:

```ts
import { Resend } from "resend";

const resend = new Resend("ns_...", { baseUrl: "https://send.example.com/v1" });
await resend.emails.send({ from: "Firma <kontakt@firma.pl>", to: "jan@example.com", subject: "Witaj", html: "<p>Cześć!</p>" });
```

Pełna dokumentacja z przykładami dla Node, SDK Resend, Laravela, PHP i SMTP jest w panelu w zakładce Dokumentacja.

## Struktura repozytorium

```
apps/
  api/        Hono: REST API, przekaźnik SMTP, szablony, webhooki, przekierowania
  web/        React 19: panel
dev/          Stalwart i Mailpit w Dockerze do pracy lokalnej
deploy/       przykładowe pliki systemd, nginx i środowiska
scripts/      skrypt wdrożenia
docs/         zrzuty ekranu
```

## Licencja

[MIT](LICENSE) © 2026 Michał Romanowski
