import {
  Database,
  Gauge,
  History as HistoryIcon,
  KeyRound,
  Landmark,
  Rows3,
  Search,
  Users,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { AppShell, ErrorBanner, Select, type NavItem } from "./components";
import { networkName } from "./runtime.ts";
import { useSieve } from "./state.tsx";
import { Access } from "./views/Access.tsx";
import { Commitments } from "./views/Commitments.tsx";
import type { RouteId } from "./views/common.tsx";
import { Databases } from "./views/Databases.tsx";
import { History } from "./views/History.tsx";
import { Keys } from "./views/Keys.tsx";
import { Performance } from "./views/Performance.tsx";
import { Query } from "./views/Query.tsx";
import { Records } from "./views/Records.tsx";

type ThemeMode = "system" | "light" | "dark";

const views: {
  path: RouteId;
  title: string;
  link: string;
  description: string;
  icon: ReactNode;
}[] = [
  {
    path: "/",
    title: "Databases",
    link: "Databases",
    description: "Create databases and collections, and open one you are a member of.",
    icon: <Database size={18} aria-hidden="true" />,
  },
  {
    path: "/records",
    title: "Records",
    link: "Records",
    description: "Browse, add and edit records. Each change is encrypted here and signed.",
    icon: <Rows3 size={18} aria-hidden="true" />,
  },
  {
    path: "/query",
    title: "Query",
    link: "Query",
    description: "Search encrypted fields and check that the answer is complete.",
    icon: <Search size={18} aria-hidden="true" />,
  },
  {
    path: "/access",
    title: "Access",
    link: "Access",
    description: "Grant and revoke members, and rotate the database key.",
    icon: <Users size={18} aria-hidden="true" />,
  },
  {
    path: "/history",
    title: "Version history",
    link: "History",
    description: "Every signed version, linked by state root.",
    icon: <HistoryIcon size={18} aria-hidden="true" />,
  },
  {
    path: "/commitments",
    title: "Commitments and proofs",
    link: "Commitments",
    description: "Inspect the committed state and verify exported proofs.",
    icon: <Landmark size={18} aria-hidden="true" />,
  },
  {
    path: "/performance",
    title: "Performance",
    link: "Performance",
    description: "Storage size and the latency of operations in this browser.",
    icon: <Gauge size={18} aria-hidden="true" />,
  },
  {
    path: "/keys",
    title: "Keys",
    link: "Keys",
    description: "Your post-quantum identity and recipient card.",
    icon: <KeyRound size={18} aria-hidden="true" />,
  },
];

function BrandMark() {
  return (
    <svg viewBox="0 0 36 36" width="28" height="28" aria-hidden="true">
      <path
        d="M7 9h22l-8 10v8l-6 3V19z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M11 13h14" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function readTheme(): ThemeMode {
  const saved = localStorage.getItem("sieve-theme");
  return saved === "light" || saved === "dark" ? saved : "system";
}

const currentPath = (): RouteId => {
  const p = location.pathname.replace(/\/$/, "") || "/";
  return (views.find((v) => v.path === p)?.path ?? p) as RouteId;
};

export function App() {
  const { config, configError, databases, dbId, selectDatabase } = useSieve();
  const [path, setPath] = useState<RouteId>(currentPath);
  const [theme, setTheme] = useState<ThemeMode>(readTheme);

  useEffect(() => {
    const onPop = () => setPath(currentPath());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    localStorage.setItem("sieve-theme", theme);
  }, [theme]);

  const view = views.find((v) => v.path === path);
  useEffect(() => {
    document.title = view ? `${view.title} · Sieve` : "Page not found · Sieve";
  }, [view]);

  const navigate = (next: RouteId) => {
    if (next !== path) {
      history.pushState(null, "", next);
      setPath(next);
    }
  };

  const compact: Partial<Record<RouteId, string>> = {
    "/": "Data",
    "/commitments": "Commit",
    "/performance": "Perf",
  };
  const nav: NavItem<RouteId>[] = views.map((v) => ({
    id: v.path,
    label: v.link,
    compactLabel: compact[v.path],
    icon: v.icon,
  }));
  const content: Record<RouteId, ReactNode> = {
    "/": <Databases navigate={navigate} />,
    "/records": <Records navigate={navigate} />,
    "/query": <Query navigate={navigate} />,
    "/access": <Access navigate={navigate} />,
    "/history": <History />,
    "/commitments": <Commitments navigate={navigate} />,
    "/performance": <Performance navigate={navigate} />,
    "/keys": null,
  };

  return (
    <AppShell<RouteId>
      brandName="Sieve"
      brandMark={<BrandMark />}
      nav={nav}
      active={view?.path ?? "/"}
      onNavigate={navigate}
      wide={path !== "/keys"}
      topBar={
        <>
          <div className="topbar-meta">
            {config && (
              <span className="network-badge">
                <span className="network-dot" aria-hidden="true" />
                {networkName}
              </span>
            )}
          </div>
          <div className="topbar-controls">
            {databases && databases.length > 0 && (
              <Select
                label="Database"
                hideLabel
                appearance="pill"
                value={dbId ?? ""}
                options={[
                  ...(dbId ? [] : [{ value: "", label: "Choose a database" }]),
                  ...databases.map((d) => ({ value: d.dbId, label: d.dbId })),
                ]}
                onChange={(v) => selectDatabase(v || null)}
              />
            )}
            <Select
              label="Theme"
              hideLabel
              appearance="pill"
              value={theme}
              onChange={setTheme}
              options={[
                { value: "system", label: "System theme" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
          </div>
        </>
      }
    >
      <header className="page-head">
        <div className="page-head-copy">
          <h1 tabIndex={-1} data-page-title>
            {view?.title ?? "Page not found"}
          </h1>
          {view && <p>{view.description}</p>}
        </div>
      </header>
      <ErrorBanner
        errors={
          configError ? [{ message: `Could not load Diana publications: ${configError}` }] : []
        }
      />
      <div hidden={path !== "/keys"}>
        <Keys />
      </div>
      {view ? (
        content[view.path]
      ) : (
        <div className="surface-card card-pad">
          <a className="inline-link" href="/">
            Go to databases
          </a>
        </div>
      )}
    </AppShell>
  );
}
