import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Badge, Button, Card, Field, Modal, SearchField, Select, Table, Tabs, TextField, Textarea, Timeline, type StatusTone } from "@tesseraui/react";
import { useEffect, useState } from "react";
import { get, post, type Domain, type Email, type EmailDetail, type Template } from "../api.ts";
import { useMe } from "../App.tsx";
import { dateTime, fullDateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps, navigate, useSearch } from "../router.ts";
import { Callout, CopyButton, EMAIL_STATUSES, EmailStatusBadge, Empty, ErrorState, Loading, PageHeader, splitAddresses, useAction } from "../ui.tsx";

interface EmailListRow extends Email {
  created_ms: number;
}

export function EmailsPage() {
  const search = useSearch();
  const [composeOpen, setComposeOpen] = useState(search.get("compose") === "1");
  const [status, setStatus] = useState<string | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (search.get("compose") === "1") navigate("/emails", true);
  }, [search]);

  const domains = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains") });
  const list = useInfiniteQuery({
    queryKey: ["emails", status, domain, term],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (domain) params.set("domain", domain);
      if (term) params.set("q", term);
      if (pageParam) params.set("before", String(pageParam));
      return get<{ data: EmailListRow[]; has_more: boolean }>(`/emails?${params}`);
    },
    getNextPageParam: (last) => (last.has_more ? last.data.at(-1)?.created_ms : undefined),
    refetchInterval: 15_000,
  });

  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const filtered = !!(status || domain || term);

  return (
    <div className="page">
      <PageHeader
        title="Wiadomości"
        description="Każdy mail wysłany przez API, SMTP albo z panelu, z historią doręczenia."
        actions={
          <Button variant="primary" startIcon={<Icon name="send" />} onClick={() => setComposeOpen(true)}>
            Nowa wiadomość
          </Button>
        }
      />
      <div className="filters">
        <SearchField className="grow" aria-label="Szukaj" placeholder="Szukaj po temacie, adresie lub ID" value={q} onValueChange={setQ} />
        <div className="select">
          <Select aria-label="Status" placeholder="Wszystkie statusy" value={status} onValueChange={setStatus} options={[{ value: "", label: "Wszystkie statusy" }, ...EMAIL_STATUSES]} />
        </div>
        <div className="select">
          <Select
            aria-label="Domena"
            placeholder="Wszystkie domeny"
            value={domain}
            onValueChange={setDomain}
            options={[{ value: "", label: "Wszystkie domeny" }, ...(domains.data?.data ?? []).map((d) => ({ value: d.id, label: d.name }))]}
          />
        </div>
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} retry={() => list.refetch()} />
      ) : (
        <Card flush>
          <Table
            caption="Wiadomości"
            rows={rows}
            getRowId={(r) => r.id}
            emptyState={
              filtered ? (
                <Empty icon="search" title="Nic nie pasuje do filtrów" />
              ) : (
                <Empty icon="send" title="Jeszcze nic nie wysłano" description="Wiadomości wysłane przez API, SMTP i panel pojawią się tutaj." />
              )
            }
            columns={[
              {
                id: "subject",
                header: "Temat",
                cell: (r) => (
                  <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                    <a className="cell-link trunc" {...linkProps(`/emails/${r.id}`)}>
                      {r.subject || "(bez tematu)"}
                    </a>
                    <span className="muted small trunc">{r.to.join(", ")}</span>
                  </div>
                ),
              },
              { id: "from", header: "Od", cell: (r) => <span className="trunc muted">{r.from}</span>, width: 220 },
              { id: "source", header: "Źródło", cell: (r) => <SourceBadge source={r.source} apiKey={r.api_key} />, width: 120 },
              { id: "status", header: "Status", cell: (r) => <EmailStatusBadge status={r.last_event} />, width: 140 },
              { id: "date", header: "Data", cell: (r) => <span className="muted">{dateTime(r.scheduled_at && r.last_event === "scheduled" ? r.scheduled_at : r.created_at)}</span>, width: 150 },
            ]}
          />
        </Card>
      )}
      {list.hasNextPage && (
        <div className="row" style={{ justifyContent: "center" }}>
          <Button loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
            Pokaż starsze
          </Button>
        </div>
      )}
      <ComposeModal open={composeOpen} onOpenChange={setComposeOpen} />
    </div>
  );
}

function SourceBadge({ source, apiKey }: { source?: string; apiKey?: string | null }) {
  const label = source === "api" ? "API" : source === "smtp" ? "SMTP" : source === "test" ? "Test" : "Panel";
  return (
    <Badge tone="neutral" variant="soft" title={apiKey ?? undefined}>
      {label}
    </Badge>
  );
}

function ComposeModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const me = useMe();
  const domains = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains"), enabled: open });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => get<{ data: Template[] }>("/templates"), enabled: open });
  const [mode, setMode] = useState("text");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [variables, setVariables] = useState("{}");
  const [schedule, setSchedule] = useState("");

  const verified = (domains.data?.data ?? []).filter((d) => d.status === "verified");
  const template = templates.data?.data.find((t) => t.id === templateId);

  useEffect(() => {
    if (!from && verified[0]) setFrom(`kontakt@${verified[0].name}`);
  }, [verified, from]);

  useEffect(() => {
    if (!template) return;
    const sample: Record<string, string> = {};
    for (const key of template.detected_variables) sample[key] = template.variables.find((v) => v.key === key)?.sample ?? "";
    setVariables(JSON.stringify(sample, null, 2));
  }, [template]);

  const send = useAction(
    () => {
      let vars: Record<string, unknown> = {};
      if (mode === "template") {
        try {
          vars = JSON.parse(variables || "{}");
        } catch {
          throw new Error("Zmienne muszą być poprawnym JSON-em.");
        }
      }
      return post<{ id: string }>("/emails/send", {
        from: from || undefined,
        to: splitAddresses(to),
        ...(mode === "template"
          ? { template: { id: templateId, variables: vars }, subject: subject || undefined }
          : mode === "html"
            ? { subject, html: body }
            : { subject, text: body }),
        scheduled_at: schedule ? new Date(schedule).toISOString() : undefined,
      });
    },
    {
      invalidate: [["emails"], ["overview"]],
      success: () => (schedule ? "Wiadomość zaplanowana" : "Wiadomość wysłana"),
      onSuccess: (result) => {
        onOpenChange(false);
        setTo("");
        setSubject("");
        setBody("");
        setSchedule("");
        navigate(`/emails/${result.id}`);
      },
    },
  );

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Nowa wiadomość"
      description="Wysyłka z panelu, przez te same kolejki co API."
      footer={
        <>
          <Modal.Close asChild>
            <Button>Anuluj</Button>
          </Modal.Close>
          <Button variant="primary" loading={send.isPending} onClick={() => send.mutate(undefined)} startIcon={<Icon name="send" />}>
            {schedule ? "Zaplanuj" : "Wyślij"}
          </Button>
        </>
      }
    >
      <div className="stack">
        {domains.data && !verified.length && !me.server.allowUnverified && (
          <Callout tone="warning" icon="warn">
            Nie masz zweryfikowanej domeny. Wysyłka zadziała tylko z domeny, której rekordy DNS są poprawne.
          </Callout>
        )}
        <div className="grid-2">
          <Field label="Od" description='Np. "Firma <kontakt@twojadomena.pl>"'>
            <TextField value={from} onValueChange={setFrom} placeholder={verified[0] ? `kontakt@${verified[0].name}` : "kontakt@twojadomena.pl"} />
          </Field>
          <Field label="Do" description="Kilka adresów oddziel przecinkiem.">
            <TextField value={to} onValueChange={setTo} placeholder="jan@example.com" />
          </Field>
        </div>
        <Tabs.Root value={mode} onValueChange={setMode} variant="segmented">
          <Tabs.List>
            <Tabs.Trigger value="text">Tekst</Tabs.Trigger>
            <Tabs.Trigger value="html">HTML</Tabs.Trigger>
            <Tabs.Trigger value="template">Szablon</Tabs.Trigger>
          </Tabs.List>
        </Tabs.Root>
        {mode === "template" ? (
          <>
            <Field label="Szablon">
              <Select
                placeholder={templates.data?.data.length ? "Wybierz szablon" : "Brak szablonów"}
                value={templateId}
                onValueChange={setTemplateId}
                options={(templates.data?.data ?? []).map((t) => ({ value: t.id, label: t.name, code: t.alias }))}
              />
            </Field>
            <Field label="Zmienne (JSON)" description="Wartości podstawione w miejsce {{zmienna}}.">
              <Textarea value={variables} onValueChange={setVariables} minRows={4} autoResize className="mono" />
            </Field>
          </>
        ) : (
          <>
            <Field label="Temat">
              <TextField value={subject} onValueChange={setSubject} />
            </Field>
            <Field label={mode === "html" ? "Treść HTML" : "Treść"}>
              <Textarea value={body} onValueChange={setBody} minRows={8} autoResize className={mode === "html" ? "mono" : undefined} />
            </Field>
          </>
        )}
        <Field label="Zaplanuj wysyłkę" optional="opcjonalnie" description="Zostaw puste, żeby wysłać od razu.">
          <TextField type="datetime-local" value={schedule} onValueChange={setSchedule} />
        </Field>
      </div>
    </Modal>
  );
}

const EVENT_LABELS: Record<string, string> = {
  queued: "Przyjęta do wysyłki",
  scheduled: "Zaplanowana",
  sent: "Przekazana do serwera",
  delivered: "Dostarczona",
  delivery_delayed: "Opóźnienie doręczenia",
  bounced: "Odbita",
  failed: "Błąd wysyłki",
  canceled: "Anulowana",
};

const EVENT_TONES: Record<string, StatusTone> = {
  delivered: "success",
  sent: "accent",
  delivery_delayed: "warning",
  bounced: "danger",
  failed: "danger",
  scheduled: "info",
};

