import { forbidden } from "../errors";
import type { Principal } from "./principal";

/**
 * Every permission in the product. A service names exactly one of them.
 * docs/decisions.md D-15 has the reasons for the member set.
 */
export const PERMISSIONS = [
  "me.read",
  "config.read",
  "records.read",
  "records.write",
  "records.delete",
  "records.merge",
  "records.import",
  "records.export",
  "tasks.read",
  "tasks.write",
  "views.read",
  "views.write",
  "search",
  "dashboard.read",
  "email.send",
  "tokens.self",
  "config.write",
  "users.manage",
  "integrations.manage",
  "audit.read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ADMIN_ONLY: ReadonlySet<Permission> = new Set([
  "config.write",
  "users.manage",
  "integrations.manage",
  "audit.read",
]);

/** The permissions that a read-only API token keeps. */
const READ_ONLY: ReadonlySet<Permission> = new Set([
  "me.read",
  "config.read",
  "records.read",
  "records.export",
  "tasks.read",
  "views.read",
  "search",
  "dashboard.read",
  "audit.read",
]);

export function can(principal: Principal, permission: Permission): boolean {
  if (principal.kind === "system") return true;
  if (principal.user.status !== "active") return false;
  if (principal.scope === "read" && !READ_ONLY.has(permission)) return false;
  // Email goes to people outside the team. Only a member in the browser sends it, never an API token.
  if (permission === "email.send" && principal.via === "token") return false;
  if (ADMIN_ONLY.has(permission)) return principal.user.role === "admin";
  return true;
}

export function assertCan(principal: Principal, permission: Permission): void {
  if (!can(principal, permission)) throw forbidden();
}

export function isAdmin(principal: Principal): boolean {
  return principal.kind === "system" || principal.user.role === "admin";
}
