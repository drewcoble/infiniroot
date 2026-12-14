import { createFileRoute, Link } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Alert, Anchor, Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { useAuctionResults, type AuctionResultRow } from "@shared-core/useAuctionResults";
import { useAuctionRunReports } from "@shared-core/useAuctionRunReports";
import { useMoveChecks, usePlatformClaims, type MoveCheckRow } from "@shared-core/useMoveChecks";
import { useMyAuctionSeasons } from "@shared-core/useMyAuctionSeasons";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { PlatformClaimsAlert, RunMoveChecks } from "../../../components/PlatformMoveAlerts";
import { RunCorrections } from "../../../components/RunCorrections";
import { seasonPlace } from "../../../lib/leagueSeasons";

export const Route = createFileRoute("/league/$leagueId/results")({
  component: ResultsTab,
});

function howWonLabel(row: AuctionResultRow): string | null {
  switch (row.howWon) {
    case "tieWaiver":
      return row.waiverPosition !== null ? `tie · waiver #${row.waiverPosition}` : "tie · waiver";
    case "tieBidFirst":
      return "tie · bid first";
    case "outbid":
      return "outbid";
    case "onlyBid":
      return "only bid";
    default:
      return null;
  }
}

function ResultsTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;

  const results = useAuctionResults(seasonId);
  const reports = useAuctionRunReports(seasonId);
  // Commissioner only - empty for everyone else, so they don't hold up the
  // tab while loading.
  const moveChecks = useMoveChecks(seasonId) ?? [];
  const claims = usePlatformClaims(seasonId) ?? [];
  // Last season's results, once the league has started a new one (story
  // 114) - from the season list the header already loads.
  const previous = seasonPlace(useMyAuctionSeasons(), leagueId).previous;
  // Who can correct results (story 97): one small query, shared with the
  // other tabs.
  const participation = useMyParticipation(seasonId);

  if (results === undefined || reports === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const topNotes = (
    <>
      <PlatformClaimsAlert seasonId={seasonId} claims={claims} />
      {previous && (
        <Link to="/league/$leagueId/results" params={{ leagueId: previous._id }}>
          <Anchor component="span" size="sm">
            See {previous.year} results
          </Anchor>
        </Link>
      )}
    </>
  );

  if (results.length === 0) {
    return (
      <Stack gap="lg">
        {topNotes}
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No auctions have closed yet.</Text>
        </Stack>
      </Stack>
    );
  }

  const cycles = new Map<string, { closesAt: number; rows: AuctionResultRow[] }>();
  for (const row of results) {
    const entry = cycles.get(row.cycleId) ?? { closesAt: row.closesAt, rows: [] };
    entry.rows.push(row);
    cycles.set(row.cycleId, entry);
  }
  const reportByCycle = new Map(reports.map((report) => [report.cycleId, report]));
  const checksByCycle = new Map<string, MoveCheckRow[]>();
  for (const check of moveChecks) {
    const list = checksByCycle.get(check.cycleId) ?? [];
    list.push(check);
    checksByCycle.set(check.cycleId, list);
  }

  return (
    <Stack gap="lg">
      {topNotes}
      {[...cycles.entries()].map(([cycleId, { closesAt, rows }]) => {
        const report = reportByCycle.get(cycleId);
        return (
          <Stack key={cycleId} gap={8}>
            <span className={glass.sectionLabel}>
              {new Date(closesAt).toLocaleDateString()}
            </span>
            {rows.map((row) => (
              <div
                key={`${cycleId}-${row.fpid}`}
                className={`${glass.card} ${glass.wide} ${glass.playerRow}`}
              >
                <div className={`${glass.wideName} ${glass.teamCardName}`}>
                  <span className={glass.name}>{row.playerName ?? `Player #${row.fpid}`}</span>
                </div>
                <div className={`${glass.widePoints} ${glass.points}`}>
                  {row.winnerTeamName ? `$${row.price}` : ""}
                </div>
                <div className={`${glass.wideDetail} ${glass.teamCardSecondary}`}>
                  <Text span inherit truncate>
                    {row.winnerTeamName
                      ? [row.winnerTeamName, howWonLabel(row)].filter(Boolean).join(" · ")
                      : row.voidedTeamName
                        ? `No winner - the commissioner voided ${row.voidedTeamName}'s win`
                        : "No winner - cleared waivers before close"}
                  </Text>
                </div>
              </div>
            ))}
            {report?.waiverOrderBefore && report.waiverOrderAfter && (
              <Text size="xs" c="dimmed">
                Waiver order after this run: {report.waiverOrderAfter.join(", ")} (was{" "}
                {report.waiverOrderBefore.join(", ")}). Only a win on waiver moves the order.
              </Text>
            )}
            {report && !report.rostersConfirmed && (
              <Alert color="yellow" variant="light">
                Rosters not confirmed: InfiniFaab couldn't sync rosters right before this run
                closed. Check each winner is still a free agent before adding them.
              </Alert>
            )}
            <RunMoveChecks
              seasonId={seasonId}
              rows={rows}
              checks={checksByCycle.get(cycleId) ?? []}
            />
            <RunCorrections
              seasonId={seasonId}
              cycleId={cycleId}
              rows={rows}
              corrections={report?.corrections ?? []}
              isCommissioner={participation?.isCommissioner ?? false}
              teams={participation?.teams ?? []}
            />
            {report?.warnings.map((warning) => (
              <Alert key={warning} color="yellow" variant="light">
                {warning}
              </Alert>
            ))}
          </Stack>
        );
      })}
    </Stack>
  );
}
