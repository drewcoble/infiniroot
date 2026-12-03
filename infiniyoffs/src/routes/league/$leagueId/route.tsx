import { useEffect, type ReactNode } from "react";
import { Box, Center, Loader, Stack, Tabs, Title } from "@mantine/core";
import { createFileRoute, Link, Navigate, Outlet, useLocation } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import type { LucideIcon } from "lucide-react";
import { LayoutList, Settings, Ticket, Trophy } from "lucide-react";
import { AppHeader } from "../../../components/AppHeader";
import { BottomNav } from "@shared/BottomNav";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { useMyViewer } from "../../../hooks/useMyViewer";
import { useMySeasons } from "../../../hooks/useMySeasons";
import { unwatchLeague, watchLeague } from "../../../lib/watchedLeagues";
import { SeasonDataProvider, useSeasonData } from "../../../lib/seasonData";
import { TeamLogosProvider } from "@shared/glass/TeamLogo";
import { LeagueApiProvider, type LeagueApi } from "@shared/league/LeagueApi";
import { api } from "@infinidata/api";

export const Route = createFileRoute("/league/$leagueId")({
  component: LeagueLayout,
});

type TabValue = "picture" | "bracket" | "matchup" | "settings";

interface TabItem {
  value: TabValue;
  label: string;
  icon: LucideIcon;
  to: string;
  params: Record<string, string>;
}

// The shared matchup/player UI's reads, member-gated (see
// convex/infiniyoffs/reads.ts).
const YOFFS_LEAGUE_API: LeagueApi = {
  getStandings: api.infiniyoffs.reads.getStandings,
  getRosVorBoard: api.infiniyoffs.reads.getRosVorBoard,
  getWeekPoints: api.infiniyoffs.reads.getWeekPoints,
  getWeekPositionRanks: api.infiniyoffs.reads.getWeekPositionRanks,
  getMatchupDifficulty: api.infiniyoffs.reads.getMatchupDifficulty,
  getGameLog: api.infiniyoffs.reads.getGameLog,
  getGameLogSeasons: api.infiniyoffs.reads.getGameLogSeasons,
  getUsageWeeks: api.infiniyoffs.reads.getUsageWeeks,
  getTeamRosterForWeek: api.infiniyoffs.reads.getTeamRosterForWeek,
};

// infinileague's shell (glass header, top Tabs on desktop, glass
// BottomNav on mobile), but every query under it goes through
// requireSeasonViewer so an invited member can load it - infinileague's
// own tabs are owner-only.
function LeagueLayout() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const location = useLocation();
  const viewer = useMyViewer(seasonId);
  // Who the viewer is in this league, before anything's shown.
  useLoadingSplash(viewer === undefined);
  // A public league you're not in joins this browser's watched leagues;
  // one you've since joined leaves them.
  const watching = viewer?.watching;
  useEffect(() => {
    if (watching === true) watchLeague(leagueId);
    if (watching === false) unwatchLeague(leagueId);
  }, [watching, leagueId]);
  const needsSetup = useMySeasons()?.find((s) => s._id === leagueId)?.needsSetup ?? false;

  const tabs: TabItem[] = [
    {
      value: "picture",
      label: "Teams",
      icon: LayoutList,
      to: "/league/$leagueId",
      params: { leagueId },
    },
    {
      value: "bracket",
      label: "Yoffs",
      icon: Trophy,
      to: "/league/$leagueId/bracket",
      params: { leagueId },
    },
    {
      value: "matchup",
      label: "Matchup",
      icon: Ticket,
      to: "/league/$leagueId/matchup",
      params: { leagueId },
    },
    // Settings is the commissioner's (owner or co-manager) only.
    ...(viewer?.isCommissioner
      ? [
          {
            value: "settings" as const,
            label: "Settings",
            icon: Settings,
            to: "/league/$leagueId/settings",
            params: { leagueId },
          },
        ]
      : []),
  ];

  const leaf = location.pathname.replace(`/league/${leagueId}`, "").replace(/^\/|\/$/g, "");
  const activeValue: TabValue | undefined =
    leaf === "" ? "picture" : tabs.find((tab) => tab.value === leaf)?.value;
  const activeTab = tabs.find((tab) => tab.value === activeValue);
  // The setup flow takes the whole page - no tabs - and a league still
  // being set up opens on it.
  const inSetup = leaf === "setup";
  if (needsSetup && !inSetup && viewer?.isCommissioner) {
    return <Navigate to="/league/$leagueId/setup" params={{ leagueId }} replace />;
  }

  return (
    // Setup has no bottom nav to keep clear of - its preview's spacer is
    // the only room it needs at the bottom.
    <PageContainer
      pb={inSetup ? "md" : { base: "calc(100px + env(safe-area-inset-bottom))", sm: "xl" }}
    >
      <Stack gap="md">
        <AppHeader />
        <Box visibleFrom="sm" hidden={inSetup}>
          <Tabs value={activeValue ?? null}>
            <Tabs.List>
              {tabs.map((tab) => (
                <Tabs.Tab
                  key={tab.value}
                  value={tab.value}
                  renderRoot={(props) => (
                    <Link {...({ to: tab.to, params: tab.params } as { to: "/" })} {...props} />
                  )}
                >
                  {tab.label}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs>
        </Box>
        {/* Every tab's title is its tab's name - Matchup puts its own in a
            row with its week picker. */}
        {!inSetup && activeTab && activeTab.value !== "matchup" && (
          <Title order={3}>{activeTab.label}</Title>
        )}
        {viewer === undefined ? (
          <Center py="xl">
            <Loader />
          </Center>
        ) : (
          <LeagueApiProvider value={YOFFS_LEAGUE_API}>
            <SeasonDataProvider seasonId={seasonId}>
              <TeamLogos>
                <Outlet />
              </TeamLogos>
            </SeasonDataProvider>
          </LeagueApiProvider>
        )}
      </Stack>
      {!inSetup && <BottomNav glass items={tabs} activeValue={activeValue} />}
    </PageContainer>
  );
}

// Every card's team logo, from the season data once it's loaded.
function TeamLogos({ children }: { children: ReactNode }) {
  const { data } = useSeasonData();
  return <TeamLogosProvider teams={data?.teams}>{children}</TeamLogosProvider>;
}
