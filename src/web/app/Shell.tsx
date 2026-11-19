import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Moon, Sun } from "lucide-react";
import { PRODUCT_NAME } from "../../shared/config";
import { IconButton } from "../components/Button";
import { cn } from "../lib/cn";
import { useTheme } from "../lib/theme";
import { NAV } from "./nav";
import { useMe } from "./session";

function isActive(pathname: string, to: string): boolean {
  return to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);
}

export function Shell() {
  const me = useMe();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [theme, toggleTheme] = useTheme();
  const initials = me.user.name
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .slice(0, 2)
    .join("")
    .toUpperCase();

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
          <span className="truncate font-semibold tracking-tight">{PRODUCT_NAME}</span>
          {me.environment === "development" && (
            <span className="ml-auto rounded-sm bg-warning-soft px-1.5 text-2xs font-medium text-warning">
              dev
            </span>
          )}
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
        <div className="flex items-center gap-2 border-t border-line px-3 py-2">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-2xs font-semibold text-accent-text"
          >
            {initials}
          </span>
          <div className="min-w-0 flex-1 leading-4">
            <div className="truncate text-sm font-medium">{me.user.name}</div>
            <div className="truncate text-xs text-subtle">
              {me.user.role === "admin" ? "Admin" : "Member"}
            </div>
          </div>
          <IconButton
            label={theme === "dark" ? "Use the light theme" : "Use the dark theme"}
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </IconButton>
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto outline-none scroll-thin">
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
          <button
            type="button"
            onClick={toggleTheme}
            className="flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-2xs font-medium text-muted"
          >
            {theme === "dark" ? (
              <Sun aria-hidden className="size-5" strokeWidth={1.75} />
            ) : (
              <Moon aria-hidden className="size-5" strokeWidth={1.75} />
            )}
            Theme
          </button>
        </nav>
      </div>
    </div>
  );
}
