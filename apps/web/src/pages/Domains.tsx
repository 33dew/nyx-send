import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Badge, Button, Card, Field, IconButton, Modal, Select, Switch, Table, Tabs, TextField, Textarea, type StatusTone } from "@tesseraui/react";
import { useState } from "react";
import { del, get, patch, post, type AdminUser, type Domain, type Forward, type FullDnsRecord } from "../api.ts";
import { useMe } from "../App.tsx";
import { ago } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps, navigate, useSearch } from "../router.ts";
import { Callout, CopyButton, DomainStatusBadge, Empty, ErrorState, Loading, PageHeader, splitAddresses, useAction } from "../ui.tsx";
import { DomainMailboxes } from "./Mailboxes.tsx";

export function DomainsPage() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains") });

  return (
    <div className="page">
      <PageHeader
        title="Domeny"
        description="Podepnij domenę, ustaw rekordy DNS i wysyłaj z niej maile. Przychodzącą pocztę możesz przekierować albo trzymać w skrzynkach."
        actions={
          <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)}>
            Dodaj domenę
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
            caption="Domeny"
            rows={query.data.data}
            getRowId={(d) => d.id}
            emptyState={
              <Empty
                icon="globe"
                title="Nie masz jeszcze domen"
                description="Dodaj domenę, żeby wysyłać z niej maile i odbierać pocztę."
                actions={
                  <Button variant="primary" onClick={() => setOpen(true)}>
                    Dodaj domenę
                  </Button>
                }
              />
            }
            columns={[
              {
                id: "name",
                header: "Domena",
                accessor: (d) => d.name,
                cell: (d) => (
                  <a className="cell-link" {...linkProps(`/domains/${d.id}`)}>
                    {d.name}
                  </a>
                ),
              },
              { id: "status", header: "Status", cell: (d) => <DomainStatusBadge status={d.status} />, width: 170 },
              {
                id: "caps",
                header: "Możliwości",
                cell: (d) => (
                  <span className="row">
                    <Badge tone={d.sending ? "success" : "neutral"} variant="soft">
                      Wysyłka
                    </Badge>
                    <Badge tone={d.receiving ? "success" : "neutral"} variant="soft">
                      Odbiór
                    </Badge>
                  </span>
                ),
                width: 200,
              },
              {
                id: "inbound",
                header: "Poczta",
                cell: (d) => (
                  <span className="muted small">
                    {d.forwards.length} przekier. · {d.mailbox_count} skrz.
                  </span>
                ),
                width: 150,
              },
              ...(me.user.role === "admin" ? [{ id: "owner", header: "Klient", cell: (d: Domain) => <span className="muted">{d.owner?.name ?? "—"}</span>, width: 160 }] : []),
            ]}
          />
        </Card>
      )}
      <AddDomainModal open={open} onOpenChange={setOpen} />
    </div>
  );
}

function AddDomainModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const me = useMe();
  const isAdmin = me.user.role === "admin";
  const [name, setName] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  const users = useQuery({ queryKey: ["users"], queryFn: () => get<{ data: AdminUser[] }>("/users"), enabled: open && isAdmin });
  const add = useAction(() => post<Domain>("/domains", { name: name.trim().toLowerCase(), user_id: owner || undefined }), {
    invalidate: [["domains"], ["overview"]],
    success: "Domena dodana",
    onSuccess: (d) => {
      onOpenChange(false);
      setName("");
      navigate(`/domains/${d.id}`);
    },
  });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Dodaj domenę"
      description="Po dodaniu dostaniesz rekordy DNS do ustawienia u rejestratora."
      footer={
        <>
          <Modal.Close asChild>
            <Button>Anuluj</Button>
          </Modal.Close>
          <Button variant="primary" loading={add.isPending} disabled={!name.trim()} onClick={() => add.mutate(undefined)}>
            Dodaj
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) add.mutate(undefined);
        }}
      >
        <Field label="Domena" description="Możesz użyć subdomeny, np. mail.firma.pl, żeby nie ruszać głównej poczty.">
          <TextField value={name} onValueChange={setName} placeholder="firma.pl" autoFocus />
        </Field>
        {isAdmin && (
          <Field label="Klient" optional="opcjonalnie" description="Domyślnie domena należy do Ciebie.">
            <Select
              placeholder="Ja"
              value={owner}
              onValueChange={setOwner}
              options={(users.data?.data ?? []).map((u) => ({ value: u.id, label: u.name, description: u.email }))}
            />
          </Field>
        )}
      </form>
    </Modal>
  );
}

