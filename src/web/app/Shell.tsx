import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { Keyboard, LogOut, Menu as MenuIcon, Moon, Search, Sun } from "lucide-react";
import { useEffect } from "react";
import { PRODUCT_NAME } from "../../shared/config";
import type { Entity } from "../../shared/config";
import { Avatar } from "../components/Bits";
import { IconButton, Kbd } from "../components/Button";
import { Menu } from "../components/Overlay";
import { Toaster } from "../components/Toast";
import { cn } from "../lib/cn";
import { useHotkeys } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import { CommandPalette } from "./CommandPalette";
import { CreateDialogs } from "./CreateDialogs";
import { NAV } from "./nav";
import { useBoot } from "./session";
import { ShortcutHelp } from "./ShortcutHelp";
import { openCreate, openPalette, setHelp } from "./ui-store";

function isActive(pathname: string, to: string): boolean {
  return to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);
}

/** What `c` creates in each section. */
const CREATE_BY_SECTION: Record<string, Entity | "task"> = {
  people: "person",
  companies: "company",
  deals: "deal",
  tasks: "task",
};

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

export function Shell() {
  const boot = useBoot();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [theme, toggleTheme] = useTheme();
  const section = pathname.split("/")[1] ?? "";

  // The palette shortcut has a modifier key, so it works in a text field too.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openPalette();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useHotkeys([
    { keys: "/", run: () => openPalette() },
    { keys: "?", run: () => setHelp(true) },
    {
      keys: "c",
      run: () => {
        if (!boot.canWrite) return;
        const kind = CREATE_BY_SECTION[section];
        if (kind) openCreate(kind);
        else openPalette("New ");
      },
    },
    ...NAV.map((item) => ({ keys: `g ${item.key}`, run: () => void navigate({ to: item.to }) })),
  ]);

  // Move the focus to the page after a navigation, so a keyboard user starts at the new content.
  useEffect(() => {
    document.title = `${NAV.find((item) => isActive(pathname, item.to))?.label ?? "Page"} · ${PRODUCT_NAME}`;
  }, [pathname]);

  const more = NAV.filter((item) => !item.primary);
  const themeLabel = theme === "dark" ? "Use the light theme" : "Use the dark theme";
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  // Cloudflare Access ends the session at this address. Local development has no Access session.
  const signOut = boot.via === "access" ? () => window.location.assign("/cdn-cgi/access/logout") : null;

  return (
    <div className="flex h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:shadow-pop"
      >
        Skip to content
      </a>

      {/* Sidebar: tablet and desktop */}
      <nav
        aria-label="Main"
        className="hidden w-[216px] shrink-0 flex-col border-r border-line bg-bg md:flex"
      >
        <div className="flex h-12 items-center gap-2 px-4">
          <span className="flex size-5 items-center justify-center rounded-[5px] bg-accent text-2xs font-bold text-accent-fg">
            {PRODUCT_NAME.charAt(0).toUpperCase()}
          </span>
          <span className="truncate font-semibold tracking-tight">{boot.workspace.name || PRODUCT_NAME}</span>
          {boot.environment === "development" && (
            <span className="ml-auto rounded-sm bg-warning-soft px-1.5 text-2xs font-medium text-warning">
              dev
            </span>
          )}
        </div>
        <div className="px-2 pb-2">
          <button
            type="button"
            onClick={() => openPalette()}
            className="flex h-8 w-full items-center gap-2.5 rounded-md border border-line bg-surface px-2 text-sm text-subtle hover:border-line-strong hover:text-muted"
          >
            <Search aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
            <span className="flex-1 text-left">Search</span>
            <span aria-hidden className="flex gap-0.5">
              <Kbd>{isMac ? "⌘" : "Ctrl"}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
        </div>
        <ul className="flex-1 space-y-px overflow-y-auto px-2 py-1 scroll-thin">
          {NAV.map((item) => {
            const active = isActive(pathname, item.to);
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm font-medium transition-colors",
                    active ? "bg-fill-strong text-fg" : "text-muted hover:bg-fill hover:text-fg",
                  )}
                >
                  <item.icon aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2 border-t border-line py-2 pr-2 pl-3">
          <Avatar name={boot.user.name} size="md" className="bg-accent-soft text-accent-text" />
          <div className="min-w-0 flex-1 leading-4">
            <div className="truncate text-sm font-medium">{boot.user.name}</div>
            <div className="truncate text-xs text-subtle">
              {boot.user.role === "admin" ? "Admin" : "Member"}
              {!boot.canWrite && " · read only"}
            </div>
          </div>
          <IconButton label="Keyboard shortcuts" onClick={() => setHelp(true)}>
            <Keyboard className="size-4" />
          </IconButton>
          <IconButton label={themeLabel} onClick={toggleTheme}>
            <ThemeIcon className="size-4" />
          </IconButton>
          {signOut && (
            <IconButton label="Sign out" onClick={signOut}>
              <LogOut className="size-4" />
            </IconButton>
          )}
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <main
          id="main"
          tabIndex={-1}
          className="relative min-h-0 flex-1 overflow-y-auto outline-none scroll-thin"
        >
          <Outlet />
        </main>

        {/* Bottom bar: phone */}
        <nav
          aria-label="Main"
          className="flex shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          {NAV.filter((item) => item.primary).map((item) => {
            const active = isActive(pathname, item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-2xs font-medium",
                  active ? "text-accent-text" : "text-muted",
                )}
              >
                <item.icon aria-hidden className="size-5" strokeWidth={1.75} />
                {item.label}
              </Link>
            );
          })}
          <Menu
            trigger={
              <button
                type="button"
                className={cn(
                  "flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-2xs font-medium",
                  more.some((item) => isActive(pathname, item.to)) ? "text-accent-text" : "text-muted",
                )}
              >
                <MenuIcon aria-hidden className="size-5" strokeWidth={1.75} />
                More
              </button>
            }
            items={[
              { label: "Search", icon: <Search className="size-4" />, onSelect: () => openPalette() },
              "separator",
              ...more.map((item) => ({
                label: item.label,
                icon: <item.icon className="size-4" />,
                onSelect: () => void navigate({ to: item.to }),
              })),
              "separator",
              { label: themeLabel, icon: <ThemeIcon className="size-4" />, onSelect: toggleTheme },
              ...(signOut
                ? [{ label: "Sign out", icon: <LogOut className="size-4" />, onSelect: signOut }]
                : []),
            ]}
          />
        </nav>
      </div>

      <CommandPalette />
      <CreateDialogs />
      <ShortcutHelp />
      <Toaster />
    </div>
  );
}
