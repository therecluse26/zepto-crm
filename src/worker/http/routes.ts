import type { AnyService } from "../services/service";
import * as users from "../services/users";

export interface RouteDef {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Path below the API prefix, in Hono syntax, for example `/people/:id`. */
  path: string;
  /** The service holds the permission and the input schema. A route cannot exist without one. */
  service: AnyService;
  /** True if a POST creates a resource. The response status is then 201. */
  created?: boolean;
}

/**
 * Every route of the REST API. The same table is mounted at `/api` for the browser UI and at
 * `/ext/api/v1` for API tokens. The API reference is generated from it.
 */
export const apiRoutes: RouteDef[] = [
  { method: "GET", path: "/me", service: users.me },
  { method: "GET", path: "/users", service: users.listUsers },
  { method: "PATCH", path: "/users/:id", service: users.updateUser },
];
