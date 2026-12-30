import { Box, Button, Group, Stack, Tabs } from "@mantine/core";
import {
  createFileRoute,
  Link,
  Outlet,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useAction, useQuery } from "convex/react";
import {
  CircleUserRound,
  DollarSign,
  ExternalLink,
  GraduationCap,
  LayoutGrid,
  ListChecks,
  Settings2,
  Tv,
  UserSearch,
} from "lucide-react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { AppHeader } from "../../../components/AppHeader";
import { BottomNav } from "@shared/BottomNav";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { MOBILE_STATS_ROW_HEIGHT } from "../../../constants/general";
import { MOBILE_HEADER_HEIGHT } from "@shared/constants";
import { useDraftPhase } from "../../../hooks/useDraftPhase";
import { useRedirectOnce } from "../../../hooks/useRedirectOnce";
import { useSelfTeam } from "../../../hooks/useSelfTeam";
import { DraftTopBar } from "../../../pages/DraftRoom/DraftTopBar";
import { MobileSnakeDraft } from "../../../pages/DraftRoom/components/MobileSnakeDraft";
import { DRAFT_FAB_CLEARANCE } from "../../../pages/DraftRoom/components/mobileDraftSheet";
import { needsSetup } from "../../../pages/Setup/steps";

export const Route = createFileRoute("/league/$leagueId")({
  component: LeagueLayout,
});

type TabValue = "draft" | "budget" | "players" | "myTeam" | "league";

const TAB_META: Record<
  TabValue,
  { label: string; icon: typeof ListChecks; to: string }
> = {
  draft: {
    label: "Draft",
    icon: ListChecks,
    to: "/league/$leagueId/draft",
  },
  // Auction only: the position-by-position budget plan, and during the
  // draft the live changes on top of it (see budget.tsx/BudgetTab).
  budget: {
    label: "Budget",
    icon: DollarSign,
    to: "/league/$leagueId/budget",
  },
  players: {
    label: "Players",
    icon: UserSearch,
    to: "/league/$leagueId/players",
  },
  myTeam: {
    label: "My Team",
    icon: CircleUserRound,
    to: "/league/$leagueId/myTeam",
  },
  // The live per-team roster breakdown (see league.tsx).
  league: {
    label: "League",
    icon: LayoutGrid,
    to: "/league/$leagueId/league",
  },
};

// Story 473 part 2 (design D15): one draft screen, the same tabs before
// and after the start. Setup choices (the old Settings and Keepers tabs)
// live in Options, from the gear in the header. Auction drafts also get a
// Budget tab, since budget planning is a core part of an auction (Drew,
// 2026-12-23); Options keeps its Budget plan link too. Injuries is
// NFL-wide reference content, so it stays in AppHeader's overflow menu.
const TAB_ORDER: TabValue[] = ["draft", "players", "myTeam", "league"];
const AUCTION_TAB_ORDER: TabValue[] = ["draft", "budget", "players", "myTeam", "league"];

const toBottomNavItem = (value: TabValue, leagueId: string) => ({
  value,
  ...TAB_META[value],
  params: { leagueId },
});

