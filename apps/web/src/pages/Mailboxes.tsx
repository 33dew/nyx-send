import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Button, Card, Field, IconButton, Menu, Meter, Modal, NumberField, Select, Table, TextField } from "@tesseraui/react";
import { useState } from "react";
import { del, get, patch, post, type Connection, type Domain, type Mailbox } from "../api.ts";
import { bytes } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps } from "../router.ts";
import { Callout, Empty, ErrorState, Loading, PageHeader, Secret, useAction } from "../ui.tsx";

const GB = 1024 * 1024 * 1024;

export function MailboxesPage() {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["mailboxes"], queryFn: () => get<{ data: Mailbox[] }>("/mailboxes") });
  const domains = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains") });

  return (
    <div className="page">
      <PageHeader
        title="Skrzynki"
        description="Pełne skrzynki pocztowe na Twoich domenach. Działają w Nyx Mail i każdym programie pocztowym (IMAP i SMTP)."
        actions={
          <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)} disabled={!domains.data?.data.length}>
            Nowa skrzynka
          </Button>
        }
      />
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => query.refetch()} />
      ) : (
        <MailboxTable rows={query.data.data} showDomain />
      )}
      <CreateMailboxModal open={open} onOpenChange={setOpen} domains={domains.data?.data ?? []} />
    </div>
  );
}

export function DomainMailboxes({ domain }: { domain: Domain }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["mailboxes", domain.id], queryFn: () => get<{ data: Mailbox[] }>(`/domains/${domain.id}/mailboxes`) });
  return (
    <div className="stack">
      <div className="row-between">
        <span className="muted">Skrzynka ma pierwszeństwo przed przekierowaniem i catch-allem. Możesz ją czytać w Nyx Mail.</span>
        <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)}>
          Nowa skrzynka
        </Button>
      </div>
      {query.isPending ? <Loading /> : query.error ? <ErrorState error={query.error} retry={() => query.refetch()} /> : <MailboxTable rows={query.data.data} />}
      <CreateMailboxModal open={open} onOpenChange={setOpen} domains={[domain]} />
    </div>
  );
}

