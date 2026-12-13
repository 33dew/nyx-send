import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Avatar, Badge, Button, Card, Field, IconButton, Menu, Modal, NumberField, PasswordField, RadioGroup, Table, TextField } from "@tesseraui/react";
import { useState } from "react";
import { del, get, patch, post, type AdminUser } from "../api.ts";
import { useMe } from "../App.tsx";
import { number } from "../format.ts";
import { Icon } from "../icons.tsx";
import { ErrorState, Loading, PageHeader, useAction } from "../ui.tsx";

export function UsersPage() {
  const me = useMe();
  const [editing, setEditing] = useState<AdminUser | "new" | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const query = useQuery({ queryKey: ["users"], queryFn: () => get<{ data: AdminUser[] }>("/users"), enabled: me.user.role === "admin" });
  const toggle = useAction((u: AdminUser) => patch(`/users/${u.id}`, { disabled: !u.disabled }), { invalidate: [["users"]], success: "Zapisano" });
  const remove = useAction((u: AdminUser) => del(`/users/${u.id}`), { invalidate: [["users"], ["domains"]], success: "Klient usunięty" });

  if (me.user.role !== "admin") return <ErrorState error={new Error("Ta strona jest tylko dla administratora.")} />;

  return (
    <div className="page">
      <PageHeader
        title="Klienci"
        description="Konta dla Twoich klientów. Każdy widzi tylko swoje domeny, wiadomości i klucze."
        actions={
          <Button variant="primary" startIcon={<Icon name="userplus" />} onClick={() => setEditing("new")}>
            Nowy klient
          </Button>
        }
      />
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => query.refetch()} />
      ) : (
        <Card flush>
          <Table
            caption="Klienci"
            rows={query.data.data}
            getRowId={(u) => u.id}
            columns={[
              {
                id: "name",
                header: "Klient",
                accessor: (u) => u.name,
                cell: (u) => (
                  <span className="row">
                    <Avatar name={u.name} size="sm" />
                    <span className="stack-sm" style={{ gap: 0, minWidth: 0 }}>
                      <span className="trunc" style={{ fontWeight: 500 }}>
                        {u.name}
                      </span>
                      <span className="muted small trunc">{u.email}</span>
                    </span>
                  </span>
                ),
              },
              {
                id: "role",
                header: "Rola",
                cell: (u) => (
                  <span className="row">
                    <Badge tone={u.role === "admin" ? "accent" : "neutral"} variant="soft">
                      {u.role === "admin" ? "Administrator" : "Klient"}
                    </Badge>
                    {!!u.disabled && (
                      <Badge tone="danger" variant="soft">
                        Zablokowany
                      </Badge>
                    )}
                  </span>
                ),
                width: 200,
              },
              { id: "domains", header: "Domeny", accessor: (u) => u.domains, numeric: true, width: 100 },
              {
                id: "sent",
                header: "Wysłane (30 dni)",
                accessor: (u) => u.sent,
                cell: (u) => (
                  <span>
                    {number(u.sent)}
                    {u.monthly_limit ? <span className="muted"> / {number(u.monthly_limit)}</span> : null}
                  </span>
                ),
                numeric: true,
                width: 160,
              },
            ]}
            rowActions={(u) => (
              <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton size="sm" variant="ghost" aria-label="Akcje">
                    <Icon name="more" size={14} />
                  </IconButton>
                </Menu.Trigger>
                <Menu.Content align="end">
                  <Menu.Item icon={<Icon name="pen" />} onSelect={() => setEditing(u)}>
                    Edytuj
                  </Menu.Item>
                  {u.id !== me.user.id && (
                    <>
                      <Menu.Item icon={<Icon name={u.disabled ? "okc" : "lock"} />} onSelect={() => toggle.mutate(u)}>
                        {u.disabled ? "Odblokuj" : "Zablokuj"}
                      </Menu.Item>
                      <Menu.Separator />
                      <Menu.Item icon={<Icon name="trash" />} variant="danger" onSelect={() => setDeleting(u)}>
                        Usuń
                      </Menu.Item>
                    </>
                  )}
                </Menu.Content>
              </Menu.Root>
            )}
          />
        </Card>
      )}
      <UserModal value={editing} onClose={() => setEditing(null)} />
      <AlertDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Usunąć ${deleting?.name}?`}
        description="Usuniemy konto, jego domeny razem ze skrzynkami, przekierowaniami, kluczami i historią wysyłki."
        confirmLabel="Usuń klienta"
        confirmationText={deleting?.email}
        variant="danger"
        onConfirm={() => deleting && remove.mutateAsync(deleting)}
      />
    </div>
  );
}

function UserModal({ value, onClose }: { value: AdminUser | "new" | null; onClose: () => void }) {
  const me = useMe();
  const user = value === "new" ? null : value;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("client");
  const [limit, setLimit] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const key = value === "new" ? "new" : (value?.id ?? null);
  if (key !== loaded) {
    setLoaded(key);
    setName(user?.name ?? "");
    setEmail(user?.email ?? "");
    setPassword("");
    setRole(user?.role ?? "client");
    setLimit(user?.monthly_limit ?? null);
  }
  const save = useAction(
    () =>
      user
        ? patch(`/users/${user.id}`, { name, monthly_limit: limit, role, ...(password ? { password } : {}) })
        : post("/users", { name, email, password, role, monthly_limit: limit }),
    { invalidate: [["users"]], success: user ? "Zapisano" : "Klient dodany", onSuccess: onClose },
  );

  return (
    <Modal
      open={!!value}
      onOpenChange={(o) => !o && onClose()}
      title={user ? `Edytuj ${user.name}` : "Nowy klient"}
      footer={
        <>
          <Button onClick={onClose}>Anuluj</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Zapisz
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Nazwa">
          <TextField value={name} onValueChange={setName} placeholder="Firma Sp. z o.o." autoFocus />
        </Field>
        {!user && (
          <Field label="E-mail do logowania">
            <TextField value={email} onValueChange={setEmail} type="email" />
          </Field>
        )}
        <Field label={user ? "Nowe hasło" : "Hasło"} optional={user ? "opcjonalnie" : undefined} description="Minimum 10 znaków.">
          <PasswordField value={password} onValueChange={setPassword} autoComplete="new-password" />
        </Field>
        <Field label="Limit wysyłki na miesiąc" optional="opcjonalnie" description="Puste oznacza brak limitu.">
          <NumberField value={limit} onValueChange={setLimit} min={1} step={100} />
        </Field>
        {user?.id !== me.user.id && (
          <Field label="Rola">
            <RadioGroup value={role} onValueChange={setRole}>
              <RadioGroup.Item value="client" label="Klient" description="Widzi tylko swoje zasoby." />
              <RadioGroup.Item value="admin" label="Administrator" description="Pełny dostęp, także do innych klientów." />
            </RadioGroup>
          </Field>
        )}
      </div>
    </Modal>
  );
}
