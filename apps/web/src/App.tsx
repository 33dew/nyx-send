import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Button, Card, Field, Menu, PasswordField, Sidebar, TextField, Topbar } from "@tesseraui/react";
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, get, post, type Me } from "./api.ts";
import { Icon, Logo, type IconName } from "./icons.tsx";
import { ApiKeysPage } from "./pages/ApiKeys.tsx";
import { DocsPage } from "./pages/Docs.tsx";
import { DomainPage, DomainsPage } from "./pages/Domains.tsx";
import { EmailPage, EmailsPage } from "./pages/Emails.tsx";
import { InboundPage } from "./pages/Inbound.tsx";
import { MailboxesPage } from "./pages/Mailboxes.tsx";
import { OverviewPage } from "./pages/Overview.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { TemplatePage, TemplatesPage } from "./pages/Templates.tsx";
import { UsersPage } from "./pages/Users.tsx";
import { WebhookPage, WebhooksPage } from "./pages/Webhooks.tsx";
import { linkProps, match, navigate, usePath } from "./router.ts";
import { ErrorState, Loading } from "./ui.tsx";

const SessionContext = createContext<Me | null>(null);

export function useMe(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error("useMe outside session");
  return me;
}

export function App() {
  const client = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me"), retry: false, staleTime: 60_000 });

  useEffect(() => {
    const onUnauthorized = () => client.setQueryData(["me"], null);
    window.addEventListener("nyx:unauthorized", onUnauthorized);
    return () => window.removeEventListener("nyx:unauthorized", onUnauthorized);
  }, [client]);

  if (me.isPending) return <Loading />;
  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) return <ErrorState error={me.error} retry={() => me.refetch()} />;
  if (!me.data) return <Login />;
  return (
    <SessionContext.Provider value={me.data}>
      <Shell />
    </SessionContext.Provider>
  );
}

function Login() {
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post("/auth/login", { email, password });
      const session = await get<Me>("/me");
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      client.setQueryData(["me"], session);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Nie udało się zalogować.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <Logo size={34} />
        <Card>
          <Card.Header>
            <Card.Title>Zaloguj się</Card.Title>
            <Card.Description>Domeny, wysyłka przez API i przekierowania poczty.</Card.Description>
          </Card.Header>
          <Card.Body>
            <form onSubmit={submit}>
              <Field label="E-mail">
                <TextField type="email" autoComplete="username" value={email} onValueChange={setEmail} required autoFocus />
              </Field>
              <Field label="Hasło" error={error ?? undefined}>
                <PasswordField autoComplete="current-password" value={password} onValueChange={setPassword} required />
              </Field>
              <Button type="submit" variant="primary" loading={busy} fullWidth>
                Zaloguj
              </Button>
            </form>
          </Card.Body>
        </Card>
      </div>
    </div>
  );
}

interface NavItem {
  path: string;
  label: string;
  icon: IconName;
  admin?: boolean;
}

const NAV: { label: string; items: NavItem[] }[] = [
  {
    label: "Wysyłka",
    items: [
      { path: "/", label: "Przegląd", icon: "activity" },
      { path: "/emails", label: "Wiadomości", icon: "send" },
      { path: "/templates", label: "Szablony", icon: "filetext" },
    ],
  },
  {
    label: "Poczta",
    items: [
      { path: "/domains", label: "Domeny", icon: "globe" },
      { path: "/inbound", label: "Odebrane", icon: "inbox" },
      { path: "/mailboxes", label: "Skrzynki", icon: "mail" },
    ],
  },
  {
    label: "Integracja",
    items: [
      { path: "/api-keys", label: "Klucze API", icon: "key" },
      { path: "/webhooks", label: "Webhooki", icon: "link" },
      { path: "/docs", label: "Dokumentacja", icon: "help" },
    ],
  },
  {
    label: "Administracja",
    items: [{ path: "/users", label: "Klienci", icon: "users", admin: true }],
  },
];

