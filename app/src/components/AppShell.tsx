import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { digit, isEditing } from "../lib/keyboard";

export interface NavItem<T extends string = string> {
  id: T;
  label: string;
  compactLabel?: string;
  icon: ReactNode;
}

export interface AppShellProps<T extends string = string> {
  brandName: string;
  brandMark?: ReactNode;
  nav: NavItem<T>[];
  active: T;
  onNavigate: (id: T) => void;
  sidebarFooter?: ReactNode;
  topBar?: ReactNode;
  wide?: boolean;
  skipLabel?: string;
  navLabel?: string;
  children: ReactNode;
}

export function AppShell<T extends string = string>({
  brandName,
  brandMark,
  nav,
  active,
  onNavigate,
  sidebarFooter,
  topBar,
  wide = false,
  skipLabel = "Skip to main content",
  navLabel = "Main navigation",
  children,
}: AppShellProps<T>) {
  const mainRef = useRef<HTMLElement>(null);
  const navigated = useRef(false);

  const go = (id: T) => {
    navigated.current = true;
    onNavigate(id);
  };

  useLayoutEffect(() => {
    if (!navigated.current) return;
    navigated.current = false;
    const target =
      mainRef.current?.querySelector<HTMLElement>("[data-page-title]") ?? mainRef.current;
    target?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [active]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || isEditing(e.target)) return;
      const n = digit(e);
      if (e.altKey && n >= 1 && n <= nav.length) {
        e.preventDefault();
        navigated.current = true;
        onNavigate(nav[n - 1]!.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav, onNavigate]);

  return (
    <div className="app">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {skipLabel}
      </a>
      <aside className="sidebar">
        <button
          type="button"
          className="brand"
          aria-label={brandName}
          onClick={() => go(nav[0]!.id)}
        >
          {brandMark}
          <b>{brandName}</b>
        </button>
        <nav aria-label={navLabel}>
          {nav.map((item, i) => (
            <button
              key={item.id}
              type="button"
              className={active === item.id ? "active" : undefined}
              aria-label={item.label}
              aria-current={active === item.id ? "page" : undefined}
              aria-keyshortcuts={`Alt+${i + 1}`}
              onClick={() => go(item.id)}
            >
              {item.icon}
              <span className="nav-full">{item.label}</span>
              <span className="nav-compact">{item.compactLabel ?? item.label}</span>
            </button>
          ))}
        </nav>
        {sidebarFooter && <div className="sidebar-footer">{sidebarFooter}</div>}
      </aside>
      <main id="main-content" tabIndex={-1} ref={mainRef}>
        <div className={wide ? "workspace wide" : "workspace"}>
          {topBar && <div className="workspace-topbar">{topBar}</div>}
          {children}
        </div>
      </main>
    </div>
  );
}
