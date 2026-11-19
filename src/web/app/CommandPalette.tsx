import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import {
  Building2,
  CircleDollarSign,
  Keyboard,
  type LucideIcon,
  Moon,
  Plus,
  Search,
  StickyNote,
  Sun,
  User,
} from "lucide-react";
import type { SearchHit } from "../../shared/types";
import { Kbd } from "../components/Button";
import { apiGet } from "../lib/api";
import { useDebounced } from "../lib/hooks";
import { recordPath } from "../lib/records";
import { useTheme } from "../lib/theme";
import { NAV } from "./nav";
import { useBoot } from "./session";
import { closePalette, openCreate, setHelp, setPaletteQuery, useUi } from "./ui-store";

const HIT_ICON: Record<SearchHit["type"], LucideIcon> = {
  person: User,
  company: Building2,
  deal: CircleDollarSign,
  note: StickyNote,
};
const HIT_LABEL: Record<SearchHit["type"], string> = {
  person: "Person",
  company: "Company",
  deal: "Deal",
  note: "Note",
};

const item =
  "flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm outline-none select-none data-[selected=true]:bg-fill max-md:min-h-11";
const heading =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle";

interface Action {
  label: string;
  icon: LucideIcon;
  hint?: string;
  run: () => void;
}

/**
 * The command palette: search of all records, navigation and commands in one place.
 * `Ctrl+K` or `Cmd+K` opens it from any screen. `/` opens it too.
 */
export function CommandPalette() {
  const boot = useBoot();
  const navigate = useNavigate();
  const open = useUi((state) => state.palette);
  const text = useUi((state) => state.paletteQuery);
  const [theme, toggleTheme] = useTheme();
  const q = useDebounced(text.trim(), 120);
  const results = useQuery({
    queryKey: ["search", q],
    queryFn: ({ signal }) => apiGet<{ hits: SearchHit[] }>("/search", { q, limit: 5 }, signal),
    enabled: open && q.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  const hits = q.length >= 2 ? (results.data?.hits ?? []) : [];
  const go = (to: string) => {
    closePalette();
    void navigate({ to });
  };

  const create: Action[] = boot.canWrite
    ? [
        { label: "New person", icon: Plus, run: () => openCreate("person") },
        { label: "New company", icon: Plus, run: () => openCreate("company") },
        { label: "New deal", icon: Plus, run: () => openCreate("deal") },
        { label: "New task", icon: Plus, run: () => openCreate("task") },
      ]
    : [];
  const goTo: Action[] = NAV.map((entry) => ({
    label: `Go to ${entry.label}`,
    icon: entry.icon,
    hint: `G ${entry.key.toUpperCase()}`,
    run: () => go(entry.to),
  }));
  const other: Action[] = [
    {
      label: theme === "dark" ? "Use the light theme" : "Use the dark theme",
      icon: theme === "dark" ? Sun : Moon,
      run: () => {
        toggleTheme();
        closePalette();
      },
    },
    { label: "Show keyboard shortcuts", icon: Keyboard, hint: "?", run: () => setHelp(true) },
  ];
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const match = (actions: Action[]) =>
    actions.filter((action) => words.every((word) => action.label.toLowerCase().includes(word)));
  const groups = [
    { title: "Create", actions: match(create) },
    { title: "Go to", actions: match(goTo) },
    { title: "Other", actions: match(other) },
  ].filter((group) => group.actions.length > 0);
  const searching = q.length >= 2 && results.isFetching && hits.length === 0;
  const nothing = hits.length === 0 && groups.length === 0 && !searching;

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(next) => !next && closePalette()}
      shouldFilter={false}
      label="Command palette"
      overlayClassName="fixed inset-0 z-40 bg-overlay animate-fade"
      contentClassName="fixed top-[12vh] left-1/2 z-50 w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-surface shadow-pop animate-pop outline-none max-md:top-3"
    >
      <div className="flex items-center gap-2.5 border-b border-line px-3.5">
        <Search aria-hidden className="size-4 shrink-0 text-subtle" />
        <Command.Input
          value={text}
          onValueChange={setPaletteQuery}
          placeholder="Search people, companies, deals and notes, or type a command…"
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-subtle focus-visible:outline-none"
        />
        <span className="max-md:hidden">
          <Kbd>Esc</Kbd>
        </span>
      </div>
      <Command.List className="max-h-[min(60vh,420px)] overflow-y-auto p-1.5 scroll-thin">
        {searching && (
          <Command.Loading>
            <div className="px-2.5 py-2 text-sm text-subtle">Searching…</div>
          </Command.Loading>
        )}
        {nothing && (
          <div className="px-2.5 py-6 text-center text-sm text-muted">Nothing matches “{text.trim()}”.</div>
        )}
        {hits.length > 0 && (
          <Command.Group heading="Records" className={heading}>
            {hits.map((hit, index) => {
              const Icon = HIT_ICON[hit.type];
              return (
                <Command.Item
                  key={`${hit.type}:${hit.id}:${index}`}
                  value={`hit:${hit.type}:${hit.id}:${index}`}
                  onSelect={() => go(recordPath(hit.entity, hit.id))}
                  className={item}
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                  <span className="min-w-0 truncate">{hit.title}</span>
                  {hit.subtitle && (
                    <span className="min-w-0 flex-1 truncate text-subtle">{hit.subtitle}</span>
                  )}
                  <span className="ml-auto shrink-0 text-xs text-subtle">{HIT_LABEL[hit.type]}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
        {groups.map((group) => (
          <Command.Group key={group.title} heading={group.title} className={heading}>
            {group.actions.map((action) => (
              <Command.Item key={action.label} value={action.label} onSelect={action.run} className={item}>
                <action.icon aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate">{action.label}</span>
                {action.hint && (
                  <span className="flex shrink-0 gap-1 max-md:hidden">
                    {action.hint.split(" ").map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </span>
                )}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
      </Command.List>
    </Command.Dialog>
  );
}
