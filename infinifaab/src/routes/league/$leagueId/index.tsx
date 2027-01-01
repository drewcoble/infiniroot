import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Anchor, Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { useAuctionDashboard } from "@shared-core/useAuctionDashboard";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { FaabLedgerCard } from "../../../components/FaabLedgerCard";
import { PlatformSyncNotice } from "../../../components/PlatformSyncNotice";
import { AuctionJobsNotice } from "../../../components/AuctionJobsNotice";
import { HowInfiniFaabWorksModal, WelcomeCard } from "../../../components/HowInfiniFaabWorks";
import { LeagueFaabTable } from "../../../components/desktop/LeagueFaabTable";
import { useIsDesktop } from "../../../lib/desktop";
import { CARD_GAP } from "@shared/glass/GlassSlot";

// ?welcome=1 is set by the invite page (routes/join/$token.tsx) on a
// manager's first join, so the Dashboard opens with the how-it-works card.
interface DashboardSearch {
  welcome?: boolean;
}

export const Route = createFileRoute("/league/$leagueId/")({
  component: DashboardTab,
  validateSearch: (search: Record<string, unknown>): DashboardSearch =>
    search.welcome === true || search.welcome === 1 || search.welcome === "1"
      ? { welcome: true }
      : {},
});

// FAAB standings as glass team rows: rank chip, team name | FAAB left, and
// a Winning pill when the team leads any open auctions - then your team's
// FAAB ledger (any team's, for the commissioner). The commissioner sees a
// notice on top while rosters can't sync from the platform. Data fetching lives
// in shared-core's useAuctionDashboard, not here - see MOBILE_SPLIT_PLAN.md
// / INFINIFAAB_MOBILE_PLAN.md for why.
function DashboardTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;

  const { welcome } = Route.useSearch();
  const navigate = useNavigate();
  const [howOpen, setHowOpen] = useState(false);

  const rows = useAuctionDashboard(seasonId);
  const participation = useMyParticipation(seasonId);
  // Story 104: a desktop-width window gets one table of every team's FAAB.
  const isDesktop = useIsDesktop();

  const dismissWelcome = () =>
    void navigate({
      to: "/league/$leagueId",
      params: { leagueId },
      search: {},
      replace: true,
    });

  if (rows === undefined || participation === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  if (rows.length === 0) {
    return (
      <Stack gap="xs" py="xl" align="center">
        <Text c="dimmed">No teams found for this league yet.</Text>
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      {welcome && <WelcomeCard seasonId={seasonId} onDismiss={dismissWelcome} />}
      {participation.isCommissioner && <PlatformSyncNotice seasonId={seasonId} />}
      {participation.isCommissioner && <AuctionJobsNotice seasonId={seasonId} />}
      {isDesktop ? (
        <LeagueFaabTable seasonId={seasonId} rows={rows} />
      ) : (
        <Stack gap={CARD_GAP}>
          {rows.map((row, index) => (
            <div key={row.teamId} className={glass.rosterRow}>
              <span
                className={`${glass.pill} ${glass.slotChip} ${glass.rankChip}`}
                style={rankPillStyle(false)}
                aria-hidden
              >
                {index + 1}
              </span>
              <div className={`${glass.card} ${glass.wide} ${glass.playerRow}`}>
                <div className={`${glass.wideName} ${glass.teamCardName}`}>
                  <span className={glass.name}>{row.teamName}</span>
                </div>
                <div className={`${glass.widePoints} ${glass.points}`}>${row.faabRemaining}</div>
                <div className={glass.wideDetail}>
                  {row.activeWinningBids > 0 ? (
                    <span className={glass.pill} style={pillStyle("green")}>
                      Winning {row.activeWinningBids}
                    </span>
                  ) : (
                    <span className={glass.teamCardSecondary}>No winning bids</span>
                  )}
                </div>
                <div className={glass.wideProj}>FAAB left</div>
              </div>
            </div>
          ))}
        </Stack>
      )}
      <FaabLedgerCard
        seasonId={seasonId}
        isCommissioner={participation.isCommissioner}
        teams={participation.teams}
      />
      <Anchor
        component="button"
        type="button"
        size="sm"
        onClick={() => setHowOpen(true)}
        style={{ alignSelf: "center" }}
      >
        How InfiniFaab works
      </Anchor>
      <HowInfiniFaabWorksModal
        seasonId={seasonId}
        opened={howOpen}
        onClose={() => setHowOpen(false)}
      />
    </Stack>
  );
}
