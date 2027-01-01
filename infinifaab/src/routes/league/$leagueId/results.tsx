import { createFileRoute, Link } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Alert, Anchor, Card, Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { useAuctionResults, type AuctionResultRow } from "@shared-core/useAuctionResults";
import { useAuctionRunReports } from "@shared-core/useAuctionRunReports";
import { useMoveChecks, usePlatformClaims, type MoveCheckRow } from "@shared-core/useMoveChecks";
import { useMyAuctionSeasons } from "@shared-core/useMyAuctionSeasons";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { PlatformClaimsAlert, RunMoveChecks } from "../../../components/PlatformMoveAlerts";
import { RunCorrections } from "../../../components/RunCorrections";
import { MyRunResultsCard, ResultRow } from "../../../components/bidding/RunResults";
import { ResultsDesktop, type ResultsRun } from "../../../components/desktop/ResultsDesktop";
import { useIsDesktop } from "../../../lib/desktop";
import { formatRunDate, runLabel, sortResults } from "../../../lib/auctionRuns";
import { seasonPlace } from "../../../lib/leagueSeasons";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export const Route = createFileRoute("/league/$leagueId/results")({
  component: ResultsTab,
});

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
  // Story 104: one run at a time in a table on a desktop-width window.
  const isDesktop = useIsDesktop();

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
        <Card padding="md" radius="md">
          <Stack gap="xs">
            <Text fw={700}>No runs have closed yet</Text>
            <Text size="sm" c="dimmed">
              Results show here after the weekly run closes: who won each player, for how much,
              and what you won.
            </Text>
          </Stack>
        </Card>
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

  // Under each run: the roster warning, and the commissioner's move checks,
  // corrections and run warnings.
  const runExtras = ({ cycleId, rows }: ResultsRun) => {
    const report = reportByCycle.get(cycleId);
    return (
      <>
        {report && !report.rostersConfirmed && (
          <Alert color="yellow" variant="light">
            Rosters not confirmed: InfiniFaab couldn't sync rosters right before this run closed.
            Check each winner is still a free agent before adding them.
          </Alert>
        )}
        <RunMoveChecks seasonId={seasonId} rows={rows} checks={checksByCycle.get(cycleId) ?? []} />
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
      </>
    );
  };

  const runs: ResultsRun[] = [...cycles.entries()].map(([cycleId, { closesAt, rows }]) => ({
    cycleId,
    closesAt,
    rows,
  }));

  if (isDesktop) {
    return (
      <Stack gap="lg">
        {topNotes}
        <ResultsDesktop runs={runs} reportByCycle={reportByCycle} extras={runExtras} />
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      {topNotes}
      {runs.map((run) => {
        const { cycleId, closesAt, rows } = run;
        const report = reportByCycle.get(cycleId);
        return (
          <Stack key={cycleId} gap={CARD_GAP}>
            <span className={glass.sectionLabel}>
              {runLabel(rows[0]?.cycleType ?? "weekly")} · closed {formatRunDate(closesAt)}
            </span>
            <MyRunResultsCard rows={rows} />
            <span className={glass.sectionLabel}>All results</span>
            {sortResults(rows).map((row) => (
              <ResultRow key={`${cycleId}-${row.fpid}`} row={row} />
            ))}
            {report?.waiverOrderBefore && report.waiverOrderAfter && (
              <Text size="xs" c="dimmed">
                Waiver order after this run: {report.waiverOrderAfter.join(", ")} (was{" "}
                {report.waiverOrderBefore.join(", ")}). Only a win on waiver moves the order.
              </Text>
            )}
            {runExtras(run)}
          </Stack>
        );
      })}
    </Stack>
  );
}
