import type { GenericId as Id } from "convex/values";
import { Box, Button, Center, Stack, Tabs, Text } from "@mantine/core";
import { createFileRoute, Link, Navigate, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { Gavel, LayoutGrid, ListChecks, Settings, UserSearch } from "lucide-react";
import { AppHeader } from "../../../components/AppHeader";
import { FaabRail } from "../../../components/desktop/FaabRail";
import { RAIL_WIDTH, useShowRail } from "../../../lib/desktop";
import { seasonPlace } from "../../../lib/leagueSeasons";
import { BottomNav } from "@shared/BottomNav";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { useMyAuctionSeasons } from "@shared-core/useMyAuctionSeasons";
import { useMyParticipation } from "@shared-core/useMyParticipation";

export const Route = createFileRoute("/league/$leagueId")({
  component: LeagueLayout,
});

type TabValue = "dashboard" | "players" | "myBids" | "results" | "settings";

interface TabItem {
  value: TabValue;
  label: string;
  icon: LucideIcon;
  to: string;
  params: Record<string, string>;
}

const BOTTOM_NAV_DIRECT_COUNT = 4;

// Deliberately its own shell, not infinileague's LeagueLayout - that one's
// tab content calls requireSeasonOwner-backed queries (getStandings), which
// would reject an invited (non-owner) team member outright. Every query
// this shell's own tabs use instead goes through requireSeasonParticipant/
// requireTeamAccess, so an invited user can load this shell at all - see
// AUCTION_PLAN's "Convex: who can access what" section (infinidata/convex/
// lib/access.ts).
//
// One query IS made at this level now: getAuctionSettings (requireSeason
// Participant-backed, so it doesn't reject a non-owner either). A season
// whose weekly auction isn't enabled renders a blocking screen instead of
// Outlet/tabs - a user landing here (dashboard card, header switcher, a
// stale bookmark) previously had no way to tell the auction was off short of
// digging into the Settings tab, which is exactly the confusion this
// closes. The commissioner turns it on at the end of setup (story 88's
// /league/$leagueId/setup, which this shell lets through while it's off),
// so the screen below sends them there.
function LeagueLayout() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const location = useLocation();
  const navigate = useNavigate();

  const settings = useAuctionSettings(seasonId);
  const participation = useMyParticipation(seasonId);
  // Same subscription AppHeader already holds - tells a past season (the
  // league has started a newer one, story 114) apart from one whose auction
  // just isn't on yet.
  const seasons = useMyAuctionSeasons();
  // Story 104: the FAAB rail beside every tab on a wide window.
  const showRail = useShowRail();

  const tabs: TabItem[] = [
    {
      value: "dashboard",
      label: "Dashboard",
      icon: LayoutGrid,
      to: "/league/$leagueId",
      params: { leagueId },
    },
    {
      value: "players",
      label: "Players",
      icon: UserSearch,
      to: "/league/$leagueId/players",
      params: { leagueId },
    },
    {
      value: "myBids",
      label: "Bids",
      icon: Gavel,
      to: "/league/$leagueId/myBids",
      params: { leagueId },
    },
    {
      value: "results",
      label: "Results",
      icon: ListChecks,
      to: "/league/$leagueId/results",
      params: { leagueId },
    },
    {
      value: "settings",
      label: "Settings",
      icon: Settings,
      to: "/league/$leagueId/settings",
      params: { leagueId },
    },
  ];

  const activeValue: TabValue | undefined =
    location.pathname === `/league/${leagueId}` ||
    location.pathname === `/league/${leagueId}/`
      ? "dashboard"
      : location.pathname === `/league/${leagueId}/players`
        ? "players"
        : location.pathname === `/league/${leagueId}/myBids`
          ? "myBids"
          : location.pathname === `/league/${leagueId}/results`
            ? "results"
            : location.pathname === `/league/${leagueId}/settings`
              ? "settings"
              : undefined;

  // The splash covers the page until this league's auction settings and
  // your teams are in, so the tabs and the blocking screen never flash.
  useLoadingSplash(
    settings === undefined || participation === undefined || seasons === undefined,
  );

  if (settings === undefined || participation === undefined || seasons === undefined) {
    return null;
  }

  // The commissioner setup flow (story 88) is its own page: no tabs or
  // bottom nav, and open while the auction is still off.
  if (location.pathname.startsWith(`/league/${leagueId}/setup`)) {
    return (
      <PageContainer pb={{ base: "calc(24px + env(safe-area-inset-bottom))", sm: "xl" }}>
        <Stack gap="md">
          <AppHeader />
          <Outlet />
        </Stack>
      </PageContainer>
    );
  }

  const place = seasonPlace(seasons, leagueId);

  // A past season's auction is over, but its Results stay open, read only.
  if (!settings.enabled && place.isPast) {
    if (activeValue !== "results") {
      return <Navigate to="/league/$leagueId/results" params={{ leagueId }} replace />;
    }
    return (
      <PageContainer pb={{ base: "calc(100px + env(safe-area-inset-bottom))", sm: "xl" }}>
        <Stack gap="md">
          <AppHeader />
          <Text size="sm" c="dimmed">
            {place.season ? `The ${place.season.year} season` : "This season"} is over, so only
            its results are open.
          </Text>
          <Outlet />
        </Stack>
      </PageContainer>
    );
  }

  if (!settings.enabled) {
    const isCommissioner = participation?.isCommissioner ?? false;
    return (
      <PageContainer pb={{ base: "calc(100px + env(safe-area-inset-bottom))", sm: "xl" }}>
        <Stack gap="md">
          <AppHeader />
          <Center py="xl">
            <Stack gap="sm" align="center" maw={420}>
              <Text fw={600}>
                {isCommissioner
                  ? "This league's auction isn't on yet"
                  : "Your commissioner is still setting this up"}
              </Text>
              <Text size="sm" c="dimmed" ta="center">
                {isCommissioner
                  ? "Finish setup to turn it on."
                  : "You can bid once they turn the auction on."}
              </Text>
              {isCommissioner && (
                <Button
                  color="green"
                  onClick={() =>
                    void navigate({ to: "/league/$leagueId/setup", params: { leagueId } })
                  }
                >
                  Continue setup
                </Button>
              )}
              <Button variant="subtle" onClick={() => void navigate({ to: "/" })}>
                Back to dashboard
              </Button>
            </Stack>
          </Center>
        </Stack>
      </PageContainer>
    );
  }

  return (
    <PageContainer pb={{ base: "calc(100px + env(safe-area-inset-bottom))", sm: "xl" }}>
      <Stack gap="md">
        <AppHeader />
        <Box visibleFrom="sm">
          <Tabs value={activeValue ?? null}>
            <Tabs.List>
              {tabs.map((tab) => (
                <Tabs.Tab
                  key={tab.value}
                  value={tab.value}
                  renderRoot={(props) => (
                    <Link
                      {...({ to: tab.to, params: tab.params } as { to: "/" })}
                      {...props}
                    />
                  )}
                >
                  {tab.label}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs>
        </Box>
        {/* Same tree either way, so crossing the rail's breakpoint keeps the
            tab's state (an open bid sheet, the chosen run, a sort). */}
        <div
          style={
            showRail
              ? {
                  display: "grid",
                  gridTemplateColumns: `${RAIL_WIDTH}px minmax(0, 1fr)`,
                  gap: 24,
                  alignItems: "start",
                }
              : undefined
          }
        >
          {showRail && <FaabRail seasonId={seasonId} />}
          <div style={{ minWidth: 0 }}>
            <Outlet />
          </div>
        </div>
      </Stack>
      <BottomNav
        items={tabs.slice(0, BOTTOM_NAV_DIRECT_COUNT)}
        more={{ label: "More", items: tabs.slice(BOTTOM_NAV_DIRECT_COUNT) }}
        activeValue={activeValue}
        glass
      />
    </PageContainer>
  );
}
