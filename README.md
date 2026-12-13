# Nyx Send

Własny odpowiednik Resend na serwerze [Stalwart](https://stalw.art): podpinanie domen, wysyłka maili przez REST API, SMTP i panel, szablony ze zmiennymi, webhooki o doręczeniu, a do tego przekierowania i skrzynki dla poczty przychodzącej.

Działa na tym samym Stalwarcie co [Nyx Mail](../nyx-mail). Skrzynki utworzone w Nyx Send czyta się w Nyx Mail albo w dowolnym programie pocztowym.

## Funkcje

**Wysyłka**

- REST API zgodne z Resend (`POST /v1/emails`, `/emails/batch`, domeny, klucze, szablony). Działa oficjalne SDK Resend po ustawieniu `baseUrl`.
- Przekaźnik SMTP: login dowolny, hasło to klucz API. Dla WordPressa, sklepów i Laravela bez zmian w kodzie.
- Szablony ze zmiennymi `{{name}}`, wartościami domyślnymi `{{name|"tam"}}`, sekcjami `{{#items}}` i podglądem na żywo w panelu. Sześć gotowych szablonów po polsku.
- Planowanie wysyłki (`scheduled_at`), klucz idempotencji, załączniki do 40 MB, tagi.
- Podpis DKIM (ed25519 i RSA) robi Stalwart, statusy doręczenia (dostarczony, opóźniony, odbity) przychodzą z jego webhooków.
- Webhooki do Twojej aplikacji podpisane w formacie Svix, z ponawianiem przez dobę.

**Poczta przychodząca**

- Przekierowania adresów i catch-all na dowolne skrzynki, np. Gmail.
- Przekazywanie robi Nyx Send: pobiera wiadomość ze skrzynki technicznej i wysyła ją dalej z kopertą na własnej domenie, więc SPF u odbiorcy przechodzi bez SRS.
- Spam jest wstrzymywany na 7 dni i można go przekazać ręcznie z zakładki Odebrane.
- Pełne skrzynki IMAP/SMTP z limitem miejsca, gotowe do Nyx Mail.

**Panel**

- Przegląd z wykresem, historia wiadomości z osią zdarzeń i podglądem treści, rekordy DNS z kopiowaniem i automatycznym sprawdzaniem.
- Konta klientów z limitem miesięcznym. Klient widzi tylko swoje domeny, wiadomości, klucze i szablony.
- Interfejs na [Tessera UI](https://33dew.github.io/tessera/), jasny i ciemny motyw.

## Architektura

```
apps/api   Node 24 + Hono + SQLite (node:sqlite), bez kroku budowania
apps/web   React 19 + Vite + TanStack Query + @tesseraui/react
dev/       Stalwart i Mailpit w Dockerze do pracy lokalnej
deploy/    systemd, nginx i przykładowy plik środowiskowy
```

- **Wysyłka:** API składa wiadomość, nadaje Message-ID i wysyła ją przez port submission Stalwarta jako konto techniczne. Stalwart podpisuje ją DKIM i doręcza.
- **Statusy:** Stalwart wysyła zdarzenia kolejki i doręczenia na `/internal/stalwart`. Nyx Send łączy je z wiadomością po numerze kolejki i wysyła własne webhooki.
- **Przekierowania:** adresy z regułami są aliasami konta technicznego, a catch-all wskazuje na to konto. Nyx Send nasłuchuje zmian przez JMAP (EventSource), przekazuje wiadomości i usuwa je ze skrzynki.
- **Domeny i skrzynki** tworzy przez API zarządzania Stalwarta (JMAP `urn:stalwart:jmap`).

## Uruchomienie lokalnie

```sh
pnpm install
pnpm dev:stalwart
pnpm -C apps/api setup
pnpm dev
```

`dev:stalwart` uruchamia Stalwarta (`localhost:18080`) i Mailpita (`localhost:18025`), który łapie całą pocztę wychodzącą. Potem kończy pierwszą konfigurację Stalwarta: domena `nyxsend.test`, nasłuch na porcie 587 i przekierowanie poczty wychodzącej do Mailpita. Jeśli nie ma `apps/api/.env`, tworzy go z losowymi sekretami. Skrypt można uruchamiać wielokrotnie, a do zarządzania używa konta `recovery` z `dev/compose.yaml`.

`setup` tworzy konto techniczne, pozwala mu wysyłać z każdego adresu na serwerze, ustawia webhook Stalwarta i sprawdza logowanie SMTP. Też można go uruchamiać wielokrotnie, a `--dry-run` tylko pokazuje kroki.

Panel: http://localhost:5174, API: http://localhost:8790.

Testy end-to-end (wymagają działającego API, Stalwarta i Mailpita):

```sh
pnpm test
```

## Wdrożenie

1. Skopiuj `apps/api` do `/opt/nyx-send/api` i zainstaluj zależności produkcyjne. Zbuduj panel (`pnpm -C apps/web build`) i skopiuj `apps/web/dist` do `/opt/nyx-send/web`.
2. Utwórz użytkownika `nyxsend` i katalog `/var/lib/nyx-send`.
3. Uzupełnij `/etc/nyx-send.env` na podstawie [`deploy/nyx-send.env.example`](deploy/nyx-send.env.example). `SECRET_KEY` to 64 znaki hex (`openssl rand -hex 32`). Konto techniczne musi być na domenie, którą Stalwart już obsługuje.
4. Uruchom `node --env-file=/etc/nyx-send.env --experimental-strip-types src/setup.ts` w `/opt/nyx-send/api`.
5. Zainstaluj [`deploy/nyx-send.service`](deploy/nyx-send.service) i [`deploy/nginx.conf`](deploy/nginx.conf).

Kolejne aktualizacje robi `pnpm run deploy` ([`scripts/deploy.sh`](scripts/deploy.sh)): typecheck, build, rsync i restart usługi. Host i adres ustawisz zmiennymi `DEPLOY_HOST` i `DEPLOY_URL`.

Uwagi:

- Ścieżka `/internal/stalwart` przyjmuje zdarzenia tylko z tokenem i nie powinna być wystawiona przez nginx. Stalwart woła ją bezpośrednio na `127.0.0.1:8790`.
- Przekaźnik SMTP potrzebuje certyfikatu czytelnego dla użytkownika `nyxsend`, np. kopiowanego hookiem certbota do `/var/lib/nyx-send/tls`. Bez certyfikatu w produkcji logowanie SMTP jest wyłączone.
- Zamiast nginx do serwowania panelu można ustawić `WEB_DIST=/opt/nyx-send/web`, wtedy API samo serwuje panel na tym samym adresie.
- W produkcji wysyłka działa tylko ze zweryfikowanych domen (DKIM i SPF). Lokalnie ten wymóg jest wyłączony (`ALLOW_UNVERIFIED_DOMAINS`).

## API w skrócie

```sh
curl -X POST https://send.example.com/v1/emails \
  -H "Authorization: Bearer ns_..." \
  -H "Content-Type: application/json" \
  -d '{"from":"Firma <kontakt@firma.pl>","to":"jan@example.com","template":{"id":"reset-password","variables":{"email":"jan@example.com","reset_url":"https://..."}}}'
```

Pełna dokumentacja z przykładami dla Node, SDK Resend, Laravela, PHP i SMTP jest w panelu w zakładce Dokumentacja.
