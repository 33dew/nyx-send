import { useQuery } from "@tanstack/react-query";
import { AlertDialog, Button, Card, Field, Modal, Table, Tabs, TextField, Textarea } from "@tesseraui/react";
import { useEffect, useMemo, useState } from "react";
import { del, get, patch, post, type Template, type TemplateVariable } from "../api.ts";
import { useMe } from "../App.tsx";
import { dateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkProps, navigate } from "../router.ts";
import { Callout, CodeBlock, Empty, ErrorState, Loading, PageHeader, splitAddresses, useAction } from "../ui.tsx";

export function TemplatesPage() {
  const [starters, setStarters] = useState(false);
  const query = useQuery({ queryKey: ["templates"], queryFn: () => get<{ data: Template[] }>("/templates") });

  return (
    <div className="page">
      <PageHeader
        title="Szablony"
        description="Gotowe maile ze zmiennymi, np. {{name}}. Wysyłasz je przez API podając alias i wartości zmiennych."
        actions={
          <>
            <Button startIcon={<Icon name="download" />} onClick={() => setStarters(true)}>
              Gotowe szablony
            </Button>
            <Button variant="primary" startIcon={<Icon name="plus" />} onClick={() => navigate("/templates/new")}>
              Nowy szablon
            </Button>
          </>
        }
      />
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => query.refetch()} />
      ) : (
        <Card flush>
          <Table
            caption="Szablony"
            rows={query.data.data}
            getRowId={(t) => t.id}
            emptyState={
              <Empty
                icon="filetext"
                title="Brak szablonów"
                description="Zacznij od gotowych: weryfikacja e-maila, reset hasła, kod logowania, zaproszenie, potwierdzenie zamówienia i formularz kontaktowy."
                actions={
                  <Button variant="primary" onClick={() => setStarters(true)}>
                    Dodaj gotowe szablony
                  </Button>
                }
              />
            }
            columns={[
              {
                id: "name",
                header: "Nazwa",
                accessor: (t) => t.name,
                cell: (t) => (
                  <span className="stack-sm" style={{ gap: 2 }}>
                    <a className="cell-link" {...linkProps(`/templates/${t.id}`)}>
                      {t.name}
                    </a>
                    <span className="mono muted small">{t.alias}</span>
                  </span>
                ),
              },
              { id: "subject", header: "Temat", cell: (t) => <span className="trunc muted">{t.subject}</span> },
              {
                id: "vars",
                header: "Zmienne",
                cell: (t) => (
                  <span className="muted small trunc">
                    {t.detected_variables.slice(0, 4).join(", ")}
                    {t.detected_variables.length > 4 ? ` +${t.detected_variables.length - 4}` : ""}
                  </span>
                ),
                width: 220,
              },
              { id: "updated", header: "Zmieniony", accessor: (t) => t.updated_at, cell: (t) => <span className="muted">{dateTime(t.updated_at)}</span>, width: 150 },
            ]}
          />
        </Card>
      )}
      <StartersModal open={starters} onOpenChange={setStarters} />
    </div>
  );
}

function StartersModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [color, setColor] = useState("#5B43D6");
  const install = useAction(() => post<{ added: number }>("/templates/starters", { name, url, color }), {
    invalidate: [["templates"]],
    success: (r) => (r.added ? `Dodano ${r.added} szablonów` : "Wszystkie gotowe szablony już masz"),
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Gotowe szablony"
      description="Sześć szablonów po polsku z prostym, czytelnym układem. Podaj nazwę firmy i kolor, resztę zmienisz później."
      footer={
        <>
          <Modal.Close asChild>
            <Button>Anuluj</Button>
          </Modal.Close>
          <Button variant="primary" loading={install.isPending} onClick={() => install.mutate(undefined)}>
            Dodaj szablony
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Nazwa firmy">
          <TextField value={name} onValueChange={setName} placeholder="Twoja firma" autoFocus />
        </Field>
        <Field label="Adres strony">
          <TextField value={url} onValueChange={setUrl} placeholder="https://twojafirma.pl" type="url" />
        </Field>
        <Field label="Kolor przycisków">
          <div className="row">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Kolor" style={{ width: 40, height: 32, border: 0, padding: 0, background: "none" }} />
            <TextField value={color} onValueChange={setColor} className="mono" style={{ width: 120 }} />
          </div>
        </Field>
      </div>
    </Modal>
  );
}

interface Draft {
  name: string;
  alias: string;
  subject: string;
  html: string;
  text: string;
  from: string;
  reply_to: string;
  variables: TemplateVariable[];
}

const EMPTY: Draft = {
  name: "",
  alias: "",
  subject: "",
  html: `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; color: #1f2328;">
    <p>Cześć {{name|"tam"}},</p>
    <p>Treść wiadomości.</p>
  </body>
</html>`,
  text: "",
  from: "",
  reply_to: "",
  variables: [],
};

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function parseSample(value: string): unknown {
  const trimmed = value.trim();
  if (!/^[[{]/.test(trimmed)) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function detect(...sources: string[]): string[] {
  const found = new Set<string>();
  for (const source of sources) {
    for (const m of source.matchAll(/\{\{\{?\s*[#^/]?\s*([a-zA-Z_][\w.]*)/g)) {
      const key = m[1]!.split(".")[0]!;
      if (key !== "this") found.add(key);
    }
  }
  return [...found];
}

export function TemplatePage({ id }: { id: string }) {
  const isNew = id === "new";
  const query = useQuery({ queryKey: ["template", id], queryFn: () => get<Template>(`/templates/${id}`), enabled: !isNew });
  if (!isNew && query.isPending) return <Loading />;
  if (!isNew && query.error) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  return <TemplateEditor key={id} template={isNew ? null : query.data!} />;
}

function TemplateEditor({ template }: { template: Template | null }) {
  const me = useMe();
  const [draft, setDraft] = useState<Draft>(() =>
    template
      ? {
          name: template.name,
          alias: template.alias,
          subject: template.subject,
          html: template.html,
          text: template.text ?? "",
          from: template.from ?? "",
          reply_to: template.reply_to ?? "",
          variables: template.variables,
        }
      : EMPTY,
  );
  const [aliasTouched, setAliasTouched] = useState(!!template);
  const [bodyTab, setBodyTab] = useState("html");
  const [previewTab, setPreviewTab] = useState("preview");
  const [testOpen, setTestOpen] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const detected = useMemo(() => detect(draft.subject, draft.html, draft.text), [draft.subject, draft.html, draft.text]);
  const variables = detected.map((key) => draft.variables.find((v) => v.key === key) ?? { key });
  const samples = Object.fromEntries(variables.flatMap((v) => (v.sample ?? v.fallback ? [[v.key, parseSample(v.sample ?? v.fallback!)]] : [])));

  const [preview, setPreview] = useState<{ subject: string; html: string; text: string | null; error: string | null } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      post<{ subject: string; html: string; text: string | null; error: string | null }>("/templates/preview", { subject: draft.subject, html: draft.html, text: draft.text, variables: samples })
        .then(setPreview)
        .catch(() => undefined);
    }, 350);
    return () => clearTimeout(t);
  }, [draft.subject, draft.html, draft.text, JSON.stringify(samples)]);

  const payload = () => ({
    name: draft.name,
    alias: draft.alias,
    subject: draft.subject,
    html: draft.html,
    text: draft.text || null,
    from: draft.from || null,
    reply_to: draft.reply_to || null,
    variables: variables.filter((v) => v.sample || v.fallback),
  });

  const save = useAction(() => (template ? patch<Template>(`/templates/${template.id}`, payload()) : post<Template>("/templates", payload())), {
    invalidate: [["templates"], ["template", template?.id ?? "new"]],
    success: "Szablon zapisany",
    onSuccess: (t) => {
      if (!template) navigate(`/templates/${t.id}`, true);
    },
  });
  const remove = useAction(() => del(`/templates/${template!.id}`), { invalidate: [["templates"]], success: "Szablon usunięty", onSuccess: () => navigate("/templates", true) });

  const setVar = (key: string, field: "sample" | "fallback", value: string) => {
    setDraft((d) => {
      const list = d.variables.filter((v) => v.key !== key);
      const current = d.variables.find((v) => v.key === key) ?? { key };
      return { ...d, variables: [...list, { ...current, [field]: value || undefined }] };
    });
  };

  const example = JSON.stringify(
    { from: draft.from || `kontakt@twojadomena.pl`, to: "jan@example.com", template: { id: draft.alias || "alias", variables: Object.fromEntries(variables.map((v) => [v.key, v.sample ?? "..."])) } },
    null,
    2,
  );

  return (
    <div className="page" style={{ maxWidth: 1320 }}>
      <PageHeader
        back={{ href: "/templates", label: "Szablony" }}
        title={template ? template.name : "Nowy szablon"}
        actions={
          <>
            {template && (
              <>
                <AlertDialog
                  title="Usunąć szablon?"
                  description="Wywołania API z tym aliasem zaczną zwracać błąd."
                  confirmLabel="Usuń"
                  variant="danger"
                  onConfirm={() => remove.mutateAsync(undefined)}
                  trigger={
                    <Button variant="ghost" startIcon={<Icon name="trash" />}>
                      Usuń
                    </Button>
                  }
                />
                <Button startIcon={<Icon name="send" />} onClick={() => setTestOpen(true)}>
                  Wyślij test
                </Button>
              </>
            )}
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)}>
              Zapisz
            </Button>
          </>
        }
      />
      <div className="editor">
        <div className="stack">
          <Card>
            <Card.Body>
              <div className="stack">
                <div className="grid-2">
                  <Field label="Nazwa">
                    <TextField
                      value={draft.name}
                      onValueChange={(v) => {
                        set("name", v);
                        if (!aliasTouched) set("alias", slugify(v));
                      }}
                      placeholder="Reset hasła"
                    />
                  </Field>
                  <Field label="Alias" description="Używany w API.">
                    <TextField
                      value={draft.alias}
                      onValueChange={(v) => {
                        setAliasTouched(true);
                        set("alias", v);
                      }}
                      className="mono"
                      placeholder="reset-password"
                    />
                  </Field>
                </div>
                <Field label="Temat">
                  <TextField value={draft.subject} onValueChange={(v) => set("subject", v)} placeholder="Zresetuj hasło, {{name}}" />
                </Field>
                <div className="grid-2">
                  <Field label="Domyślny nadawca" optional="opcjonalnie">
                    <TextField value={draft.from} onValueChange={(v) => set("from", v)} placeholder="Firma <kontakt@firma.pl>" />
                  </Field>
                  <Field label="Odpowiedź do" optional="opcjonalnie">
                    <TextField value={draft.reply_to} onValueChange={(v) => set("reply_to", v)} placeholder="pomoc@firma.pl" />
                  </Field>
                </div>
              </div>
            </Card.Body>
          </Card>
          <Card>
            <Card.Header>
              <Card.Title>Treść</Card.Title>
              <Card.Action>
                <Tabs.Root value={bodyTab} onValueChange={setBodyTab} variant="segmented">
                  <Tabs.List>
                    <Tabs.Trigger value="html">HTML</Tabs.Trigger>
                    <Tabs.Trigger value="text">Tekst</Tabs.Trigger>
                  </Tabs.List>
                </Tabs.Root>
              </Card.Action>
            </Card.Header>
            <Card.Body>
              {bodyTab === "html" ? (
                <Textarea aria-label="HTML" value={draft.html} onValueChange={(v) => set("html", v)} minRows={18} maxRows={40} autoResize spellCheck={false} />
              ) : (
                <Field description="Opcjonalna wersja tekstowa. Bez niej wygenerujemy ją z HTML.">
                  <Textarea aria-label="Tekst" value={draft.text} onValueChange={(v) => set("text", v)} minRows={12} autoResize />
                </Field>
              )}
              <p className="muted small" style={{ marginBottom: 0 }}>
                Składnia: <code>{"{{zmienna}}"}</code> (escapowana), <code>{"{{{html}}}"}</code> (bez escapowania), <code>{'{{name|"domyślna"}}'}</code>,{" "}
                <code>{"{{#lista}}...{{/lista}}"}</code>, <code>{"{{^pusta}}...{{/pusta}}"}</code>.
              </p>
            </Card.Body>
          </Card>
          <Card>
            <Card.Header>
              <Card.Title>Zmienne</Card.Title>
              <Card.Description>Wykryte w temacie i treści. Przykładowe wartości służą do podglądu i testów, domyślne są użyte, gdy API ich nie poda.</Card.Description>
            </Card.Header>
            <Card.Body>
              {variables.length ? (
                <div className="stack-sm">
                  {variables.map((v) => (
                    <div key={v.key} className="grid-2" style={{ gridTemplateColumns: "140px 1fr 1fr", alignItems: "center" }}>
                      <span className="mono">{v.key}</span>
                      <TextField aria-label={`Przykład ${v.key}`} placeholder="Przykład" value={v.sample ?? ""} onValueChange={(x) => setVar(v.key, "sample", x)} />
                      <TextField aria-label={`Domyślna ${v.key}`} placeholder="Domyślna" value={v.fallback ?? ""} onValueChange={(x) => setVar(v.key, "fallback", x)} />
                    </div>
                  ))}
                </div>
              ) : (
                <span className="muted">Brak zmiennych. Dodaj np. {"{{name}}"} w treści.</span>
              )}
            </Card.Body>
          </Card>
        </div>
        <div className="stack" style={{ position: "sticky", top: 16 }}>
          <Card>
            <Card.Header>
              <Card.Title className="trunc">{preview?.subject || "Podgląd"}</Card.Title>
              <Card.Action>
                <Tabs.Root value={previewTab} onValueChange={setPreviewTab} variant="segmented">
                  <Tabs.List>
                    <Tabs.Trigger value="preview">Podgląd</Tabs.Trigger>
                    <Tabs.Trigger value="text">Tekst</Tabs.Trigger>
                    <Tabs.Trigger value="api">API</Tabs.Trigger>
                  </Tabs.List>
                </Tabs.Root>
              </Card.Action>
            </Card.Header>
            <Card.Body>
              {preview?.error && (
                <div style={{ marginBottom: 12 }}>
                  <Callout tone="danger" icon="alert">
                    {preview.error}
                  </Callout>
                </div>
              )}
              {previewTab === "preview" ? (
                <iframe className="preview-frame" style={{ height: 560 }} title="Podgląd szablonu" sandbox="" srcDoc={preview?.html ?? ""} />
              ) : previewTab === "text" ? (
                <pre className="code" style={{ whiteSpace: "pre-wrap", maxHeight: 560 }}>
                  {preview?.text ?? "Wersja tekstowa zostanie wygenerowana z HTML przy wysyłce."}
                </pre>
              ) : (
                <div className="stack-sm">
                  <CodeBlock code={`POST ${me.server.apiBase}/emails\nAuthorization: Bearer ns_...\n\n${example}`} />
                </div>
              )}
            </Card.Body>
          </Card>
        </div>
      </div>
      {template && <TestModal open={testOpen} onOpenChange={setTestOpen} template={template} samples={samples} />}
    </div>
  );
}

function TestModal({ open, onOpenChange, template, samples }: { open: boolean; onOpenChange: (open: boolean) => void; template: Template; samples: Record<string, unknown> }) {
  const me = useMe();
  const [to, setTo] = useState(me.user.email);
  const [from, setFrom] = useState(template.from ?? "");
  const send = useAction(() => post<{ id: string }>(`/templates/${template.id}/test`, { to: splitAddresses(to)[0], from: from || undefined, variables: samples }), {
    invalidate: [["emails"]],
    success: "Test wysłany",
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Wyślij test"
      description="Wyślemy zapisaną wersję szablonu z przykładowymi wartościami zmiennych."
      footer={
        <>
          <Modal.Close asChild>
            <Button>Anuluj</Button>
          </Modal.Close>
          <Button variant="primary" loading={send.isPending} onClick={() => send.mutate(undefined)}>
            Wyślij
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Do">
          <TextField value={to} onValueChange={setTo} type="email" />
        </Field>
        <Field label="Od" description={template.from ? undefined : "Szablon nie ma domyślnego nadawcy, podaj adres na swojej domenie."}>
          <TextField value={from} onValueChange={setFrom} placeholder="kontakt@twojadomena.pl" />
        </Field>
      </div>
    </Modal>
  );
}
