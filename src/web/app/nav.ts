import { Home, type LucideIcon } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** The second key of the "go to" shortcut: `g` then this key. */
  key: string;
  /** Shown in the bottom bar at phone width. Other items are in the "More" sheet. */
  primary?: boolean;
}

/** The main sections of the app. The sidebar, the bottom bar and the command palette read this list. */
export const NAV: NavItem[] = [{ to: "/", label: "Home", icon: Home, key: "h", primary: true }];