const RECORD_TONE: Record<FullDnsRecord["status"], { tone: StatusTone; label: string }> = {
  ok: { tone: "success", label: "OK" },
  warn: { tone: "warning", label: "Do poprawy" },
  mismatch: { tone: "danger", label: "Inna wartość" },
  missing: { tone: "neutral", label: "Brak" },
  error: { tone: "danger", label: "Błąd" },
};

const KIND_LABEL: Record<FullDnsRecord["kind"], string> = {
  dkim: "DKIM",
  spf: "SPF",
  mx: "MX",
  dmarc: "DMARC",
  other: "Inne",
};

export function DomainPage({ id }: { id: string }) {
  const me = useMe();
  const search = useSearch();
  const [tab, setTab] = useState(search.get("tab") ?? "dns");
  const query = useQuery({ queryKey: ["domain", id], queryFn: () => get<Domain>(`/domains/${id}`) });
  const verify = useAction(() => post<Domain>(`/domains/${id}/verify`), {
    invalidate: [["domain", id], ["domains"]],
    success: (d) => (d.status === "verified" ? "Domena zweryfikowana" : "Sprawdzono DNS, nie wszystko jest jeszcze gotowe"),
  });

  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  const d = query.data;

  return (
    <div className="page">
      <PageHeader
        back={{ href: "/domains", label: "Domeny" }}
        title={d.name}
        description={
          <span className="row wrap">
            <DomainStatusBadge status={d.status} />
            {d.checked_at && <span className="muted small">Sprawdzono {ago(d.checked_at)}</span>}
            {me.user.role === "admin" && d.owner && <span className="muted small">· {d.owner.name}</span>}
          </span>
        }
        actions={
          <Button startIcon={<Icon name="refresh" />} loading={verify.isPending} onClick={() => verify.mutate(undefined)}>
            Sprawdź DNS
          </Button>
        }
      />
      <Tabs.Root value={tab} onValueChange={setTab}>
        <Tabs.List>
          <Tabs.Trigger value="dns">Rekordy DNS</Tabs.Trigger>
          <Tabs.Trigger value="forwards" count={d.forwards.length || undefined}>
            Przekierowania
          </Tabs.Trigger>
          <Tabs.Trigger value="mailboxes" count={d.mailbox_count || undefined}>
            Skrzynki
          </Tabs.Trigger>
          <Tabs.Trigger value="settings">Ustawienia</Tabs.Trigger>
        </Tabs.List>
      </Tabs.Root>
      {tab === "dns" && <DnsTab domain={d} />}
      {tab === "forwards" && <ForwardsTab domain={d} />}
      {tab === "mailboxes" && <DomainMailboxes domain={d} />}
      {tab === "settings" && <SettingsTab domain={d} />}
    </div>
  );
}

function DnsTab({ domain }: { domain: Domain }) {
  const records = domain.all_records;
  return (
    <div className="stack">
      {domain.status === "verified" ? (
        <Callout tone="success" icon="shieldok">
          Domena jest gotowa do wysyłki. {domain.receiving ? "Rekord MX też jest ustawiony, więc poczta przychodząca trafia na serwer." : "Ustaw rekord MX, jeśli chcesz też odbierać pocztę na tej domenie."}
        </Callout>
      ) : (
        <Callout icon="info">
          Dodaj poniższe rekordy u rejestratora domeny (np. w panelu OVH, home.pl, Cloudflare). Wymagane do wysyłki są DKIM i SPF. Zmiany DNS mogą potrzebować do kilku godzin,
          a status sprawdzamy automatycznie co kilka minut.
        </Callout>
      )}
      {records.length ? (
        <Card flush>
          <Table
            caption="Rekordy DNS"
            rows={records}
            getRowId={(r, i) => `${r.kind}-${r.host}-${i}`}
            columns={[
              {
                id: "kind",
                header: "Rekord",
                cell: (r) => (
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <strong style={{ fontWeight: 500 }}>{KIND_LABEL[r.kind]}</strong>
                    <span className="muted small">{r.required ? "wymagany" : "zalecany"}</span>
                  </span>
                ),
                width: 110,
              },
              { id: "type", header: "Typ", cell: (r) => <span className="mono">{r.type}</span>, width: 70 },
              {
                id: "host",
                header: "Nazwa",
                cell: (r) => (
                  <span className="row">
                    <span className="dns-value">{r.host}</span>
                    <CopyButton value={r.host} label="Kopiuj nazwę" />
                  </span>
                ),
              },
              {
                id: "value",
                header: "Wartość",
                cell: (r) => (
                  <span className="row" style={{ alignItems: "flex-start" }}>
                    <span className="dns-value">
                      {r.priority !== undefined ? `${r.priority} ` : ""}
                      {r.value}
                    </span>
                    <CopyButton value={r.value} label="Kopiuj wartość" />
                  </span>
                ),
              },
              {
                id: "status",
                header: "Status",
                cell: (r) => (
                  <Badge tone={RECORD_TONE[r.status].tone} variant="dot" title={r.found.length ? `Znaleziono: ${r.found.join(" | ")}` : undefined}>
                    {RECORD_TONE[r.status].label}
                  </Badge>
                ),
                width: 130,
              },
            ]}
          />
        </Card>
      ) : (
        <Empty icon="globe" title="Brak rekordów" description="Kliknij „Sprawdź DNS”, żeby pobrać rekordy." />
      )}
    </div>
  );
}

