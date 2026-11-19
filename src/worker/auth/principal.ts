export type Role = "admin" | "member";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  createdAt: number;
  lastSeenDay: string | null;
}

/** Who makes the call. Every service function gets one. */
export type Principal =
  | {
      kind: "user";
      user: User;
      /** How the user proved who they are. */
      via: "access" | "dev" | "token";
      /** A `read` API token can call only read permissions. */
      scope: "full" | "read";
    }
  /** The email handler, the cron job and the webhook receivers. */
  | { kind: "system"; name: string };

export const systemPrincipal = (name: string): Principal => ({ kind: "system", name });

export function actorId(p: Principal): string | null {
  return p.kind === "user" ? p.user.id : null;
}
