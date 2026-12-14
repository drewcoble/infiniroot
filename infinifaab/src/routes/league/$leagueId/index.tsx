import { createFileRoute } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { useAuctionDashboard } from "@shared-core/useAuctionDashboard";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { FaabLedgerCard } from "../../../components/FaabLedgerCard";
import { PlatformSyncNotice } from "../../../components/PlatformSyncNotice";
import { AuctionJobsNotice } from "../../../components/AuctionJobsNotice";

export const Route = createFileRoute("/league/$leagueId/")({
  component: DashboardTab,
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

  const rows = useAuctionDashboard(seasonId);
  const participation = useMyParticipation(seasonId);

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
      {participation.isCommissioner && <PlatformSyncNotice seasonId={seasonId} />}
      {participation.isCommissioner && <AuctionJobsNotice seasonId={seasonId} />}
      <Stack gap={8}>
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
      <FaabLedgerCard
        seasonId={seasonId}
        isCommissioner={participation.isCommissioner}
        teams={participation.teams}
      />
    </Stack>
  );
}