// Single merged layout for the whole season lifecycle - previously two
// separate trees (/setup and /draft) that let a user be "in" both at once.
// Every tab is always reachable; after the start, settings warn before they
// change and only draft type and team count lock at the first real pick
// (story 491), rather than this layout hiding anything structural.
function LeagueLayout() {
  const { leagueId } = Route.useParams();
  const location = useLocation();
  const isNew = leagueId === "new";
  const seasonId = isNew ? undefined : (leagueId as Id<"seasons">);

  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((s) => s._id === leagueId);
  const phase = useDraftPhase(seasonId);
  // The draft bar and pick sheet below mount only once teams exist - no
  // teams/no self team before the start is completely normal (teams are
  // set up in the setup flow or Options).
  const selfTeamResult = useSelfTeam(seasonId);
  const isStarted = phase?.isStarted ?? false;
  const draftComplete = phase?.isComplete ?? false;

  const activeTab = location.pathname.split("/").pop();

  // Story 493: the moment the draft finishes while you're here (the last
  // pick, or the commissioner's End draft), go to the Draft tab, which is
  // the report card from then on.
  const navigate = useNavigate();
  const previousPhase = useRef(phase?.phase);
  useEffect(() => {
    const was = previousPhase.current;
    previousPhase.current = phase?.phase;
    if (was === "in_progress" && phase?.phase === "complete" && activeTab !== "draft" && seasonId) {
      void navigate({ to: "/league/$leagueId/draft", params: { leagueId: seasonId } });
    }
  }, [phase?.phase, activeTab, seasonId, navigate]);

  // A dynasty league drafts on FantasyCalc's dynasty values (story 477):
  // opening the league refreshes them when they're over 12 hours old (the
  // server checks, so this is cheap). Best effort - the redraft values
  // stand in until the first pull lands.
  const ensureDynastyValues = useAction(
    api.infinidraft.draft.dynastyValues.ensureDynastyValues,
  );
  const isDynasty = settings?.leagueType === "dynasty";
  useEffect(() => {
    if (!isDynasty || !seasonId) return;
    ensureDynastyValues({ seasonId }).catch(() => {});
  }, [isDynasty, seasonId, ensureDynastyValues]);

  // The splash covers the page until the league list (and so this
  // league's settings and draft phase) and your team are in - so the tabs,
  // the stats row, and the nominate button all arrive together. Only waits
  // on teams for a league that's actually in the list, so a stale or
  // mistyped league URL never holds the splash open.
  useLoadingSplash(
    settingsList === undefined ||
      (settings !== undefined && selfTeamResult === undefined),
  );

  // New leagues start in the guided setup (story 473), and a league that
  // left setup partway resumes there until it's done or its draft starts.
  // Redirected once per league from an effect, not by rendering
  // <Navigate>: this layout reads useLocation(), and that loop froze the
  // tab (story 522, see useRedirectOnce).
  const setupRedirectFor =
    settingsList === undefined
      ? null
      : isNew
        ? "new"
        : settings && needsSetup(settings) && !isStarted && phase !== undefined
          ? leagueId
          : null;
  useRedirectOnce(setupRedirectFor, () => {
    if (setupRedirectFor === null) return;
    void navigate({
      to: "/setup/$leagueId",
      params: { leagueId: setupRedirectFor },
      replace: true,
    });
  });

  if (settingsList === undefined || setupRedirectFor !== null) {
    return null;
  }

  // Absent means "auction" (see convex/draftType.ts's resolveDraftType,
  // duplicated inline here rather than imported - src/ never imports
  // runtime convex/ modules directly, only _generated types/api).
  const draftType = settings?.draftType ?? "auction";
  const isAuction = draftType === "auction";

  // Every tab fills the bottom nav, evenly spaced: the pick/nominate button
  // floats above the bar's right end (DraftFab) rather than in a notch.
  const visibleValues = isAuction ? AUCTION_TAB_ORDER : TAB_ORDER;
  const visibleTabs = visibleValues.map((value) => ({
    value,
    ...TAB_META[value],
  }));
  const bottomNavItems = visibleValues.map((value) =>
    toBottomNavItem(value, leagueId),
  );
  // League-scoped pages that live outside this SPA's own routes (TV Board,
  // Report Card - see DraftBoard.tsx/DraftReportCard.tsx), shown after
  // Options at the end of the desktop tab row.
  const externalNavItems = [
    ...(!isNew
      ? [{ value: "tvBoard", label: "TV Board", icon: Tv, to: "/board/$leagueId" }]
      : []),
    ...(draftComplete
      ? [
          {
            value: "reportCard",
            label: "Report Card",
            icon: GraduationCap,
            to: "/reportCard/$leagueId",
          },
        ]
      : []),
  ];
  // On mobile, Options, TV Board and Report Card sit in the header (see
  // AppHeader), so the bottom nav holds just the tabs.
  //
  // pos="relative" + zIndex keeps the tab bar above page-level overlays,
  // same reasoning as BottomNav's zIndex below.
  const mainColumn = (
    <>
      <Box visibleFrom="sm" pos="relative" style={{ zIndex: 200 }}>
        <Tabs value={activeTab ?? null}>
          <Tabs.List>
            {visibleTabs.map((tab) => (
              <Tabs.Tab
                key={tab.value}
                value={tab.value}
                renderRoot={(props) => (
                  <Link to={tab.to} params={{ leagueId }} {...props} />
                )}
              >
                {tab.label}
              </Tabs.Tab>
            ))}
            <Group
              gap="xs"
              wrap="nowrap"
              ml="auto"
              style={{ alignSelf: "center" }}
            >
              <Link
                to="/league/$leagueId/options"
                params={{ leagueId }}
                style={{ textDecoration: "none" }}
              >
                <Button
                  component="span"
                  variant={activeTab === "options" ? "light" : "subtle"}
                  color="gray"
                  size="sm"
                  leftSection={<Settings2 size={16} />}
                >
                  Options
                </Button>
              </Link>
                {externalNavItems.map((item) => (
                  <Link
                    key={item.value}
                    to={item.to}
                    params={{ leagueId }}
                    target="_blank"
                    style={{ textDecoration: "none" }}
                  >
                    <Button
                      component="span"
                      variant="subtle"
                      color="gray"
                      size="sm"
                      leftSection={<item.icon size={16} />}
                      rightSection={<ExternalLink size={14} />}
                    >
                      {item.label}
                    </Button>
                  </Link>
                ))}
            </Group>
          </Tabs.List>
        </Tabs>
      </Box>
      <Outlet />
    </>
  );

  // The pick/nominate controls show before the start too, since the first
  // pick starts the draft (story 490) - except a draft mirrored live from
  // Sleeper or Yahoo, which starts only when the platform's draft does.
  const liveSynced = !!(settings?.sleeperSyncEnabled || settings?.yahooSyncEnabled);
  // Nothing left to pick once the draft is over (story 493).
  const showDraftControls = !draftComplete && (isStarted || !liveSynced);
  const showAuctionBar =
    showDraftControls && isAuction && !!selfTeamResult?.selfTeam && !!seasonId;
  const showSnakeSheet =
    showDraftControls && !isAuction && !!selfTeamResult?.teams.length && !!seasonId;
  const hasPickButton = showAuctionBar || showSnakeSheet;

  return (
    <PageContainer
      pt={{
        base:
          (showAuctionBar ? MOBILE_STATS_ROW_HEIGHT : 0) +
          MOBILE_HEADER_HEIGHT +
          16,
        sm: "xl",
      }}
      // With the pick button, 230px clears both the floating button
      // (DRAFT_FAB_CLEARANCE, about 133px) and a minimized sheet's peek
      // card, so the last rows of a list can scroll out from under them.
      pb={{
        base: `calc(${hasPickButton ? Math.max(230, DRAFT_FAB_CLEARANCE + 24) /* keeps 230 unless the button grows */ : 116}px + env(safe-area-inset-bottom))`,
        sm: "xl",
      }}
    >
      <Stack gap="md">
        <AppHeader />
        {/* Auction drafts dock the nominate/bid/stats sidebar
            (DraftTopBar) beside the tab content, not above it (see the
            Draft Bar Sidebar Redesign mockup, "Infinidraft UX review"
            Claude Design project) - so it stays visible while scrolling a
            long Players/League table instead of scrolling away with the
            page. Auction-only (AUCTION.md) - snake/linear has no
            nominate/bid/budget-stats concept, so those leagues keep the
            plain single-column layout below. Shown before the start too:
            the first nomination starts the draft (story 490). */}
        {showAuctionBar && selfTeamResult?.selfTeam && seasonId ? (
          <Group align="flex-start" gap="lg" wrap="nowrap">
            <DraftTopBar
              seasonId={seasonId}
              selfTeamId={selfTeamResult.selfTeam._id}
            />
            <Stack gap="md" style={{ flex: 1, minWidth: 0 }}>
              {mainColumn}
            </Stack>
          </Group>
        ) : (
          mainColumn
        )}
        {/* Deliberately a direct child of this Stack rather than part of
            mainColumn above - BottomNav is position: fixed chrome, not
            column content, and nesting it inside the sidebar branch's
            Group > Stack gives WebKit/iOS an ancestor box to resolve
            `bottom` against instead of the viewport, which floats the bar
            partway up the page. Being out of flow, it costs no flex gap
            here. */}
        <BottomNav
          items={bottomNavItems}
          activeValue={activeTab}
          glass
        />
        {/* Snake/linear's mobile counterpart to the auction button above -
            the same floating pick button (shown before the start too,
            since the first pick starts the draft, story 490). Mounted at
            the layout level, like DraftTopBar, so a
            pick can be made from any tab rather than only the Draft one
            (SnakeDraftTab's inline table remains the desktop path - this
            component hides itself above "sm"). */}
        {showSnakeSheet && selfTeamResult?.teams.length && seasonId && (
          <MobileSnakeDraft
            seasonId={seasonId}
            teams={selfTeamResult.teams}
            selfTeamId={selfTeamResult.selfTeam?._id ?? null}
          />
        )}
      </Stack>
    </PageContainer>
  );
}
