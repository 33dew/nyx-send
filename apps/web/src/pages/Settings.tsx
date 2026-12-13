import { Button, Card, Field, PasswordField } from "@tesseraui/react";
import { useState, type FormEvent } from "react";
import { post } from "../api.ts";
import { useMe } from "../App.tsx";
import { PageHeader, useAction } from "../ui.tsx";

export function SettingsPage() {
  const me = useMe();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const change = useAction(() => post("/me/password", { current, next }), {
    success: "Hasło zmienione",
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setRepeat("");
    },
  });
  const mismatch = repeat.length > 0 && repeat !== next;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!mismatch) change.mutate(undefined);
  }

  return (
    <div className="page page-narrow">
      <PageHeader title="Ustawienia" description={`Zalogowano jako ${me.user.email}.`} />
      <Card>
        <Card.Header>
          <Card.Title>Konto</Card.Title>
        </Card.Header>
        <Card.Body>
          <dl className="kv">
            <dt>Nazwa</dt>
            <dd>{me.user.name}</dd>
            <dt>E-mail</dt>
            <dd>{me.user.email}</dd>
            <dt>Rola</dt>
            <dd>{me.user.role === "admin" ? "Administrator" : "Klient"}</dd>
            <dt>Limit wysyłki</dt>
            <dd>{me.user.monthly_limit ? `${me.user.monthly_limit} / miesiąc` : "Bez limitu"}</dd>
          </dl>
        </Card.Body>
      </Card>
      <Card>
        <Card.Header>
          <Card.Title>Zmień hasło</Card.Title>
        </Card.Header>
        <Card.Body>
          <form className="stack" onSubmit={submit} style={{ maxWidth: 380 }}>
            <Field label="Obecne hasło">
              <PasswordField value={current} onValueChange={setCurrent} autoComplete="current-password" required />
            </Field>
            <Field label="Nowe hasło" description="Minimum 10 znaków.">
              <PasswordField value={next} onValueChange={setNext} autoComplete="new-password" required />
            </Field>
            <Field label="Powtórz nowe hasło" error={mismatch ? "Hasła się różnią." : undefined}>
              <PasswordField value={repeat} onValueChange={setRepeat} autoComplete="new-password" required />
            </Field>
            <div>
              <Button type="submit" variant="primary" loading={change.isPending} disabled={!current || !next || mismatch}>
                Zmień hasło
              </Button>
            </div>
          </form>
        </Card.Body>
      </Card>
    </div>
  );
}
