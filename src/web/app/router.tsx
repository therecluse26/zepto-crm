import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { EmptyState } from "../components/States";
import { CompaniesPage, CompanyPage } from "../features/companies/pages";
import { DealPage, DealsPage } from "../features/deals/pages";
import { DashboardPage } from "../features/dashboard/DashboardPage";
import { HomePage } from "../features/home/HomePage";
import { ImportPage, parseImportSearch, type ImportSearch } from "../features/import/ImportPage";
import { PeoplePage, PersonPage } from "../features/people/pages";
import { parseListSearch, type ListSearch } from "../features/records/RecordListPage";
import { FieldsSettings } from "../features/settings/FieldsSettings";
import { MembersSettings } from "../features/settings/MembersSettings";
import { PipelinesSettings } from "../features/settings/PipelinesSettings";
import { SettingsLayout } from "../features/settings/SettingsLayout";
import { TagsSettings } from "../features/settings/TagsSettings";
import { TasksPage } from "../features/tasks/TasksPage";
import { Shell } from "./Shell";

const rootRoute = createRootRoute({
  component: Shell,
  notFoundComponent: () => (
    <EmptyState title="This page does not exist">Use the navigation to go on.</EmptyState>
  ),
});

const at = <P extends string>(path: P, component: () => React.JSX.Element) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });

const homeRoute = at("/", HomePage);

const peopleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/people",
  component: PeoplePage,
  validateSearch: (search: Record<string, unknown>): ListSearch => parseListSearch(search),
});
const personRoute = at("/people/$id", PersonPage);

const companiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/companies",
  component: CompaniesPage,
  validateSearch: (search: Record<string, unknown>): ListSearch => parseListSearch(search),
});
const companyRoute = at("/companies/$id", CompanyPage);

export interface DealsSearch extends ListSearch {
  view?: "table";
  pipeline?: string;
}
const dealsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deals",
  component: DealsPage,
  validateSearch: (search: Record<string, unknown>): DealsSearch => ({
    ...parseListSearch(search),
    view: search.view === "table" ? "table" : undefined,
    pipeline: typeof search.pipeline === "string" ? search.pipeline : undefined,
  }),
});
const dealRoute = at("/deals/$id", DealPage);

export interface TasksSearch {
  who?: "all";
  status?: "done";
}
const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  component: TasksPage,
  validateSearch: (search: Record<string, unknown>): TasksSearch => ({
    who: search.who === "all" ? "all" : undefined,
    status: search.status === "done" ? "done" : undefined,
  }),
});

const dashboardRoute = at("/dashboard", DashboardPage);
const importRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/import",
  component: ImportPage,
  validateSearch: (search: Record<string, unknown>): ImportSearch => parseImportSearch(search),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsLayout,
});
const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/",
  beforeLoad: () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the router reads a thrown redirect
    throw redirect({ to: "/settings/pipelines", replace: true });
  },
});
const pipelinesSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/pipelines",
  component: PipelinesSettings,
});
const fieldsSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/fields",
  component: FieldsSettings,
});
const tagsSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/tags",
  component: TagsSettings,
});
const membersSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/members",
  component: MembersSettings,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  dashboardRoute,
  importRoute,
  peopleRoute,
  personRoute,
  companiesRoute,
  companyRoute,
  dealsRoute,
  dealRoute,
  tasksRoute,
  settingsRoute.addChildren([
    settingsIndexRoute,
    pipelinesSettingsRoute,
    fieldsSettingsRoute,
    tagsSettingsRoute,
    membersSettingsRoute,
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