const ROUTES: { pattern: string; render: (p: Record<string, string>) => ReactNode; title: string }[] = [
  { pattern: "/", render: () => <OverviewPage />, title: "Przegląd" },
  { pattern: "/emails", render: () => <EmailsPage />, title: "Wiadomości" },
  { pattern: "/emails/:id", render: (p) => <EmailPage id={p.id!} />, title: "Wiadomość" },
  { pattern: "/templates", render: () => <TemplatesPage />, title: "Szablony" },
  { pattern: "/templates/:id", render: (p) => <TemplatePage id={p.id!} />, title: "Szablon" },
  { pattern: "/domains", render: () => <DomainsPage />, title: "Domeny" },
  { pattern: "/domains/:id", render: (p) => <DomainPage id={p.id!} />, title: "Domena" },
  { pattern: "/inbound", render: () => <InboundPage />, title: "Odebrane" },
  { pattern: "/mailboxes", render: () => <MailboxesPage />, title: "Skrzynki" },
  { pattern: "/api-keys", render: () => <ApiKeysPage />, title: "Klucze API" },
  { pattern: "/webhooks", render: () => <WebhooksPage />, title: "Webhooki" },
  { pattern: "/webhooks/:id", render: (p) => <WebhookPage id={p.id!} />, title: "Webhook" },
  { pattern: "/docs", render: () => <DocsPage />, title: "Dokumentacja" },
  { pattern: "/users", render: () => <UsersPage />, title: "Klienci" },
  { pattern: "/settings", render: () => <SettingsPage />, title: "Ustawienia" },
];

function isActive(itemPath: string, path: string): boolean {
  return itemPath === "/" ? path === "/" : path === itemPath || path.startsWith(`${itemPath}/`);
}

function Shell() {
  const me = useMe();
  const client = useQueryClient();
  const path = usePath();
  const route = ROUTES.map((r) => ({ r, params: match(r.pattern, path) })).find((x) => x.params);

  useEffect(() => {
    document.title = route ? `${route.r.title} · Nyx Send` : "Nyx Send";
  }, [route]);

  async function logout() {
    await post("/auth/logout").catch(() => undefined);
    client.setQueryData(["me"], null);
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
    navigate("/", true);
  }

  return (
    <Sidebar.Provider>
      <Sidebar.Root drawerTitle="Nawigacja">
        <Sidebar.Header>
          <a {...linkProps("/")} style={{ textDecoration: "none", color: "inherit" }}>
            <Logo />
          </a>
        </Sidebar.Header>
        <Sidebar.Content>
          {NAV.map((section) => {
            const items = section.items.filter((i) => !i.admin || me.user.role === "admin");
            if (!items.length) return null;
            return (
              <Sidebar.Section key={section.label} label={section.label}>
                {items.map((item) => (
                  <Sidebar.Item key={item.path} {...linkProps(item.path)} icon={<Icon name={item.icon} />} active={isActive(item.path, path)}>
                    {item.label}
                  </Sidebar.Item>
                ))}
              </Sidebar.Section>
            );
          })}
        </Sidebar.Content>
        <Sidebar.Footer>
          <Menu.Root>
            <Menu.Trigger asChild>
              <button type="button" className="user-box" style={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, minWidth: 0, width: "100%" }}>
                <Avatar name={me.user.name} size="sm" />
                <span className="meta">
                  <span className="trunc" style={{ fontWeight: 500 }}>
                    {me.user.name}
                  </span>
                  <span className="trunc muted small">{me.user.role === "admin" ? "Administrator" : me.user.email}</span>
                </span>
              </button>
            </Menu.Trigger>
            <Menu.Content side="top" align="start">
              <Menu.Item icon={<Icon name="settings" />} onSelect={() => navigate("/settings")}>
                Ustawienia
              </Menu.Item>
              {me.server.nyxMailUrl && (
                <Menu.Item icon={<Icon name="ext" />} onSelect={() => window.open(me.server.nyxMailUrl!, "_blank", "noopener")}>
                  Otwórz Nyx Mail
                </Menu.Item>
              )}
              <Menu.Separator />
              <Menu.Item icon={<Icon name="logout" />} onSelect={logout}>
                Wyloguj
              </Menu.Item>
            </Menu.Content>
          </Menu.Root>
        </Sidebar.Footer>
      </Sidebar.Root>
      <Sidebar.Inset>
        <Topbar>
          <Sidebar.Trigger />
          <span className="topbar-title">{route?.r.title ?? "Nie znaleziono"}</span>
          <Topbar.Spacer />
          <Button size="sm" variant="ghost" startIcon={<Icon name="help" />} onClick={() => navigate("/docs")}>
            Dokumentacja
          </Button>
        </Topbar>
        <main>{route ? route.r.render(route.params!) : <NotFound />}</main>
      </Sidebar.Inset>
    </Sidebar.Provider>
  );
}

function NotFound() {
  return (
    <div className="page">
      <ErrorState error={new Error("Ta strona nie istnieje.")} retry={() => navigate("/")} />
    </div>
  );
}
