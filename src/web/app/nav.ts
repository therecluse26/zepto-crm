import {
  BarChart3,
  Building2,
  CircleDollarSign,
  FileUp,
  Home,
  Inbox,
  ListTodo,
  MailQuestion,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** The second key of the "go to" shortcut: `g` then this key. */
  key: string;
  /** Shown in the bottom bar at phone width. Other items are in the "More" menu. */
  primary?: boolean;
}

/** The main sections of the app. The sidebar, the bottom bar and the command palette read this list. */
export const NAV: NavItem[] = [
  { to: "/", label: "Home", icon: Home, key: "h", primary: true },
  // Not "e": the list and record pages use "e" alone, and both would run.
  { to: "/inbox", label: "Inbox", icon: Inbox, key: "m" },
  { to: "/people", label: "People", icon: Users, key: "p", primary: true },
  { to: "/companies", label: "Companies", icon: Building2, key: "c" },
  { to: "/deals", label: "Deals", icon: CircleDollarSign, key: "d", primary: true },
  { to: "/tasks", label: "Tasks", icon: ListTodo, key: "t", primary: true },
  { to: "/dashboard", label: "Dashboard", icon: BarChart3, key: "b" },
  { to: "/emails/unmatched", label: "Unmatched email", icon: MailQuestion, key: "u" },
  { to: "/import", label: "Import", icon: FileUp, key: "i" },
  { to: "/settings", label: "Settings", icon: Settings, key: "s" },
];
