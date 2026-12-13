import { useQuery } from "@tanstack/react-query";
import { Button, Card, Stat, Table } from "@tesseraui/react";
import { get, type Email, type Overview } from "../api.ts";
import { useMe } from "../App.tsx";
import { dateTime, number } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps, navigate } from "../router.ts";
import { Callout, EmailStatusBadge, Empty, ErrorState, Loading, PageHeader } from "../ui.tsx";

const SERIES = [
  { key: "delivered", label: "Dostarczone", color: "var(--ts-success)" },
  { key: "sent", label: "Wysłane", color: "var(--ts-accent)" },
  { key: "delivery_delayed", label: "Opóźnione", color: "var(--ts-warning)" },
  { key: "failed", label: "Błędy i zwrotki", color: "var(--ts-danger)" },
];

function seriesOf(status: string): string {
  if (status === "bounced" || status === "failed") return "failed";
  if (status === "delivered" || status === "delivery_delayed") return status;
  return "sent";
}

function Chart({ days }: { days: Overview["days"] }) {
  const list: { day: string; values: Record<string, number> }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    list.push({ day: d.toISOString().slice(0, 10), values: {} });
  }
  for (const row of days) {
    const entry = list.find((d) => d.day === row.day);
    if (!entry) continue;
    const key = seriesOf(row.status);
    entry.values[key] = (entry.values[key] ?? 0) + row.n;
  }
  const max = Math.max(1, ...list.map((d) => Object.values(d.values).reduce((a, b) => a + b, 0)));
  return (
    <div>
      <div className="chart" role="img" aria-label="Wysłane wiadomości w ostatnich 14 dniach">
        {list.map((d) => (
          <div className="chart-col" key={d.day} title={`${d.day}: ${Object.values(d.values).reduce((a, b) => a + b, 0)}`}>
            {SERIES.map((s) =>
              d.values[s.key] ? <div key={s.key} className="chart-bar" style={{ height: `${(d.values[s.key]! / max) * 100}%`, background: s.color }} /> : null,
            )}
          </div>
        ))}
      </div>
      <div className="chart-axis">
        {list.map((d, i) => (
          <span key={d.day}>{i % 2 === 1 ? "" : `${Number(d.day.slice(8))}.${d.day.slice(5, 7)}`}</span>
        ))}
      </div>
      <div className="legend" style={{ marginTop: 12 }}>
        {SERIES.map((s) => (
          <span key={s.key}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function OverviewPage() {
  const me = useMe();
  const query = useQuery({ queryKey: ["overview"], queryFn: () => get<Overview>("/overview"), refetchInterval: 30_000 });
  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  const o = query.data;
  const total = Object.values(o.counts).reduce((a, b) => a + b, 0);
  const delivered = o.counts.delivered ?? 0;
  const problems = (o.counts.bounced ?? 0) + (o.counts.failed ?? 0);
  const finished = delivered + problems;
  const rate = finished ? Math.round((delivered / finished) * 1000) / 10 : null;

  return (
    <div className="page">
      <PageHeader
        title={`Cześć, ${me.user.name.split(" ")[0]}`}
        description="Ostatnie 30 dni wysyłki i poczty przychodzącej."
        actions={
          <>
            <Button startIcon={<Icon name="globe" />} onClick={() => navigate("/domains")}>
              Domeny
            </Button>
            <Button variant="primary" startIcon={<Icon name="send" />} onClick={() => navigate("/emails?compose=1")}>
              Nowa wiadomość
            </Button>
          </>
        }
      />
      {o.domains.total === 0 && (
        <Callout icon="globe">
          Zacznij od dodania domeny. Dostaniesz rekordy DNS (DKIM, SPF, MX), a po weryfikacji możesz wysyłać z niej maile przez API, SMTP i panel.{" "}
          <a href="/domains" onClick={(e) => (e.preventDefault(), navigate("/domains"))}>
            Dodaj domenę
          </a>
        </Callout>
      )}
      <div className="stats">
        <Stat label="Wysłane" value={number(total)} period="30 dni" description={o.limit ? `Limit: ${number(o.limit)} / mies.` : undefined} />
        <Stat label="Dostarczalność" value={rate === null ? "—" : `${String(rate).replace(".", ",")}%`} description={`${number(delivered)} dostarczonych`} />
        <Stat label="Odbite i błędy" value={number(problems)} description={o.counts.delivery_delayed ? `${o.counts.delivery_delayed} opóźnionych` : "Brak opóźnień"} />
        <Stat label="Przekierowane" value={number(o.forwarded)} description="Poczta przychodząca" />
        <Stat label="Domeny" value={`${o.domains.verified} / ${o.domains.total}`} description="Zweryfikowane" />
      </div>
      <Card>
        <Card.Header>
          <Card.Title>Wysyłka w ostatnich 14 dniach</Card.Title>
        </Card.Header>
        <Card.Body>
          <Chart days={o.days} />
        </Card.Body>
      </Card>
      <Card flush>
        <Card.Header>
          <Card.Title>Ostatnie wiadomości</Card.Title>
          <Card.Action>
            <Button size="sm" variant="ghost" onClick={() => navigate("/emails")}>
              Wszystkie
            </Button>
          </Card.Action>
        </Card.Header>
        {o.recent.length ? <RecentTable rows={o.recent} /> : <Empty icon="send" title="Jeszcze nic nie wysłano" description="Wyślij pierwszą wiadomość przez API albo z panelu." />}
      </Card>
    </div>
  );
}

function RecentTable({ rows }: { rows: Email[] }) {
  return (
    <Table
      caption="Ostatnie wiadomości"
      rows={rows}
      getRowId={(r) => r.id}
      columns={[
        { id: "to", header: "Do", cell: (r) => <span className="trunc">{r.to.join(", ")}</span> },
        {
          id: "subject",
          header: "Temat",
          cell: (r) => (
            <a className="cell-link trunc" {...linkProps(`/emails/${r.id}`)}>
              {r.subject || "(bez tematu)"}
            </a>
          ),
        },
        { id: "status", header: "Status", cell: (r) => <EmailStatusBadge status={r.last_event} />, width: 150 },
        { id: "date", header: "Data", cell: (r) => <span className="muted">{dateTime(r.created_at)}</span>, width: 150 },
      ]}
    />
  );
}