function ForwardsTab({ domain }: { domain: Domain }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Forward | null>(null);
  const invalidate = [["domain", domain.id], ["domains"]];
  const toggle = useAction((f: Forward) => patch(`/forwards/${f.id}`, { enabled: !f.enabled }), { invalidate });
  const remove = useAction((f: Forward) => del(`/forwards/${f.id}`), { invalidate, success: "Przekierowanie usunięte" });

  return (
    <div className="stack">
      <div className="row-between">
        <span className="muted">Poczta na te adresy jest przekazywana dalej, z zachowaniem nadawcy i treści. Spam jest wstrzymywany i widać go w zakładce Odebrane.</span>
        <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)}>
          Dodaj przekierowanie
        </Button>
      </div>
      {!domain.receiving && (
        <Callout tone="warning" icon="warn">
          Rekord MX tej domeny nie wskazuje na serwer, więc poczta jeszcze tu nie trafi. Ustaw MX z zakładki „Rekordy DNS”.
        </Callout>
      )}
      <Card flush>
        <Table
          caption="Przekierowania"
          rows={domain.forwards}
          getRowId={(f) => f.id}
          emptyState={<Empty icon="forward" title="Brak przekierowań" description="Np. kontakt@ albo catch-all na Twoją skrzynkę w Gmailu." />}
          columns={[
            {
              id: "address",
              header: "Adres",
              cell: (f) => (
                <span className="row">
                  <span className="mono">{f.address}</span>
                  {f.catch_all && (
                    <Badge tone="info" variant="soft">
                      catch-all
                    </Badge>
                  )}
                </span>
              ),
            },
            {
              id: "to",
              header: "Przekazuj do",
              cell: (f) => (
                <span className="stack-sm" style={{ gap: 2 }}>
                  {f.destinations.map((d) => (
                    <span key={d} className="small">
                      {d}
                    </span>
                  ))}
                </span>
              ),
            },
            {
              id: "enabled",
              header: "Aktywne",
              cell: (f) => <Switch aria-label="Aktywne" checked={f.enabled} onCheckedChange={() => toggle.mutate(f)} />,
              width: 100,
            },
          ]}
          rowActions={(f) => (
            <span className="row">
              <IconButton size="sm" variant="ghost" aria-label="Edytuj" tooltip onClick={() => setEditing(f)}>
                <Icon name="pen" size={14} />
              </IconButton>
              <AlertDialog
                title="Usunąć przekierowanie?"
                description={`Poczta na ${f.address} przestanie być przekazywana.`}
                confirmLabel="Usuń"
                variant="danger"
                onConfirm={() => remove.mutateAsync(f)}
                trigger={
                  <IconButton size="sm" variant="ghost" aria-label="Usuń" tooltip>
                    <Icon name="trash" size={14} />
                  </IconButton>
                }
              />
            </span>
          )}
        />
      </Card>
      <ForwardModal domain={domain} open={open || !!editing} forward={editing} onClose={() => (setOpen(false), setEditing(null))} />
    </div>
  );
}

