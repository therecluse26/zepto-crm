import { Fragment } from "react";
import { Kbd } from "../components/Button";
import { Dialog } from "../components/Overlay";
import { NAV } from "./nav";
import { setHelp, useUi } from "./ui-store";

const GROUPS: { title: string; rows: [string[], string][] }[] = [
  {
    title: "Everywhere",
    rows: [
      [["Ctrl", "K"], "Open the command palette (⌘K on a Mac)"],
      [["/"], "Search"],
      [["C"], "Create a record of the open section"],
      [["?"], "Show this list"],
      [["Esc"], "Close a dialog or cancel an edit"],
    ],
  },
  {
    title: "Go to",
    rows: NAV.map((item) => [["G", item.key.toUpperCase()], item.label] as [string[], string]),
  },
  {
    title: "Tables",
    rows: [
      [["J"], "Next row (also ↓)"],
      [["K"], "Previous row (also ↑)"],
      [["Enter"], "Open the row"],
      [["E"], "Edit the first field of the row"],
      [["Tab"], "Save and edit the next field"],
      [["X"], "Select the row"],
    ],
  },
  {
    title: "Records and boards",
    rows: [
      [["E"], "Edit the first field of the record"],
      [["Ctrl", "Enter"], "Save a note"],
      [["Space"], "Pick up or drop the focused deal on a board"],
      [["←", "→"], "Move the deal to another stage"],
    ],
  },
];

export function ShortcutHelp() {
  const open = useUi((state) => state.help);
  return (
    <Dialog open={open} onOpenChange={setHelp} title="Keyboard shortcuts" wide>
      <div className="grid gap-x-10 gap-y-5 md:grid-cols-2">
        {GROUPS.map((group) => (
          <section key={group.title}>
            <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{group.title}</h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 text-sm">
              {group.rows.map(([keys, label]) => (
                <Fragment key={label}>
                  <dt className="flex gap-1">
                    {keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dt>
                  <dd className="text-muted">{label}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
