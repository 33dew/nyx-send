import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { Badge, Button, EmptyState, IconButton, Spinner, toast, type StatusTone } from "@tesseraui/react";
import { useState, type ReactNode } from "react";
import { ApiError, type EmailStatus } from "./api.ts";
import { Icon, type IconName } from "./icons.tsx";
import { linkProps } from "./router.ts";

export function PageHeader({ title, description, actions, back }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <div className="page-head">
      <div style={{ minWidth: 0 }}>
        {back && (
          <a className="back" {...linkProps(back.href)}>
            <Icon name="arrowleft" size={14} />
            {back.label}
          </a>
        )}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

const EMAIL_STATUS: Record<EmailStatus, { label: string; tone: StatusTone }> = {
  queued: { label: "W kolejce", tone: "neutral" },
  scheduled: { label: "Zaplanowany", tone: "info" },
  sent: { label: "Wysłany", tone: "accent" },
  delivered: { label: "Dostarczony", tone: "success" },
  delivery_delayed: { label: "Opóźniony", tone: "warning" },
  bounced: { label: "Odbity", tone: "danger" },
  failed: { label: "Błąd", tone: "danger" },
  canceled: { label: "Anulowany", tone: "neutral" },
};

export const EMAIL_STATUSES = Object.entries(EMAIL_STATUS).map(([value, s]) => ({ value, label: s.label }));

export function EmailStatusBadge({ status }: { status: EmailStatus }) {
  const s = EMAIL_STATUS[status] ?? { label: status, tone: "neutral" as const };
  return (
    <Badge tone={s.tone} variant="dot">
      {s.label}
    </Badge>
  );
}

const INBOUND_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  forwarded: { label: "Przekazany", tone: "success" },
  held: { label: "Wstrzymany (spam)", tone: "warning" },
  dropped: { label: "Odrzucony", tone: "neutral" },
  failed: { label: "Błąd", tone: "danger" },
  bounce: { label: "Zwrotka", tone: "neutral" },
  pending: { label: "Przetwarzanie", tone: "info" },
};

export function InboundStatusBadge({ status }: { status: string }) {
  const s = INBOUND_STATUS[status] ?? { label: status, tone: "neutral" as const };
  return (
    <Badge tone={s.tone} variant="dot">
      {s.label}
    </Badge>
  );
}

export function DomainStatusBadge({ status }: { status: string }) {
  if (status === "verified")
    return (
      <Badge tone="success" variant="soft">
        Zweryfikowana
      </Badge>
    );
  if (status === "pending")
    return (
      <Badge tone="warning" variant="soft">
        Oczekuje na DNS
      </Badge>
    );
  return (
    <Badge tone="neutral" variant="soft">
      Nie sprawdzono
    </Badge>
  );
}

export function Loading() {
  return (
    <div className="center">
      <Spinner label="Ładowanie" />
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <EmptyState
      icon={<Icon name="alert" size={22} />}
      title="Nie udało się wczytać danych"
      description={error instanceof Error ? error.message : "Spróbuj ponownie za chwilę."}
      actions={retry ? <Button onClick={retry}>Spróbuj ponownie</Button> : undefined}
    />
  );
}

export function Empty({ icon, title, description, actions }: { icon: IconName; title: string; description?: ReactNode; actions?: ReactNode }) {
  return <EmptyState icon={<Icon name={icon} size={22} />} title={title} description={description} actions={actions} />;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Coś poszło nie tak.";
}

export function useAction<TInput, TResult>(
  fn: (input: TInput) => Promise<TResult>,
  options: { invalidate?: QueryKey[]; success?: string | ((result: TResult) => string | null); onSuccess?: (result: TResult, input: TInput) => void } = {},
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (result, input) => {
      for (const key of options.invalidate ?? []) await client.invalidateQueries({ queryKey: key });
      const message = typeof options.success === "function" ? options.success(result) : options.success;
      if (message) toast.success(message);
      options.onSuccess?.(result, input);
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });
}

export function CopyButton({ value, label = "Kopiuj" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      className="copy"
      size="sm"
      variant="ghost"
      aria-label={copied ? "Skopiowano" : label}
      tooltip
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </IconButton>
  );
}

export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="code-wrap">
      <pre className="code">{code}</pre>
      <CopyButton value={code} />
    </div>
  );
}

export function Secret({ value }: { value: string }) {
  return (
    <div className="secret">
      <span>{value}</span>
      <CopyButton value={value} />
    </div>
  );
}

export function Callout({ tone = "info", icon = "info", children }: { tone?: "info" | "warning" | "danger" | "success"; icon?: IconName; children: ReactNode }) {
  return (
    <div className={`callout ${tone === "info" ? "" : tone}`}>
      <Icon name={icon} size={16} style={{ marginTop: 1 }} />
      <div>{children}</div>
    </div>
  );
}

export function splitAddresses(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}