export function EmailPage({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["email", id],
    queryFn: () => get<EmailDetail>(`/emails/${id}`),
    refetchInterval: (q) => (q.state.data && ["queued", "sent", "scheduled", "delivery_delayed"].includes(q.state.data.last_event) ? 5_000 : false),
  });
  const [view, setView] = useState("preview");
  const cancel = useAction(() => post(`/emails/${id}/cancel`), { invalidate: [["email", id], ["emails"]], success: "Wysyłka anulowana" });

  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  const e = query.data;

  return (
    <div className="page">
      <PageHeader
        back={{ href: "/emails", label: "Wiadomości" }}
        title={e.subject || "(bez tematu)"}
        description={
          <span className="row wrap">
            <EmailStatusBadge status={e.last_event} />
            <span className="mono muted">{e.id}</span>
            <CopyButton value={e.id} label="Kopiuj ID" />
          </span>
        }
        actions={
          e.last_event === "scheduled" ? (
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
              Anuluj wysyłkę
            </Button>
          ) : undefined
        }
      />
      {e.error && (
        <Callout tone="danger" icon="alert">
          {e.error}
        </Callout>
      )}
      <div className="grid-2" style={{ alignItems: "start" }}>
        <Card>
          <Card.Header>
            <Card.Title>Szczegóły</Card.Title>
          </Card.Header>
          <Card.Body>
            <dl className="kv">
              <dt>Od</dt>
              <dd>{e.from}</dd>
              <dt>Do</dt>
              <dd>{e.to.join(", ")}</dd>
              {e.cc.length > 0 && (
                <>
                  <dt>DW</dt>
                  <dd>{e.cc.join(", ")}</dd>
                </>
              )}
              {e.bcc.length > 0 && (
                <>
                  <dt>UDW</dt>
                  <dd>{e.bcc.join(", ")}</dd>
                </>
              )}
              {e.reply_to.length > 0 && (
                <>
                  <dt>Odpowiedź do</dt>
                  <dd>{e.reply_to.join(", ")}</dd>
                </>
              )}
              <dt>Utworzono</dt>
              <dd>{fullDateTime(e.created_at)}</dd>
              {e.scheduled_at && (
                <>
                  <dt>Zaplanowano na</dt>
                  <dd>{fullDateTime(e.scheduled_at)}</dd>
                </>
              )}
              <dt>Źródło</dt>
              <dd>
                <SourceBadge source={e.source} /> {e.api_key && <span className="muted small">klucz „{e.api_key}”</span>}
              </dd>
              {e.template && (
                <>
                  <dt>Szablon</dt>
                  <dd>
                    {e.template.name} <span className="mono muted">{e.template.alias}</span>
                  </dd>
                </>
              )}
              {e.tags.length > 0 && (
                <>
                  <dt>Tagi</dt>
                  <dd className="chips">
                    {e.tags.map((t) => (
                      <Badge key={t.name} tone="neutral" variant="soft">
                        {t.name}={t.value}
                      </Badge>
                    ))}
                  </dd>
                </>
              )}
              {e.message_id && (
                <>
                  <dt>Message-ID</dt>
                  <dd className="mono small">{e.message_id}</dd>
                </>
              )}
            </dl>
          </Card.Body>
        </Card>
        <Card>
          <Card.Header>
            <Card.Title>Historia</Card.Title>
          </Card.Header>
          <Card.Body>
            {e.events.length ? (
              <Timeline.Root>
                {e.events.map((ev, i) => (
                  <Timeline.Item
                    key={i}
                    tone={EVENT_TONES[ev.type] ?? "neutral"}
                    time={fullDateTime(ev.created_at)}
                    dateTime={ev.created_at}
                    content={
                      <div className="stack-sm" style={{ gap: 2 }}>
                        <span>
                          <strong style={{ fontWeight: 500 }}>{EVENT_LABELS[ev.type] ?? ev.type}</strong>
                          {ev.recipient && <span className="muted"> · {ev.recipient}</span>}
                        </span>
                        {ev.detail && <span className="muted small">{ev.detail}</span>}
                      </div>
                    }
                  />
                ))}
              </Timeline.Root>
            ) : (
              <span className="muted">Brak zdarzeń.</span>
            )}
          </Card.Body>
        </Card>
      </div>
      <Card>
        <Card.Header>
          <Card.Title>Treść</Card.Title>
          <Card.Action>
            <Tabs.Root value={view} onValueChange={setView} variant="segmented">
              <Tabs.List>
                <Tabs.Trigger value="preview" disabled={!e.html}>
                  Podgląd
                </Tabs.Trigger>
                <Tabs.Trigger value="html" disabled={!e.html}>
                  HTML
                </Tabs.Trigger>
                <Tabs.Trigger value="text">Tekst</Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
          </Card.Action>
        </Card.Header>
        <Card.Body>
          {view === "preview" && e.html ? (
            <iframe className="preview-frame" title="Podgląd wiadomości" sandbox="" srcDoc={e.html} />
          ) : view === "html" && e.html ? (
            <pre className="code" style={{ maxHeight: 520 }}>
              {e.html}
            </pre>
          ) : (
            <pre className="code" style={{ whiteSpace: "pre-wrap", maxHeight: 520 }}>
              {e.text || "(brak wersji tekstowej)"}
            </pre>
          )}
        </Card.Body>
      </Card>
    </div>
  );
}
