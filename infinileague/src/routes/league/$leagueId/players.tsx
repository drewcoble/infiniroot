import { useCallback, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { Group, Stack, Text, Title } from "@mantine/core";
import { defaultRangeExtractor, useWindowVirtualizer, type Range } from "@tanstack/react-virtual";
import { api } from "@infinidata/api";
import type { Position } from "@shared/positionColors";
import { GlassPlayerRow } from "../../../components/cards/GlassPlayerRow";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { ALL_POSITIONS, useLeaguePositions } from "../../../lib/leaguePositions";
import { GlassRosterSkeletonCard } from "../../../components/cards/GlassRosterCard";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import type { RosVorRow } from "@shared/league/types/season";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export const Route = createFileRoute("/league/$leagueId/players")({
  component: PlayersPage,
});

interface NflState {
  season: string;
  week: string;
  seasonType: "pre" | "regular" | "post";
}


// Starting estimate for a glass player row (~64px) + the gap below it
// (CARD_GAP) - the virtualizer then measures each rendered row (measureElement),
// so a long name or larger text size never knocks the offsets out of line.
const PLAYER_ROW_ESTIMATE = 76;

// "rank" is each view's own VOR ranking (weekRank/rosRank) - the default.
// "actual"/"projected"/"usage" map to a different raw stat per view (see
// SORT_VALUES), so a choice carries over sensibly when switching views.
// Week usage is the actual score once his game is final, else the
// projected one.
type SortKey = "rank" | "actual" | "projected" | "usage";
type View = "week" | "ros";

type SortValue = (row: RosVorRow) => number | undefined;

const SORT_VALUES: Record<View, Record<Exclude<SortKey, "rank">, SortValue>> = {
  week: {
    actual: (row) => row.weekPoints,
    projected: (row) => row.weekPpg,
    usage: (row) => row.weekUsageActual ?? row.weekUsage ?? undefined,
  },
  ros: {
    actual: (row) => row.actualPpg,
    projected: (row) => row.rosPpg,
    usage: (row) => row.seasonUsage ?? undefined,
  },
};

const SORT_LABELS: Record<View, Record<Exclude<SortKey, "rank">, string>> = {
  week: { actual: "Actual", projected: "Proj", usage: "Usage" },
  ros: { actual: "PPG", projected: "ROS PPG", usage: "Usage" },
};

// Overall + positional ranks for a stat sort, so the rank chip and the
// position badge ("RB12") always describe the order the list is actually
// in - the backend's rosRank/positionRank are rosVOR ranks and would read
// out of order once the list is sorted by something else. Computed over
// the full board (not the position-filtered subset), matching how the
// backend's own ranks are global. Ties break on the view's own rank so the
// order is stable; a player with no value (no weekPoints yet, no usage
// score for K/DST) sorts as 0.
function rankByMetric(
  rows: RosVorRow[],
  valueOf: SortValue,
  tieBreak: (row: RosVorRow) => number,
): Map<number, { overall: number; position: number }> {
  const sorted = [...rows].sort(
    (a, b) => (valueOf(b) ?? 0) - (valueOf(a) ?? 0) || tieBreak(a) - tieBreak(b),
  );
  const positionCounts = new Map<RosVorRow["position"], number>();
  const ranks = new Map<number, { overall: number; position: number }>();
  sorted.forEach((row, index) => {
    const position = (positionCounts.get(row.position) ?? 0) + 1;
    positionCounts.set(row.position, position);
    ranks.set(row.fpid, { overall: index + 1, position });
  });
  return ranks;
}

// What a row shows on the right: big = what's happened, small = the
// projection. Usage scores use the plain number font - the dot-matrix one
// is only for points actually scored (and game clocks).
function rowNumbers(
  row: RosVorRow,
  isWeekMode: boolean,
  showUsage: boolean,
): { actual: string; actualIsScore: boolean; projection: string } {
  if (showUsage) {
    if (isWeekMode) {
      return {
        actual: row.weekUsageActual !== undefined ? String(row.weekUsageActual) : "",
        actualIsScore: false,
        projection: row.weekUsage !== null ? `Proj ${row.weekUsage}` : "",
      };
    }
    return {
      actual: row.seasonUsage !== null ? `Avg. ${Math.round(row.seasonUsage)}` : "",
      actualIsScore: false,
      projection: row.seasonUsage !== null ? "Usage" : "",
    };
  }
  return {
    actual: isWeekMode
      ? row.weekPoints !== undefined
        ? row.weekPoints.toFixed(2)
        : ""
      : `${row.actualPpg.toFixed(1)} PPG`,
    // Dot-matrix only for points actually scored this week - season PPG is
    // an average, so it stays plain and labeled.
    actualIsScore: isWeekMode,
    projection: isWeekMode ? `Proj ${row.weekPpg.toFixed(1)}` : `ROS ${row.rosPpg.toFixed(1)}`,
  };
}

// Every rosterable player in the league (rostered or free agent), ranked by
// rosVOR - the full board convex/rosVor.ts computes, not just the free
// agents the Free Agents tab shows. Windowed against the page's own scroll
// (useWindowVirtualizer) rather than a nested scrolling box, matching how
// every other infinileague page scrolls - only cards actually in the
// viewport are ever mounted, so this stays smooth even at 800+ players.
function PlayersPage() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const { isAuthenticated } = useConvexAuth();

  const nflState: NflState | null | undefined = useQuery(
    api.nflState.getNflState,
    isAuthenticated ? {} : "skip",
  );

  const rookieFpids = useQuery(
    api.players.getRookieFpids,
    isAuthenticated ? {} : "skip",
  );
  const rookieFpidSet = new Set(rookieFpids ?? []);

  // Own-roster highlight (GlassPlayerRow's saddlebrown rank chip). Same
  // getStandings->isSelf pattern route.tsx/freeAgents.tsx/trade.tsx already
  // use to find "my team" in this league - matched by team name rather than
  // passing teamId to the board, so this page reads the exact same board
  // subscription as every other page and the player popover.
  const standings = useQuery(
    api.infinileague.season.standings.getStandings,
    isAuthenticated ? { seasonId } : "skip",
  );
  const selfTeamName = standings?.find((row) => row.isSelf)?.name;

  const boardRows: RosVorRow[] | undefined = useQuery(
    api.rosVor.getRosVorBoard,
    isAuthenticated && nflState ? { seasonId, week: nflState.week } : "skip",
  );

  // This week's actual points, live during games (see convex/rosVor.ts's
  // getWeekPoints) - its own query rather than a board field so live
  // updates only re-run this small query, not the whole board. Fetched in
  // both views so switching to This Week doesn't flash empty.
  const weekPoints = useQuery(
    api.rosVor.getWeekPoints,
    isAuthenticated && nflState ? { seasonId, week: nflState.week } : "skip",
  );
  // This week's actual usage scores, for players whose game is final -
  // same fetch-in-both-views reasoning as weekPoints.
  const weekUsage = useQuery(
    api.infinileague.season.usage.getWeekUsage,
    isAuthenticated && nflState ? { seasonId, week: nflState.week } : "skip",
  );
  const rows = useMemo(() => {
    if (!boardRows) return undefined;
    const pointsByFpid = new Map((weekPoints ?? []).map((entry) => [entry.fpid, entry.points]));
    const usageByFpid = new Map((weekUsage ?? []).map((entry) => [entry.fpid, entry.usage]));
    return boardRows.map((row) => {
      const points = pointsByFpid.get(row.fpid);
      const usage = usageByFpid.get(row.fpid);
      if (points === undefined && usage === undefined) return row;
      return {
        ...row,
        ...(points !== undefined ? { weekPoints: points } : {}),
        ...(usage !== undefined ? { weekUsageActual: usage } : {}),
      };
    });
  }, [boardRows, weekPoints, weekUsage]);

  const leaguePositions = useLeaguePositions(leagueId);
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([...ALL_POSITIONS]);
  // Defaults to "ros" - matches the board's own default sort
  // (getRosVorBoard orders by rosRank) so switching to this tab shows the
  // same ranking it always has unless the viewer opts into "This Week."
  const [metric, setMetric] = useState<View>("ros");
  const isWeekMode = metric === "week";
  const [sortKey, setSortKey] = useState<SortKey>("rank");
  const [show, setShow] = useState<"all" | "freeAgents">("all");

  // Memoized since the window virtualizer re-renders this component on
  // every scroll frame - no need to re-rank 800+ players each time.
  const metricRanks = useMemo(() => {
    if (!rows || sortKey === "rank") return null;
    return rankByMetric(rows, SORT_VALUES[metric][sortKey], (row) =>
      isWeekMode ? row.weekRank : row.rosRank,
    );
  }, [rows, sortKey, metric, isWeekMode]);

  const filteredRows = (rows ?? [])
    .filter(
      (row) =>
        leaguePositions.includes(row.position) && selectedPositions.includes(row.position),
    )
    .filter((row) => show === "all" || row.rosteredByTeamName === null)
    .sort((a, b) => {
      if (metricRanks) {
        return (metricRanks.get(a.fpid)?.overall ?? 0) - (metricRanks.get(b.fpid)?.overall ?? 0);
      }
      return isWeekMode ? a.weekRank - b.weekRank : a.rosRank - b.rosRank;
    });

  const listRef = useRef<HTMLDivElement>(null);
  // The row whose long-press detail card is open stays mounted even once
  // it scrolls out of the virtualizer's window - unmounting it would close
  // the card mid-scroll.
  const [openFpid, setOpenFpid] = useState<number | null>(null);
  const openIndex = openFpid === null ? -1 : filteredRows.findIndex((row) => row.fpid === openFpid);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (openIndex < 0 || indexes.includes(openIndex)) return indexes;
      return [...indexes, openIndex].sort((a, b) => a - b);
    },
    [openIndex],
  );
  const virtualizer = useWindowVirtualizer({
    count: filteredRows.length,
    estimateSize: () => PLAYER_ROW_ESTIMATE,
    overscan: 10,
    scrollMargin: listRef.current?.offsetTop ?? 0,
    rangeExtractor,
  });

  if (nflState === undefined || rows === undefined) {
    return (
      <Stack gap="md">
        <Title order={3}>Players</Title>
        <span className={classes.skeletonBar} style={{ height: 42 }} />
        <Stack gap={CARD_GAP}>
          {Array.from({ length: 8 }, (_, index) => (
            <GlassRosterSkeletonCard key={index} />
          ))}
        </Stack>
      </Stack>
    );
  }

  if (nflState === null || nflState.seasonType !== "regular") {
    return (
      <Stack align="center" py="xl" gap={4}>
        <Text c="dimmed">Not currently in an NFL regular season week.</Text>
        <Text c="dimmed" size="sm">
          Player rankings will appear here once the season starts.
        </Text>
      </Stack>
    );
  }

  // getRosVorBoard only ever reads the cache convex/rosVor.ts's daily cron
  // writes - unlike FAAB, it has no live-compute fallback (recomputing the
  // full league-wide board on every reactive query re-run would be far more
  // expensive than FAAB's one-shot fallback). An empty board here almost
  // always means the cron hasn't run for this league/week yet, not that
  // there are genuinely zero players - worth saying so explicitly rather
  // than silently rendering an empty list.
  if (rows.length === 0) {
    return (
      <Stack align="center" py="xl" gap={4}>
        <Text c="dimmed">Player rankings haven&apos;t been computed for this week yet.</Text>
        <Text c="dimmed" size="sm">
          Check back after the next daily refresh.
        </Text>
      </Stack>
    );
  }

  return (
    <Stack gap="md">
      <Title order={3}>Players</Title>
      <GlassSegmented
        label="Ranking view"
        value={metric}
        onChange={setMetric}
        options={[
          { label: `Week ${nflState.week}`, value: "week" as const },
          { label: "Season", value: "ros" as const },
        ]}
      />
      <Group gap="sm" wrap="nowrap">
        <span className={classes.strengthLabel}>Sort</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <GlassSegmented
            compact
            label="Sort by"
            value={sortKey}
            onChange={setSortKey}
            options={[
              { label: "Rank", value: "rank" as const },
              { label: SORT_LABELS[metric].actual, value: "actual" as const },
              { label: SORT_LABELS[metric].projected, value: "projected" as const },
              { label: SORT_LABELS[metric].usage, value: "usage" as const },
            ]}
          />
        </div>
      </Group>
      <Group gap="sm" wrap="nowrap">
        <span className={classes.strengthLabel}>Show</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <GlassSegmented
            compact
            label="Show players"
            value={show}
            onChange={setShow}
            options={[
              { label: "All", value: "all" as const },
              { label: "Free Agents", value: "freeAgents" as const },
            ]}
          />
        </div>
      </Group>
      <GlassPositionFilter
        positions={leaguePositions}
        selected={selectedPositions}
        onChange={setSelectedPositions}
      />
      <div ref={listRef} style={{ position: "relative", height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = filteredRows[item.index];
          if (!row) return null;
          const sortRank = metricRanks?.get(row.fpid);
          const rank = sortRank
            ? sortRank.overall
            : isWeekMode
              ? row.weekRank
              : row.rosRank;
          const positionRank = sortRank
            ? sortRank.position
            : isWeekMode
              ? row.weekPositionRank
              : row.positionRank;
          return (
            <div
              key={row.fpid}
              data-index={item.index}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                paddingBottom: CARD_GAP,
                transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
              }}
            >
              {/* Big = what's happened (this week's points / season PPG,
                  or usage when sorted by it), small = the projection -
                  same split as the other glass cards. Nothing big for a
                  week they haven't played yet. */}
              <GlassPlayerRow
                onExpandedChange={(expanded) =>
                  setOpenFpid((current) => (expanded ? row.fpid : current === row.fpid ? null : current))
                }
                data={{
                  fpid: row.fpid,
                  rank,
                  name: row.name,
                  position: row.position,
                  positionRank,
                  team: row.team,
                  rosteredByTeamName: row.rosteredByTeamName,
                  isOnMyTeam:
                    selfTeamName !== undefined && row.rosteredByTeamName === selfTeamName,
                  isRookie: rookieFpidSet.has(row.fpid),
                  injury: row.injury,
                  ...rowNumbers(row, isWeekMode, sortKey === "usage"),
                }}
              />
            </div>
          );
        })}
      </div>
    </Stack>
  );
}
