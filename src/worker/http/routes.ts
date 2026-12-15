import * as boot from "../services/bootstrap";
import * as companies from "../services/companies";
import * as conversations from "../services/conversations";
import * as deals from "../services/deals";
import * as exports from "../services/export";
import * as fields from "../services/fields";
import * as hooks from "../services/hooks";
import * as imports from "../services/imports";
import * as inboxAddresses from "../services/inbox-addresses";
import * as leads from "../services/leads";
import * as merge from "../services/merge";
import * as people from "../services/people";
import * as pipelines from "../services/pipelines";
import * as search from "../services/search";
import * as stats from "../services/stats";
import type { AnyService } from "../services/service";
import * as tags from "../services/tags";
import * as tasks from "../services/tasks";
import * as audit from "../services/audit";
import * as timeline from "../services/timeline";
import * as tokens from "../services/tokens";
import * as users from "../services/users";
import * as views from "../services/views";
import * as webhooks from "../services/webhooks";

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
  { group: "People", method: "GET", path: "/people/export", service: exports.exportPeople },
  { group: "People", method: "GET", path: "/people/:id", service: people.getPerson },
  { group: "People", method: "PATCH", path: "/people/:id", service: people.updatePerson },
  { group: "People", method: "DELETE", path: "/people/:id", service: people.deletePerson },

  { group: "Companies", method: "GET", path: "/companies", service: companies.listCompanies },
  { group: "Companies", method: "POST", path: "/companies", service: companies.createCompany, created: true },
  { group: "Companies", method: "POST", path: "/companies/delete", service: companies.deleteCompanies },
  { group: "Companies", method: "GET", path: "/companies/export", service: exports.exportCompanies },
  { group: "Companies", method: "GET", path: "/companies/:id", service: companies.getCompany },
  { group: "Companies", method: "PATCH", path: "/companies/:id", service: companies.updateCompany },
  { group: "Companies", method: "DELETE", path: "/companies/:id", service: companies.deleteCompany },

  { group: "Deals", method: "GET", path: "/deals", service: deals.listDeals },
  { group: "Deals", method: "POST", path: "/deals", service: deals.createDeal, created: true },
  { group: "Deals", method: "POST", path: "/deals/delete", service: deals.deleteDeals },
  { group: "Deals", method: "GET", path: "/deals/export", service: exports.exportDeals },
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

  { group: "Custom fields", method: "GET", path: "/fields", service: fields.listFields },
  { group: "Custom fields", method: "POST", path: "/fields", service: fields.createField, created: true },
  { group: "Custom fields", method: "PATCH", path: "/fields/:id", service: fields.updateField },
  { group: "Custom fields", method: "DELETE", path: "/fields/:id", service: fields.deleteField },

  { group: "Tags", method: "GET", path: "/tags", service: tags.listTags },
  { group: "Tags", method: "POST", path: "/tags", service: tags.createTag, created: true },
  { group: "Tags", method: "PATCH", path: "/tags/:id", service: tags.updateTag },
  { group: "Tags", method: "DELETE", path: "/tags/:id", service: tags.deleteTag },

  { group: "Saved views", method: "GET", path: "/views", service: views.listViews },
  { group: "Saved views", method: "POST", path: "/views", service: views.createView, created: true },
  { group: "Saved views", method: "PATCH", path: "/views/:id", service: views.updateView },
  { group: "Saved views", method: "DELETE", path: "/views/:id", service: views.deleteView },

  { group: "Import", method: "GET", path: "/imports", service: imports.listImports },
  { group: "Import", method: "POST", path: "/imports", service: imports.startImport, created: true },
  { group: "Import", method: "POST", path: "/imports/preview", service: imports.previewImport },
  { group: "Import", method: "GET", path: "/imports/:id", service: imports.getImport },
  { group: "Import", method: "POST", path: "/imports/:id/batch", service: imports.importBatch },
  { group: "Import", method: "POST", path: "/imports/:id/cancel", service: imports.cancelImport },

  { group: "Merge", method: "POST", path: "/merge", service: merge.mergeRecords },

  { group: "Audit log", method: "GET", path: "/audit", service: audit.listAudit },

  { group: "API tokens", method: "GET", path: "/tokens", service: tokens.listTokens },
  { group: "API tokens", method: "POST", path: "/tokens", service: tokens.createToken, created: true },
  { group: "API tokens", method: "DELETE", path: "/tokens/:id", service: tokens.revokeToken },

  { group: "Dashboard", method: "GET", path: "/dashboard", service: stats.getDashboard },

  { group: "Email", method: "GET", path: "/emails/unmatched", service: timeline.listUnmatchedEmails },
  { group: "Email", method: "POST", path: "/emails/:id/link", service: timeline.linkEmail },

  { group: "Inbox", method: "PATCH", path: "/inbox/addresses", service: inboxAddresses.updateInboxAddresses },
  { group: "Inbox", method: "GET", path: "/conversations", service: conversations.listConversations },
  { group: "Inbox", method: "GET", path: "/conversations/:id", service: conversations.getConversation },
  { group: "Inbox", method: "PATCH", path: "/conversations/:id", service: conversations.updateConversation },
  {
    group: "Inbox",
    method: "POST",
    path: "/conversations/:id/replies",
    service: conversations.replyToConversation,
    created: true,
  },

  { group: "Webhooks", method: "GET", path: "/webhooks", service: webhooks.listWebhooks },
  { group: "Webhooks", method: "POST", path: "/webhooks", service: webhooks.createWebhook, created: true },
  { group: "Webhooks", method: "POST", path: "/webhooks/:id/test", service: webhooks.testWebhook },
  { group: "Webhooks", method: "PATCH", path: "/webhooks/:id", service: webhooks.updateWebhook },
  { group: "Webhooks", method: "DELETE", path: "/webhooks/:id", service: webhooks.deleteWebhook },

  { group: "Inbound webhooks", method: "GET", path: "/inbound-hooks", service: hooks.listHooks },
  {
    group: "Inbound webhooks",
    method: "POST",
    path: "/inbound-hooks",
    service: hooks.createHook,
    created: true,
  },
  { group: "Inbound webhooks", method: "PATCH", path: "/inbound-hooks/:id", service: hooks.updateHook },
  { group: "Inbound webhooks", method: "DELETE", path: "/inbound-hooks/:id", service: hooks.deleteHook },

  { group: "Lead forms", method: "GET", path: "/lead-forms", service: leads.listLeadForms },
  { group: "Lead forms", method: "POST", path: "/lead-forms", service: leads.createLeadForm, created: true },
  { group: "Lead forms", method: "PATCH", path: "/lead-forms/:id", service: leads.updateLeadForm },
  { group: "Lead forms", method: "DELETE", path: "/lead-forms/:id", service: leads.deleteLeadForm },
];
