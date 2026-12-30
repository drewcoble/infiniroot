// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import {
  type AnyRoute,
  type AnyRouter,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";

// Story 522: opening a league that left setup partway froze the tab - the
// league layout redirected to setup by rendering <Navigate>, and every
// redraw it caused redirected again. These render the real league layout
// and budget page in a router and check that each lands where it should.

type Season = {
  _id: string;
  draftStatus: "pre_draft" | "in_progress" | "complete";
  draftType?: "auction" | "snake" | "linear";
  draftSetupStep?: string;
  draftSetupCompletedAt?: number;
};
let seasons: Season[] = [];

vi.mock("convex/react", () => ({
  // listSeasons takes {}; listSeasonTeams takes { seasonId }.
  useQuery: (_query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    if (args && typeof args === "object" && "seasonId" in args) return [];
    return seasons;
  },
  useAction: () => () => Promise.resolve(),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}));
// The header needs sign-in and more data than these tests are about.
vi.mock("../components/AppHeader", () => ({ AppHeader: () => null }));

// jsdom has no matchMedia or scrollTo; Mantine and the router call them.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;
window.scrollTo = () => {};

const { Route: LeagueRoute } = await import("../routes/league/$leagueId/route");
const { Route: BudgetRoute } = await import("../routes/league/$leagueId/budget");

// A redirect loop never yields, so a test of the broken code would hang
// rather than fail. This stops it: past a handful of navigations, the
// router throws, the render errors, and the test fails fast.
function guardNavigations(router: AnyRouter) {
  const count = { navigations: 0 };
  const navigate = router.navigate.bind(router);
  router.navigate = ((...a: Parameters<typeof navigate>) => {
    count.navigations += 1;
    if (count.navigations > 20) throw new Error("redirect loop: more than 20 navigations");
    return navigate(...a);
  }) as typeof router.navigate;
  return count;
}

function renderAt(path: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const league = LeagueRoute.update({
    id: "/league/$leagueId",
    path: "/league/$leagueId",
    getParentRoute: () => root,
  } as never) as unknown as AnyRoute;
  const budget = BudgetRoute.update({
    id: "/budget",
    path: "/budget",
    getParentRoute: () => league,
  } as never) as unknown as AnyRoute;
  const draft = createRoute({
    getParentRoute: () => league,
    path: "/draft",
    component: () => <div>draft page</div>,
  }) as unknown as AnyRoute;
  const setup = createRoute({
    getParentRoute: () => root,
    path: "/setup/$leagueId",
    component: () => <div>setup page</div>,
  }) as unknown as AnyRoute;
  const router = createRouter({
    routeTree: root.addChildren([league.addChildren([draft, budget]), setup]),
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as AnyRouter;
  const count = guardNavigations(router);
  render(
    <MantineProvider>
      <RouterProvider router={router} />
    </MantineProvider>,
  );
  return { router, count };
}

afterEach(() => {
  cleanup();
  seasons = [];
});

describe("league page redirects (story 522)", () => {
  it("sends a half-set-up league to setup, once", async () => {
    seasons = [{ _id: "s1", draftStatus: "pre_draft", draftSetupStep: "teams" }];
    const { router, count } = renderAt("/league/s1/draft");
    expect(await screen.findByText("setup page")).toBeTruthy();
    // One redirect, not a redirect per redraw.
    expect(count.navigations).toBe(1);
    expect(router.state.location.pathname).toBe("/setup/s1");
  });

  it("sends /league/new to setup", async () => {
    const { router, count } = renderAt("/league/new/draft");
    expect(await screen.findByText("setup page")).toBeTruthy();
    // One redirect, not a redirect per redraw.
    expect(count.navigations).toBe(1);
    expect(router.state.location.pathname).toBe("/setup/new");
  });

  it("leaves a league with finished setup on its draft page", async () => {
    seasons = [
      { _id: "s1", draftStatus: "pre_draft", draftSetupStep: "teams", draftSetupCompletedAt: 1 },
    ];
    const { router, count } = renderAt("/league/s1/draft");
    expect(await screen.findByText("draft page")).toBeTruthy();
    expect(count.navigations).toBe(0);
    expect(router.state.location.pathname).toBe("/league/s1/draft");
  });

  it("sends a snake league's budget page to its draft page", async () => {
    seasons = [{ _id: "s1", draftStatus: "pre_draft", draftType: "snake" }];
    const { router, count } = renderAt("/league/s1/budget");
    expect(await screen.findByText("draft page")).toBeTruthy();
    // One redirect, not a redirect per redraw.
    expect(count.navigations).toBe(1);
    expect(router.state.location.pathname).toBe("/league/s1/draft");
  });
});