function MailboxTable({ rows, showDomain = false }: { rows: Mailbox[]; showDomain?: boolean }) {
  const [credentials, setCredentials] = useState<{ address: string; password: string; connection: Connection } | null>(null);
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const invalidate = [["mailboxes"], ["domains"], ["domain"]];
  const reset = useAction((m: Mailbox) => post<{ password: string }>(`/mailboxes/${m.id}/password`), {
    success: "Nowe hasło wygenerowane",
    onSuccess: (r, m) => setCredentials({ address: m.address, password: r.password, connection: m.connection }),
  });
  const remove = useAction((m: Mailbox) => del(`/mailboxes/${m.id}`), { invalidate, success: "Skrzynka usunięta" });
  const [deleting, setDeleting] = useState<Mailbox | null>(null);

  return (
    <>
      <Card flush>
        <Table
          caption="Skrzynki"
          rows={rows}
          getRowId={(m) => m.id}
          emptyState={<Empty icon="mail" title="Brak skrzynek" description="Utwórz skrzynkę, żeby odbierać pocztę na serwerze zamiast ją przekierowywać." />}
          columns={[
            {
              id: "address",
              header: "Adres",
              accessor: (m) => m.address,
              cell: (m) => (
                <span className="stack-sm" style={{ gap: 2 }}>
                  <span style={{ fontWeight: 500 }}>{m.address}</span>
                  {m.name && m.name !== m.address.split("@")[0] && <span className="muted small">{m.name}</span>}
                </span>
              ),
            },
            ...(showDomain
              ? [
                  {
                    id: "domain",
                    header: "Domena",
                    cell: (m: Mailbox) => (
                      <a className="cell-link muted" {...linkProps(`/domains/${m.domain_id}?tab=mailboxes`)}>
                        {m.address.split("@")[1]}
                      </a>
                    ),
                    width: 180,
                  },
                ]
              : []),
            {
              id: "usage",
              header: "Zajętość",
              cell: (m) =>
                m.quota ? (
                  <Meter value={m.used ?? 0} max={m.quota} label={`${bytes(m.used)} z ${bytes(m.quota)}`} valueText={`${bytes(m.used)} / ${bytes(m.quota)}`} />
                ) : (
                  <span className="muted small">{bytes(m.used)} · bez limitu</span>
                ),
              width: 240,
            },
          ]}
          rowActions={(m) => (
            <Menu.Root>
              <Menu.Trigger asChild>
                <IconButton size="sm" variant="ghost" aria-label="Akcje">
                  <Icon name="more" size={14} />
                </IconButton>
              </Menu.Trigger>
              <Menu.Content align="end">
                <Menu.Item icon={<Icon name="server" />} onSelect={() => setCredentials({ address: m.address, password: "", connection: m.connection })}>
                  Dane do konfiguracji
                </Menu.Item>
                {m.connection.webmail && (
                  <Menu.Item icon={<Icon name="ext" />} onSelect={() => window.open(m.connection.webmail!, "_blank", "noopener")}>
                    Otwórz w Nyx Mail
                  </Menu.Item>
                )}
                <Menu.Item icon={<Icon name="pen" />} onSelect={() => setEditing(m)}>
                  Nazwa i limit
                </Menu.Item>
                <Menu.Item icon={<Icon name="key" />} onSelect={() => reset.mutate(m)}>
                  Wygeneruj nowe hasło
                </Menu.Item>
                <Menu.Separator />
                <Menu.Item icon={<Icon name="trash" />} variant="danger" onSelect={() => setDeleting(m)}>
                  Usuń
                </Menu.Item>
              </Menu.Content>
            </Menu.Root>
          )}
        />
      </Card>
      <AlertDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Usunąć ${deleting?.address}?`}
        description="Cała poczta w tej skrzynce zostanie skasowana z serwera."
        confirmLabel="Usuń skrzynkę"
        confirmationText={deleting?.address}
        variant="danger"
        onConfirm={() => deleting && remove.mutateAsync(deleting)}
      />
      <CredentialsModal value={credentials} onClose={() => setCredentials(null)} />
      <EditMailboxModal mailbox={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function CreateMailboxModal({ open, onOpenChange, domains }: { open: boolean; onOpenChange: (open: boolean) => void; domains: Domain[] }) {
  const [domainId, setDomainId] = useState<string | null>(null);
  const [local, setLocal] = useState("");
  const [name, setName] = useState("");
  const [quota, setQuota] = useState<number | null>(5);
  const [password, setPassword] = useState("");
  const [created, setCreated] = useState<{ address: string; password: string; connection: Connection } | null>(null);
  const domain = domains.find((d) => d.id === domainId) ?? (domains.length === 1 ? domains[0] : undefined);

  const create = useAction(
    () =>
      post<{ mailbox: Mailbox; password: string }>(`/domains/${domain!.id}/mailboxes`, {
        local_part: local.trim().toLowerCase(),
        name: name.trim() || undefined,
        quota: quota ? Math.round(quota * GB) : null,
        password: password || undefined,
      }),
    {
      invalidate: [["mailboxes"], ["domains"], ["domain"]],
      success: "Skrzynka utworzona",
      onSuccess: (r) => {
        onOpenChange(false);
        setLocal("");
        setName("");
        setPassword("");
        setCreated({ address: r.mailbox.address, password: r.password, connection: r.mailbox.connection });
      },
    },
  );

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title="Nowa skrzynka"
        footer={
          <>
            <Modal.Close asChild>
              <Button>Anuluj</Button>
            </Modal.Close>
            <Button variant="primary" loading={create.isPending} disabled={!domain || !local.trim()} onClick={() => create.mutate(undefined)}>
              Utwórz
            </Button>
          </>
        }
      >
        <div className="stack">
          {domains.length > 1 && (
            <Field label="Domena">
              <Select placeholder="Wybierz domenę" value={domainId} onValueChange={setDomainId} options={domains.map((d) => ({ value: d.id, label: d.name }))} />
            </Field>
          )}
          <Field label="Adres">
            <TextField value={local} onValueChange={setLocal} placeholder="jan" endAddon={`@${domain?.name ?? "domena"}`} autoFocus />
          </Field>
          <Field label="Nazwa wyświetlana" optional="opcjonalnie">
            <TextField value={name} onValueChange={setName} placeholder="Jan Kowalski" />
          </Field>
          <Field label="Limit miejsca (GB)" description="Zostaw puste dla braku limitu.">
            <NumberField value={quota} onValueChange={setQuota} min={0.1} step={1} />
          </Field>
          <Field label="Hasło" optional="opcjonalnie" description="Zostaw puste, a wygenerujemy silne hasło. Minimum 12 znaków.">
            <TextField value={password} onValueChange={setPassword} type="text" autoComplete="new-password" />
          </Field>
        </div>
      </Modal>
      <CredentialsModal value={created} onClose={() => setCreated(null)} />
    </>
  );
}

function CredentialsModal({ value, onClose }: { value: { address: string; password: string; connection: Connection } | null; onClose: () => void }) {
  const c = value?.connection;
  return (
    <Modal
      open={!!value}
      onOpenChange={(o) => !o && onClose()}
      title={value?.address ?? ""}
      description="Dane do Nyx Mail, Thunderbirda, Outlooka albo telefonu."
      footer={
        <>
          {c?.webmail && (
            <Button startIcon={<Icon name="ext" />} onClick={() => window.open(c.webmail!, "_blank", "noopener")}>
              Otwórz Nyx Mail
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Gotowe
          </Button>
        </>
      }
    >
      {c && (
        <div className="stack">
          {value.password && (
            <>
              <Callout tone="warning" icon="lock">
                Zapisz hasło teraz. Nie pokażemy go ponownie, ale zawsze możesz wygenerować nowe.
              </Callout>
              <Field label="Hasło">
                <Secret value={value.password} />
              </Field>
            </>
          )}
          <dl className="kv">
            <dt>Login</dt>
            <dd className="mono">{c.username}</dd>
            <dt>IMAP</dt>
            <dd className="mono">
              {c.imap.host}:{c.imap.port} · {c.imap.security}
            </dd>
            <dt>SMTP</dt>
            <dd className="mono">
              {c.smtp.host}:{c.smtp.port} · {c.smtp.security}
              <br />
              <span className="muted">
                lub {c.smtp.alt_port} · {c.smtp.alt_security}
              </span>
            </dd>
          </dl>
        </div>
      )}
    </Modal>
  );
}

function EditMailboxModal({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const [name, setName] = useState("");
  const [quota, setQuota] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  if ((mailbox?.id ?? null) !== loaded) {
    setLoaded(mailbox?.id ?? null);
    setName(mailbox?.name ?? "");
    setQuota(mailbox?.quota ? Math.round((mailbox.quota / GB) * 10) / 10 : null);
  }
  const save = useAction(
    () =>
      patch(`/mailboxes/${mailbox!.id}`, { name, quota: quota ? Math.round(quota * GB) : null }),
    { invalidate: [["mailboxes"]], success: "Zapisano", onSuccess: onClose },
  );
  return (
    <Modal
      open={!!mailbox}
      onOpenChange={(o) => !o && onClose()}
      title={mailbox?.address ?? ""}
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
        <Field label="Nazwa wyświetlana">
          <TextField value={name} onValueChange={setName} />
        </Field>
        <Field label="Limit miejsca (GB)" description="Zostaw puste dla braku limitu.">
          <NumberField value={quota} onValueChange={setQuota} min={0.1} step={1} />
        </Field>
      </div>
    </Modal>
  );
}
