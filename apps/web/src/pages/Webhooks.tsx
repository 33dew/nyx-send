import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Badge, Button, Card, Checkbox, Field, Modal, Switch, Table, TextField, toast } from "@tesseraui/react";
import { useState } from "react";
import { del, get, patch, post, type Webhook, type WebhookDelivery } from "../api.ts";
import { dateTime, fullDateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps, navigate } from "../router.ts";
import { Callout, CodeBlock, Empty, ErrorState, Loading, PageHeader, Secret, useAction } from "../ui.tsx";

const EVENT_LABELS: Record<string, string> = {
  "email.sent": "Wiadomość przekazana do serwera",
  "email.delivered": "Wiadomość dostarczona",
  "email.delivery_delayed": "Opóźnienie doręczenia",
  "email.bounced": "Wiadomość odbita",
  "email.failed": "Błąd wysyłki",
  "email.forwarded": "Poczta przychodząca przekazana",
  "email.forward_failed": "Błąd przekazania poczty",
};

interface WebhookList {
  events: string[];
  data: Webhook[];
}

export function WebhooksPage() {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["webhooks"], queryFn: () => get<WebhookList>("/webhooks") });

  return (
    <div className="page">
      <PageHeader
        title="Webhooki"
        description="Nyx Send wyśle POST na Twój adres przy każdym zdarzeniu: doręczeniu, zwrotce czy przekazaniu poczty. Podpis jest zgodny ze Svix, więc działają biblioteki do webhooków Resend."
        actions={
          <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => setOpen(true)}>
            Nowy webhook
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
            caption="Webhooki"
            rows={query.data.data}
            getRowId={(w) => w.id}
            emptyState={<Empty icon="link" title="Brak webhooków" description="Dodaj adres, pod który mamy wysyłać zdarzenia." />}
            columns={[
              {
                id: "url",
                header: "Adres",
                cell: (w) => (
                  <a className="cell-link mono trunc" {...linkProps(`/webhooks/${w.id}`)}>
                    {w.url}
                  </a>
                ),
              },
              { id: "events", header: "Zdarzenia", cell: (w) => <span className="muted">{w.events.length ? `${w.events.length} z ${query.data.events.length}` : "Wszystkie"}</span>, width: 120 },
              {
                id: "stats",
                header: "7 dni",
                cell: (w) => (
                  <span className="row">
                    <Badge tone="success" variant="soft">
                      {w.stats.delivered ?? 0} OK
                    </Badge>
                    {(w.stats.failed ?? 0) > 0 && (
                      <Badge tone="danger" variant="soft">
                        {w.stats.failed} błędów
                      </Badge>
                    )}
                    {(w.stats.pending ?? 0) > 0 && (
                      <Badge tone="warning" variant="soft">
                        {w.stats.pending} w kolejce
                      </Badge>
                    )}
                  </span>
                ),
                width: 240,
              },
              {
                id: "enabled",
                header: "Status",
                cell: (w) => (
                  <Badge tone={w.enabled ? "success" : "neutral"} variant="dot">
                    {w.enabled ? "Aktywny" : "Wyłączony"}
                  </Badge>
                ),
                width: 120,
              },
            ]}
          />
        </Card>
      )}
      <WebhookModal open={open} onClose={() => setOpen(false)} events={query.data?.events ?? []} />
    </div>
  );
}

function EventPicker({ events, value, onChange }: { events: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="stack-sm">
      {events.map((event) => (
        <Checkbox
          key={event}
          label={<span className="mono">{event}</span>}
          description={EVENT_LABELS[event]}
          checked={value.includes(event)}
          onCheckedChange={(checked) => onChange(checked ? [...value, event] : value.filter((e) => e !== event))}
        />
      ))}
    </div>
  );
}

