import { X } from "lucide-react";
import { AlertDialog, Dialog as RadixDialog, DropdownMenu } from "radix-ui";
import { useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { Button, IconButton } from "./Button";

/**
 * Remembers which element had the focus when a dialog opened, and gives the focus back when it closes.
 * Radix does this only for a dialog that has its own trigger. Our dialogs open from state.
 */
function useFocusReturn(open: boolean): (event: Event) => void {
  const [opener, setOpener] = useState<Element | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpener(document.activeElement);
  }
  return (event) => {
    if (!(opener instanceof HTMLElement) || opener === document.body || !opener.isConnected) return;
    event.preventDefault();
    opener.focus();
  };
}

/** A modal dialog. At phone width it is a sheet at the bottom of the screen. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const giveFocusBack = useFocusReturn(open);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-overlay animate-fade" />
        <RadixDialog.Content
          aria-describedby={description ? undefined : undefined}
          onCloseAutoFocus={giveFocusBack}
          onOpenAutoFocus={(event) => {
            // The first control of the form gets the focus, not the close button.
            const body = (event.currentTarget as HTMLElement).querySelector("[data-dialog-body]");
            const first = body?.querySelector<HTMLElement>(
              "input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)",
            );
            if (!first) return;
            event.preventDefault();
            first.focus();
          }}
          className={cn(
            "fixed z-50 flex max-h-[90dvh] w-full flex-col border border-line bg-surface shadow-pop animate-pop outline-none",
            "inset-x-0 bottom-0 rounded-t-lg pb-[env(safe-area-inset-bottom)]",
            "md:inset-x-auto md:top-[12vh] md:bottom-auto md:left-1/2 md:-translate-x-1/2 md:rounded-lg md:pb-0",
            wide ? "md:max-w-2xl" : "md:max-w-md",
          )}
        >
          <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-1">
            <div className="min-w-0 flex-1">
              <RadixDialog.Title className="text-base font-semibold">{title}</RadixDialog.Title>
              {description ? (
                <RadixDialog.Description className="mt-0.5 text-sm text-muted">
                  {description}
                </RadixDialog.Description>
              ) : (
                <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close asChild>
              <IconButton label="Close" className="-mr-2">
                <X className="size-4" />
              </IconButton>
            </RadixDialog.Close>
          </div>
          <div data-dialog-body className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-5 scroll-thin">
            {children}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** The row of buttons at the end of a dialog form. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="mt-5 flex flex-row-reverse flex-wrap gap-2">{children}</div>;
}

/** Asks before an action that cannot be undone. */
export function Confirm({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  const giveFocusBack = useFocusReturn(open);
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-overlay animate-fade" />
        <AlertDialog.Content
          onCloseAutoFocus={giveFocusBack}
          className="fixed top-[20vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-lg border border-line bg-surface p-5 shadow-pop animate-pop outline-none"
        >
          <AlertDialog.Title className="text-base font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-muted">{children}</AlertDialog.Description>
          <div className="mt-5 flex flex-row-reverse gap-2">
            <AlertDialog.Action asChild>
              <Button variant="danger" onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
            <AlertDialog.Cancel asChild>
              <Button>Cancel</Button>
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** A menu of actions that opens from a button. */
export function Menu({
  trigger,
  items,
  align = "end",
}: {
  trigger: ReactNode;
  items: (MenuItem | "separator")[];
  align?: "start" | "end";
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={4}
          className="z-50 min-w-44 rounded-lg border border-line bg-surface p-1 shadow-pop animate-pop"
        >
          {items.map((item, index) =>
            item === "separator" ? (
              <DropdownMenu.Separator key={index} className="my-1 h-px bg-line" />
            ) : (
              <DropdownMenu.Item
                key={item.label}
                disabled={item.disabled}
                // An item can open a dialog. The menu closes first and gives the focus back to its
                // button. The dialog then takes the focus, and gives it back to that button when it closes.
                onSelect={() => window.setTimeout(item.onSelect, 20)}
                className={cn(
                  "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none select-none max-md:h-10",
                  "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-fill",
                  item.danger ? "text-danger" : "text-fg",
                )}
              >
                {item.icon && (
                  <span className="flex size-4 items-center justify-center text-muted">{item.icon}</span>
                )}
                {item.label}
              </DropdownMenu.Item>
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
