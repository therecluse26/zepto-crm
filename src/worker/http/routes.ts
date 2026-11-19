import * as boot from "../services/bootstrap";
import * as companies from "../services/companies";
import * as deals from "../services/deals";
import * as people from "../services/people";
import * as pipelines from "../services/pipelines";
import * as search from "../services/search";
import type { AnyService } from "../services/service";
import * as tasks from "../services/tasks";
import * as timeline from "../services/timeline";
import * as users from "../services/users";

export interface RouteDef {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Path below the API prefix, in Hono syntax, for example `/people/:id`. */
  path: string;
  /** The service holds the permission and the input schema. A route cannot exist without one. */
  service: AnyService;
  /** True if a POST creates a resource. The response status is then 201. */
  created?: boolean;
  /** The heading of the route in the API reference. */
  group: string;
}

/**
 * Every route of the REST API. The same table is mounted at `/api` for the browser UI and at
 * `/ext/api/v1` for API tokens. The API reference is generated from it.
 *
 * A path with a fixed word comes before a path with a parameter in the same place.
 */
export const apiRoutes: RouteDef[] = [
  { group: "Session", method: "GET", path: "/bootstrap", service: boot.bootstrap },
  { group: "Session", method: "GET", path: "/me", service: users.me },
  { group: "Users", method: "GET", path: "/users", service: users.listUsers },
  { group: "Users", method: "PATCH", path: "/users/:id", service: users.updateUser },

  { group: "People", method: "GET", path: "/people", service: people.listPeople },
  { group: "People", method: "POST", path: "/people", service: people.createPerson, created: true },
  { group: "People", method: "POST", path: "/people/delete", service: people.deletePeople },
  { group: "People", method: "GET", path: "/people/:id", service: people.getPerson },
  { group: "People", method: "PATCH", path: "/people/:id", service: people.updatePerson },
  { group: "People", method: "DELETE", path: "/people/:id", service: people.deletePerson },

  { group: "Companies", method: "GET", path: "/companies", service: companies.listCompanies },
  { group: "Companies", method: "POST", path: "/companies", service: companies.createCompany, created: true },
  { group: "Companies", method: "POST", path: "/companies/delete", service: companies.deleteCompanies },
  { group: "Companies", method: "GET", path: "/companies/:id", service: companies.getCompany },
  { group: "Companies", method: "PATCH", path: "/companies/:id", service: companies.updateCompany },
  { group: "Companies", method: "DELETE", path: "/companies/:id", service: companies.deleteCompany },

  { group: "Deals", method: "GET", path: "/deals", service: deals.listDeals },
  { group: "Deals", method: "POST", path: "/deals", service: deals.createDeal, created: true },
  { group: "Deals", method: "POST", path: "/deals/delete", service: deals.deleteDeals },
  { group: "Deals", method: "GET", path: "/deals/:id", service: deals.getDeal },
  { group: "Deals", method: "PATCH", path: "/deals/:id", service: deals.updateDeal },
  { group: "Deals", method: "DELETE", path: "/deals/:id", service: deals.deleteDeal },

  { group: "Pipelines", method: "GET", path: "/pipelines", service: pipelines.listPipelines },
  {
    group: "Pipelines",
    method: "POST",
    path: "/pipelines",
    service: pipelines.createPipeline,
    created: true,
  },
  { group: "Pipelines", method: "GET", path: "/pipelines/:id/board", service: deals.getBoard },
  { group: "Pipelines", method: "PATCH", path: "/pipelines/:id", service: pipelines.updatePipeline },
  { group: "Pipelines", method: "DELETE", path: "/pipelines/:id", service: pipelines.deletePipeline },

  { group: "Timeline", method: "GET", path: "/timeline/:entity/:id", service: timeline.listTimeline },
  { group: "Timeline", method: "GET", path: "/activity/recent", service: timeline.recentActivity },
  { group: "Timeline", method: "POST", path: "/activity", service: timeline.createActivity, created: true },
  { group: "Timeline", method: "GET", path: "/activity/:id", service: timeline.getActivity },
  { group: "Timeline", method: "PATCH", path: "/activity/:id", service: timeline.updateActivity },
  { group: "Timeline", method: "DELETE", path: "/activity/:id", service: timeline.deleteActivity },

  { group: "Tasks", method: "GET", path: "/tasks", service: tasks.listTasks },
  { group: "Tasks", method: "POST", path: "/tasks", service: tasks.createTask, created: true },
  { group: "Tasks", method: "PATCH", path: "/tasks/:id", service: tasks.updateTask },
  { group: "Tasks", method: "DELETE", path: "/tasks/:id", service: tasks.deleteTask },

  { group: "Search", method: "GET", path: "/search", service: search.search },
];