function WebhookModal({ open, onClose, events, webhook }: { open: boolean; onClose: () => void; events: string[]; webhook?: Webhook }) {
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  if (open !== loaded) {
    setLoaded(open);
    if (open) {
      setUrl(webhook?.url ?? "");
      setSelected(webhook?.events ?? []);
    }
  }
  const save = useAction(
    () => (webhook ? patch(`/webhooks/${webhook.id}`, { url, events: selected }) : post<{ id: string }>("/webhooks", { url, events: selected })),
    {
      invalidate: [["webhooks"]],
      success: webhook ? "Zapisano" : "Webhook dodany",
      onSuccess: (r) => {
        onClose();
        if (!webhook && r && typeof r === "object" && "id" in r) navigate(`/webhooks/${(r as { id: string }).id}`);
      },
    },
  );

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={webhook ? "Edytuj webhook" : "Nowy webhook"}
      footer={
        <>
          <Button onClick={onClose}>Anuluj</Button>
          <Button variant="primary" loading={save.isPending} disabled={!url.trim()} onClick={() => save.mutate(undefined)}>
            Zapisz
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Adres URL" description="Musi odpowiadać kodem 2xx w ciągu 10 sekund.">
          <TextField value={url} onValueChange={setUrl} placeholder="https://twojaaplikacja.pl/webhooks/nyx-send" type="url" autoFocus />
        </Field>
        <Field label="Zdarzenia" description="Bez zaznaczenia wysyłamy wszystkie.">
          <EventPicker events={events} value={selected} onChange={setSelected} />
        </Field>
      </div>
    </Modal>
  );
}

const DELIVERY_TONE = { delivered: "success", failed: "danger", pending: "warning" } as const;
const DELIVERY_LABEL = { delivered: "Dostarczony", failed: "Nieudany", pending: "W kolejce" } as const;

