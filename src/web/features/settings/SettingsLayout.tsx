import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useBoot } from "../../app/session";
import { PageHeader } from "../../components/Bits";
import { cn } from "../../lib/cn";

/** The pages of the settings section. Later milestones add pages to this list. */
export const SETTINGS_PAGES: { to: string; label: string; admin?: boolean }[] = [
  { to: "/settings/pipelines", label: "Pipelines" },
  { to: "/settings/fields", label: "Custom fields" },
  { to: "/settings/tags", label: "Tags" },
  { to: "/settings/members", label: "Members" },
  { to: "/settings/email", label: "Email" },
  { to: "/settings/lead-forms", label: "Lead forms", admin: true },
  { to: "/settings/webhooks", label: "Webhooks", admin: true },
  { to: "/settings/tokens", label: "API tokens" },
  { to: "/settings/audit", label: "Audit log", admin: true },
];

export function SettingsLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const boot = useBoot();
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Settings"
        below={
          <nav aria-label="Settings" className="flex gap-1 overflow-x-auto px-2 md:px-3">
            {SETTINGS_PAGES.filter((page) => boot.isAdmin || !page.admin).map((page) => {
              const active = pathname.startsWith(page.to);
              return (
                <Link
                  key={page.to}
                  to={page.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px flex h-9 shrink-0 items-center border-b-2 px-2 text-sm font-medium max-md:h-11",
                    active ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
                  )}
                >
                  {page.label}
                </Link>
              );
            })}
          </nav>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-4 py-6 md:px-6">
          <Outlet />
        </div>
      </div>
    </div>
  );
}

/** The title, the explanation and the main action of one settings page. */
export function SettingsIntro({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start gap-3">
      <div className="min-w-0 flex-1 basis-64 max-md:basis-full">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="mt-0.5 text-sm text-muted">{children}</p>
      </div>
      {action}
    </div>
  );
}
