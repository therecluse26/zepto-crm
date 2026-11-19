import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { EmptyState } from "../components/States";
import { HomePage } from "../features/home/HomePage";
import { Shell } from "./Shell";

const rootRoute = createRootRoute({
  component: Shell,
  notFoundComponent: () => (
    <EmptyState title="This page does not exist">Use the navigation to go on.</EmptyState>
  ),
});

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage });

const routeTree = rootRoute.addChildren([homeRoute]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