function ForwardModal({ domain, open, forward, onClose }: { domain: Domain; open: boolean; forward: Forward | null; onClose: () => void }) {
  const [local, setLocal] = useState("");
  const [catchAll, setCatchAll] = useState(false);
  const [destinations, setDestinations] = useState("");
  const [loaded, setLoaded] = useState<string | null>(null);
  const key = forward?.id ?? (open ? "new" : null);
  if (key !== loaded) {
    setLoaded(key);
    setLocal(forward && !forward.catch_all ? forward.local_part : "");
    setCatchAll(forward?.catch_all ?? false);
    setDestinations(forward?.destinations.join("\n") ?? "");
  }
  const invalidate = [["domain", domain.id], ["domains"]];
  const save = useAction(
    () =>
      forward
        ? patch(`/forwards/${forward.id}`, { destinations: splitAddresses(destinations) })
        : post(`/domains/${domain.id}/forwards`, { local_part: catchAll ? "*" : local.trim().toLowerCase(), destinations: splitAddresses(destinations) }),
    { invalidate, success: forward ? "Zapisano" : "Przekierowanie dodane", onSuccess: onClose },
  );

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={forward ? `Edytuj ${forward.address}` : "Nowe przekierowanie"}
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
        {!forward && (
          <>
            <Switch label="Catch-all" description="Przekazuj pocztę na każdy adres w domenie, który nie ma własnej reguły ani skrzynki." checked={catchAll} onCheckedChange={setCatchAll} />
            {!catchAll && (
              <Field label="Adres">
                <TextField value={local} onValueChange={setLocal} placeholder="kontakt" endAddon={`@${domain.name}`} autoFocus />
              </Field>
            )}
          </>
        )}
        <Field label="Przekazuj do" description="Jeden adres w linii, maksymalnie 10.">
          <Textarea value={destinations} onValueChange={setDestinations} minRows={3} autoResize placeholder="ja@gmail.com" />
        </Field>
      </div>
    </Modal>
  );
}

function SettingsTab({ domain }: { domain: Domain }) {
  const me = useMe();
  const isAdmin = me.user.role === "admin";
  const users = useQuery({ queryKey: ["users"], queryFn: () => get<{ data: AdminUser[] }>("/users"), enabled: isAdmin });
  const owner = useAction((userId: string) => patch(`/domains/${domain.id}`, { user_id: userId }), { invalidate: [["domain", domain.id], ["domains"]], success: "Zmieniono właściciela" });
  const remove = useAction(() => del(`/domains/${domain.id}`), {
    invalidate: [["domains"], ["overview"]],
    success: "Domena usunięta",
    onSuccess: () => navigate("/domains", true),
  });

  return (
    <div className="stack">
      {isAdmin && (
        <Card>
          <Card.Header>
            <Card.Title>Klient</Card.Title>
            <Card.Description>Właściciel domeny widzi jej wiadomości, przekierowania i skrzynki.</Card.Description>
          </Card.Header>
          <Card.Body>
            <Select
              aria-label="Klient"
              value={domain.owner?.id ?? null}
              onValueChange={(v) => v && owner.mutate(v)}
              options={(users.data?.data ?? []).map((u) => ({ value: u.id, label: u.name, description: u.email }))}
            />
          </Card.Body>
        </Card>
      )}
      <Card>
        <Card.Header>
          <Card.Title>Usuń domenę</Card.Title>
          <Card.Description>
            {domain.adopted
              ? "Domena była już na serwerze pocztowym przed dodaniem, więc zostanie tam. Usuniemy tylko przekierowania, skrzynki utworzone w Nyx Send i historię."
              : "Usuwa domenę z serwera pocztowego razem ze skrzynkami utworzonymi w Nyx Send i przekierowaniami. Wysłane wiadomości zostają w historii."}
          </Card.Description>
        </Card.Header>
        <Card.Body>
          <AlertDialog
            title={`Usunąć ${domain.name}?`}
            description="Tej operacji nie da się cofnąć. Poczta w skrzynkach tej domeny zostanie skasowana."
            confirmLabel="Usuń domenę"
            confirmationText={domain.name}
            variant="danger"
            onConfirm={() => remove.mutateAsync(undefined)}
            trigger={
              <Button variant="danger" startIcon={<Icon name="trash" />}>
                Usuń domenę
              </Button>
            }
          />
        </Card.Body>
      </Card>
    </div>
  );
}