export function WebhookPage({ id }: { id: string }) {
  const [editing, setEditing] = useState(false);
  const [payload, setPayload] = useState<WebhookDelivery | null>(null);
  const list = useQuery({ queryKey: ["webhooks"], queryFn: () => get<WebhookList>("/webhooks") });
  const deliveries = useQuery({ queryKey: ["webhook-deliveries", id], queryFn: () => get<{ data: WebhookDelivery[] }>(`/webhooks/${id}/deliveries`), refetchInterval: 10_000 });
  const invalidate = [["webhooks"], ["webhook-deliveries", id]];
  const test = useAction(() => post<{ ok: boolean; code?: number; error?: string }>(`/webhooks/${id}/test`), {
    invalidate,
    success: (r) => (r.ok ? `Test dostarczony (HTTP ${r.code})` : null),
    onSuccess: (r) => {
      if (!r.ok) toast.error(`Test nieudany${r.code ? ` (HTTP ${r.code})` : ""}`, { description: r.error });
    },
  });
  const toggle = useAction((enabled: boolean) => patch(`/webhooks/${id}`, { enabled }), { invalidate });
  const retry = useAction((d: WebhookDelivery) => post(`/webhooks/${id}/deliveries/${d.id}/retry`), { invalidate, success: "Ponowimy za chwilę" });
  const remove = useAction(() => del(`/webhooks/${id}`), { invalidate: [["webhooks"]], success: "Webhook usunięty", onSuccess: () => navigate("/webhooks", true) });

  if (list.isPending) return <Loading />;
  if (list.error) return <ErrorState error={list.error} retry={() => list.refetch()} />;
  const w = list.data.data.find((x) => x.id === id);
  if (!w) return <ErrorState error={new Error("Nie znaleziono webhooka.")} retry={() => navigate("/webhooks")} />;

  return (
    <div className="page">
      <PageHeader
        back={{ href: "/webhooks", label: "Webhooki" }}
        title={<span className="mono" style={{ fontSize: 18 }}>{w.url}</span>}
        actions={
          <>
            <Button startIcon={<Icon name="send" />} loading={test.isPending} onClick={() => test.mutate(undefined)}>
              Wyślij test
            </Button>
            <Button startIcon={<Icon name="pen" />} onClick={() => setEditing(true)}>
              Edytuj
            </Button>
            <AlertDialog
              title="Usunąć webhook?"
              description="Przestaniemy wysyłać zdarzenia na ten adres."
              confirmLabel="Usuń"
              variant="danger"
              onConfirm={() => remove.mutateAsync(undefined)}
              trigger={
                <Button variant="danger" startIcon={<Icon name="trash" />}>
                  Usuń
                </Button>
              }
            />
          </>
        }
      />
      <div className="grid-2" style={{ alignItems: "start" }}>
        <Card>
          <Card.Header>
            <Card.Title>Klucz podpisu</Card.Title>
            <Card.Description>Weryfikuj nagłówki webhook-id, webhook-timestamp i webhook-signature (HMAC SHA-256).</Card.Description>
          </Card.Header>
          <Card.Body>
            <div className="stack">
              <Secret value={w.secret} />
              <Switch label="Aktywny" checked={w.enabled} onCheckedChange={(v) => toggle.mutate(v)} />
            </div>
          </Card.Body>
        </Card>
        <Card>
          <Card.Header>
            <Card.Title>Zdarzenia</Card.Title>
          </Card.Header>
          <Card.Body>
            <div className="chips">
              {(w.events.length ? w.events : list.data.events).map((e) => (
                <Badge key={e} tone="neutral" variant="soft">
                  {e}
                </Badge>
              ))}
            </div>
          </Card.Body>
        </Card>
      </div>
      <Card flush>
        <Card.Header>
          <Card.Title>Ostatnie dostawy</Card.Title>
          <Card.Description>Nieudane próby ponawiamy przez około dobę: po 5 s, 5 min, 30 min, 2 h, 5 h i 10 h.</Card.Description>
        </Card.Header>
        {deliveries.isPending ? (
          <Loading />
        ) : (
          <Table
            caption="Dostawy"
            rows={deliveries.data?.data ?? []}
            getRowId={(d) => d.id}
            emptyState={<Empty icon="activity" title="Jeszcze nic nie wysłaliśmy" description="Kliknij „Wyślij test”, żeby sprawdzić połączenie." />}
            columns={[
              {
                id: "event",
                header: "Zdarzenie",
                cell: (d) => (
                  <button type="button" className="cell-link mono" style={{ all: "unset", cursor: "pointer", fontFamily: "var(--ts-font-mono)", fontSize: 12.5 }} onClick={() => setPayload(d)}>
                    {d.event}
                  </button>
                ),
              },
              {
                id: "status",
                header: "Status",
                cell: (d) => (
                  <Badge tone={DELIVERY_TONE[d.status]} variant="dot">
                    {DELIVERY_LABEL[d.status]}
                    {d.response_code ? ` · ${d.response_code}` : ""}
                  </Badge>
                ),
                width: 170,
              },
              { id: "attempts", header: "Próby", cell: (d) => <span className="muted">{d.attempts}</span>, width: 80, numeric: true },
              {
                id: "date",
                header: "Data",
                cell: (d) => (
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <span className="muted">{dateTime(d.created_at)}</span>
                    {d.status === "pending" && d.next_attempt_at && <span className="faint small">kolejna: {dateTime(d.next_attempt_at)}</span>}
                  </span>
                ),
                width: 170,
              },
            ]}
            rowActions={(d) =>
              d.status === "failed" ? (
                <Button size="sm" onClick={() => retry.mutate(d)}>
                  Ponów
                </Button>
              ) : null
            }
          />
        )}
      </Card>
      <WebhookModal open={editing} onClose={() => setEditing(false)} events={list.data.events} webhook={w} />
      <Modal open={!!payload} onOpenChange={(o) => !o && setPayload(null)} size="lg" title={payload?.event ?? ""} description={payload ? fullDateTime(payload.created_at) : undefined}>
        {payload && <CodeBlock code={JSON.stringify(payload.payload, null, 2)} />}
      </Modal>
      {!w.enabled && (
        <Callout tone="warning" icon="warn">
          Webhook jest wyłączony, nowe zdarzenia nie są zapisywane.
        </Callout>
      )}
    </div>
  );
}
