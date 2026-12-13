import { useQuery } from "@tanstack/react-query";
import { Button, Card, Select, Table } from "@tesseraui/react";
import { useState } from "react";
import { get, post, type Domain, type Inbound } from "../api.ts";
import { dateTime } from "../format.ts";
import { Empty, ErrorState, InboundStatusBadge, Loading, PageHeader, useAction } from "../ui.tsx";

export function InboundPage() {
  const [domain, setDomain] = useState<string | null>(null);
  const domains = useQuery({ queryKey: ["domains"], queryFn: () => get<{ data: Domain[] }>("/domains") });
  const query = useQuery({
    queryKey: ["inbound", domain],
    queryFn: () => get<{ data: Inbound[] }>(`/inbound${domain ? `?domain=${domain}` : ""}`),
    refetchInterval: 15_000,
  });
  const release = useAction((row: Inbound) => post(`/inbound/${row.id}/release`), { invalidate: [["inbound"]], success: "Wiadomość przekazana" });

  return (
    <div className="page">
      <PageHeader
        title="Odebrane"
        description="Poczta przychodząca obsłużona przez przekierowania. Wiadomości oznaczone jako spam są wstrzymywane na 7 dni, możesz je przekazać ręcznie."
        actions={
          <div style={{ width: 220 }}>
            <Select
              aria-label="Domena"
              placeholder="Wszystkie domeny"
              value={domain}
              onValueChange={setDomain}
              options={[{ value: "", label: "Wszystkie domeny" }, ...(domains.data?.data ?? []).map((d) => ({ value: d.id, label: d.name }))]}
            />
          </div>
        }
      />
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => query.refetch()} />
      ) : (
        <Card flush>
          <Table
            caption="Poczta przychodząca"
            rows={query.data.data}
            getRowId={(r) => r.id}
            emptyState={<Empty icon="inbox" title="Nic jeszcze nie przyszło" description="Gdy ktoś napisze na adres z przekierowaniem, zobaczysz to tutaj." />}
            columns={[
              {
                id: "subject",
                header: "Wiadomość",
                cell: (r) => (
                  <span className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                    <span className="trunc" style={{ fontWeight: 500 }}>
                      {r.subject || "(bez tematu)"}
                    </span>
                    <span className="muted small trunc">od {r.sender || "nieznany nadawca"}</span>
                  </span>
                ),
              },
              {
                id: "route",
                header: "Trasa",
                cell: (r) => (
                  <span className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                    <span className="mono trunc">{r.recipient}</span>
                    {r.destinations.length > 0 && <span className="muted small trunc">→ {r.destinations.join(", ")}</span>}
                  </span>
                ),
                width: 280,
              },
              {
                id: "status",
                header: "Status",
                cell: (r) => (
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <InboundStatusBadge status={r.status} />
                    {r.error && <span className="small" style={{ color: "var(--ts-danger-text)" }}>{r.error}</span>}
                  </span>
                ),
                width: 190,
              },
              { id: "date", header: "Data", cell: (r) => <span className="muted">{dateTime(r.created_at)}</span>, width: 140 },
            ]}
            rowActions={(r) =>
              r.can_release ? (
                <Button size="sm" loading={release.isPending && release.variables?.id === r.id} onClick={() => release.mutate(r)}>
                  Przekaż
                </Button>
              ) : null
            }
          />
        </Card>
      )}
    </div>
  );
}
