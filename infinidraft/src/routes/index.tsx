import { createFileRoute, Link } from "@tanstack/react-router";
// useConvexAuth from convex/react, not @convex-dev/auth/react - see
// __root.tsx's comment on the same import for why (the latter's
// isAuthenticated doesn't wait for server confirmation).
import { useConvexAuth, useQuery } from "convex/react";
import { Button, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { ChevronRight, Plus } from "lucide-react";
import { api } from "@infinidata/api";
import { AppHeader } from "../components/AppHeader";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { DRAFT_STATUS_META } from "../lib/draftStatus";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { TeamLogo } from "@shared/glass/TeamLogo";
import { groupSeasonsByLeague } from "@shared/leagueGroups";
import { DRAFT_TYPE_OPTIONS, SCORING_OPTIONS } from "../constants/leagueSettings";
import { formatSleeperDraftSchedule } from "../lib/sleeperDraftSchedule";

export const Route = createFileRoute("/")({
  component: Dashboard,
});

// The app's home page - the logo (AppHeader.tsx) links here from everywhere
// else. Shows every league this user owns as a card, grouped by
// leagueId (see groupSeasonsByLeague) so multi-year leagues surface once,
// keyed to their most recent season.
function Dashboard() {
  const { isAuthenticated } = useConvexAuth();
  // __root.tsx only renders this route at all once it believes the user is
  // authenticated, but listSeasons throws (rather than degrading
  // gracefully) if that belief turns out to be premature - see
  // AppHeader.tsx's copy of this same guard for why isAuthenticated is
  // checked here directly instead of trusting the outer gate alone.
  const seasonsList = useQuery(
    api.leagues.listSeasons,
    isAuthenticated ? {} : "skip",
  );

  const leagueGroups = groupSeasonsByLeague(seasonsList ?? []).sort((a, b) =>
    a.latest.name.localeCompare(b.latest.name),
  );
  // Split leagues you own from ones shared with you via a co-manager invite
  // (see leagues.listSeasons' isOwner field) into their own dashboard
  // section, rather than merging them into one grid - same "no ambiguity
  // about whose league this is" reasoning as AppHeader.tsx's picker.
  const ownedGroups = leagueGroups.filter((g) => g.latest.isOwner !== false);
  const sharedGroups = leagueGroups.filter((g) => g.latest.isOwner === false);

  // Every draft status lands on the same unified league view (see
  // routes/league/$leagueId), which adapts to the draft's phase on its own.
  // Settings is the general-purpose landing tab.
  const renderLeagueCard = (latest: NonNullable<typeof seasonsList>[number]) => {
    const status = DRAFT_STATUS_META[latest.draftStatus];
    const draftTypeLabel =
      DRAFT_TYPE_OPTIONS.find((option) => option.value === (latest.draftType ?? "auction"))
        ?.label ?? "Auction";
    const scoringLabel =
      SCORING_OPTIONS.find((option) => option.value === latest.scoring)?.label ??
      latest.scoring;
    const scheduledAt =
      latest.draftStatus === "pre_draft" ? latest.sleeperDraftScheduledAt : undefined;
    return (
      <Link
        key={latest.leagueId}
        to="/league/$leagueId/settings"
        params={{ leagueId: latest._id }}
        className={`${glass.card} ${glass.wide} ${glass.teamCard}`}
      >
        <TeamLogo
          name={latest.name}
          logoUrl={latest.logoUrl}
          size={40}
          className={`${glass.teamCardLogo} ${glass.leagueLogo}`}
        />
        <div className={`${glass.wideName} ${glass.teamCardName}`}>
          <span className={glass.name}>{latest.name}</span>
        </div>
        <div className={`${glass.wideDetail} ${glass.teamCardSecondary}`}>
          {latest.year} · {latest.teamCount} teams · {draftTypeLabel} · {scoringLabel}
        </div>
        <span
          className={glass.pill}
          style={{
            ...pillStyle(status.pillColor),
            gridArea: "points",
            justifySelf: "end",
            ...(scheduledAt === undefined ? { gridRowEnd: "span 2" } : {}),
          }}
        >
          {status.label}
        </span>
        {scheduledAt !== undefined && (
          <div className={glass.wideProj}>{formatSleeperDraftSchedule(scheduledAt)}</div>
        )}
        <ChevronRight
          className={glass.teamCardChevron}
          size={18}
          strokeWidth={2.5}
          aria-hidden
        />
      </Link>
    );
  };

  useLoadingSplash(seasonsList === undefined);

  return (
    <PageContainer>
      <Stack gap="lg">
        <AppHeader hideLeagueControls />
        {seasonsList === undefined ? null : leagueGroups.length === 0 ? (
          <Stack gap="md" py="xl" align="center">
            <Text c="dimmed">You don't have any leagues yet.</Text>
            <Link to="/setup/$leagueId" params={{ leagueId: "new" }}>
              <Button component="span" leftSection={<Plus size={16} />}>
                New League
              </Button>
            </Link>
          </Stack>
        ) : (
          <>
            <Group justify="flex-end">
              <Link to="/setup/$leagueId" params={{ leagueId: "new" }}>
                <Button
                  component="span"
                  variant="default"
                  leftSection={<Plus size={16} />}
                >
                  New League
                </Button>
              </Link>
            </Group>
            {sharedGroups.length > 0 && (
              <span className={glass.sectionLabel}>My Leagues</span>
            )}
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
              {ownedGroups.map(({ latest }) => renderLeagueCard(latest))}
            </SimpleGrid>
            {sharedGroups.length > 0 && (
              <>
                <span className={glass.sectionLabel}>Shared</span>
                <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
                  {sharedGroups.map(({ latest }) => renderLeagueCard(latest))}
                </SimpleGrid>
              </>
            )}
          </>
        )}
      </Stack>
    </PageContainer>
  );
}
