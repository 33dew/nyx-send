import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Badge, Button, Card, Field, IconButton, Modal, RadioGroup, Select, Table, TextField } from "@tesseraui/react";
import { useState } from "react";
import { del, get, post, type ApiKey, type Domain } from "../api.ts";
import { useMe } from "../App.tsx";
import { ago, dateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps } from "../router.ts";
import { Callout, CodeBlock, Empty, ErrorState, Loading, PageHeader, Secret, useAction } from "../ui.tsx";

export function ApiKeysPage() {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["api-keys"], queryFn: () => get<{ data: ApiKey[] }>("/api-keys") });
  const remove = useAction((k: ApiKey) => del(`/api-keys/${k.id}`), { invalidate: [["api-keys"]], success: "Klucz usunięty" });

  return (
    <div className="page">
      <PageHeader
        title="Klucze API"
        description="Klucz służy do wysyłki przez REST API i jako hasło do przekaźnika SMTP."
        actions={
          <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)}>
            Nowy klucz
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
            caption="Klucze API"
            rows={query.data.data}
            getRowId={(k) => k.id}
            emptyState={
              <Empty
                icon="key"
                title="Brak kluczy"
                description="Utwórz klucz, żeby wysyłać maile ze swojej aplikacji."
                actions={
                  <Button variant="primary" onClick={() => setOpen(true)}>
                    Nowy klucz
                  </Button>
                }
              />
            }
            columns={[
              {
                id: "name",
                header: "Nazwa",
                accessor: (k) => k.name,
                cell: (k) => (
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <span style={{ fontWeight: 500 }}>{k.name}</span>
                    <span className="mono muted small">ns_{k.prefix}_••••••••</span>
                  </span>
                ),
              },
              {
                id: "permission",
                header: "Uprawnienia",
                cell: (k) => (
                  <span className="row wrap">
                    <Badge tone={k.permission === "full_access" ? "accent" : "neutral"} variant="soft">
                      {k.permission === "full_access" ? "Pełny dostęp" : "Tylko wysyłka"}
                    </Badge>
                    {k.domain_name && (
                      <Badge tone="info" variant="soft">
                        {k.domain_name}
                      </Badge>
                    )}
                  </span>
                ),
                width: 240,
              },
              { id: "used", header: "Ostatnio użyty", cell: (k) => <span className="muted">{ago(k.last_used_at)}</span>, width: 150 },
              { id: "created", header: "Utworzony", cell: (k) => <span className="muted">{dateTime(k.created_at)}</span>, width: 150 },
            ]}
            rowActions={(k) => (
              <AlertDialog
                title={`Usunąć klucz „${k.name}”?`}
                description="Aplikacje używające tego klucza od razu stracą dostęp."
                confirmLabel="Usuń klucz"
                variant="danger"
                onConfirm={() => remove.mutateAsync(k)}
                trigger={
                  <IconButton size="sm" variant="ghost" aria-label="Usuń" tooltip>
                    <Icon name="trash" size={14} />
                  </IconButton>
                }
              />
            )}
          />
        </Card>
      )}
      <CreateKeyModal open={open} onOpenChange={setOpen} onCreated={setToken} />
      <TokenModal token={token} onClose={() => setToken(null)} />
    </div>
  );
}

function CreateKeyModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (token: string) => void }) {
  const [name, setName] = useState("");
  const [permission, setPermission] = useState("sending_access");
  const [domain, setDomain] = useState<string | null>(null);
  const domains = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains"), enabled: open });
  const create = useAction(() => post<{ id: string; token: string }>("/api-keys", { name: name.trim(), permission, domain_id: domain || null }), {
    invalidate: [["api-keys"]],
    onSuccess: (r) => {
      onOpenChange(false);
      setName("");
      setDomain(null);
      onCreated(r.token);
    },
  });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Nowy klucz API"
      footer={
        <>
          <Modal.Close asChild>
            <Button>Anuluj</Button>
          </Modal.Close>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate(undefined)}>
            Utwórz
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Nazwa" description="Np. nazwa aplikacji albo środowiska.">
          <TextField value={name} onValueChange={setName} placeholder="Sklep produkcja" maxLength={50} autoFocus />
        </Field>
        <Field label="Uprawnienia">
          <RadioGroup value={permission} onValueChange={setPermission}>
            <RadioGroup.Item value="sending_access" label="Tylko wysyłka" description="Wysyła maile. Zalecane dla aplikacji." />
            <RadioGroup.Item value="full_access" label="Pełny dostęp" description="Także domeny, szablony, klucze i historia." />
          </RadioGroup>
        </Field>
        <Field label="Domena" optional="opcjonalnie" description="Ogranicz wysyłkę do jednej domeny.">
          <Select
            placeholder="Wszystkie moje domeny"
            value={domain}
            onValueChange={setDomain}
            options={[{ value: "", label: "Wszystkie moje domeny" }, ...(domains.data?.data ?? []).map((d) => ({ value: d.id, label: d.name }))]}
          />
        </Field>
      </div>
    </Modal>
  );
}

function TokenModal({ token, onClose }: { token: string | null; onClose: () => void }) {
  const me = useMe();
  return (
    <Modal
      open={!!token}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title="Klucz utworzony"
      footer={
        <Button variant="primary" onClick={onClose}>
          Zapisałem klucz
        </Button>
      }
    >
      {token && (
        <div className="stack">
          <Callout tone="warning" icon="lock">
            Skopiuj klucz teraz. Ze względów bezpieczeństwa nie pokażemy go ponownie.
          </Callout>
          <Secret value={token} />
          <CodeBlock
            code={`curl -X POST ${me.server.apiBase}/emails \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -d '{"from":"kontakt@twojadomena.pl","to":"jan@example.com","subject":"Cześć","html":"<p>Działa!</p>"}'`}
          />
          <span className="muted small">
            Więcej przykładów (Node, PHP, Laravel, SMTP) znajdziesz w{" "}
            <a {...linkProps("/docs")} onClickCapture={onClose}>
              dokumentacji
            </a>
            .
          </span>
        </div>
      )}
    </Modal>
  );
}
