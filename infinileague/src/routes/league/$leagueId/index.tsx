import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { Alert, Stack, Title } from "@mantine/core";
import { RefreshCw } from "lucide-react";
import { api } from "@infinidata/api";
import { StandingsList } from "../../../components/StandingsList";
import { PowerRankingsList } from "../../../components/PowerRankingsList";
import { ProjectedStandingsList } from "../../../components/ProjectedStandingsList";
import { EliminationWatchList } from "../../../components/EliminationWatchList";
import { PlayoffBracket } from "../../../components/PlayoffBracket";
import { GlassRosterSkeletonCard } from "../../../components/cards/GlassRosterCard";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { getErrorMessage } from "@shared/errors";
import { formatRelativeTime } from "../../../lib/relativeTime";
import { isAnyGameLive, useNow, type WeekGame } from "@shared/league/lib/liveGames";
import { LIVE_REFRESH_MS } from "@shared/league/lib/matchupSummary";
import { rankLive } from "../../../lib/eliminationWatch";
import type {
  EliminationWatchRow,
  LeaguePlayoffs,
  LinkedSeason,
  PowerRankingRow,
  ProjectedStandingsRow,
  StandingsRow,
  TeamPositionRanks,
} from "@shared/league/types/season";
import { ErrorMessage } from "@shared/league/components/ErrorMessage";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export const Route = createFileRoute("/league/$leagueId/")({
  component: LeaguePage,
});

// Roster data goes stale the moment a draft ends - waivers/trades happen
// continuously in-season, so this can't just trust whatever rosterPlayers
// last had (see infinidraft/INFINILEAGUE.md and this feature's plan doc).
// 15 minutes matches how infrequently rosterPlayers' own schema comment says
// it actually changes ("manually triggered... not high-frequency") without
// re-syncing on literally every page visit.
const ROSTER_STALE_MS = 15 * 60 * 1000;

interface RosterSyncStatusRow {
  teamId: string;
  syncedAt: number;
}

interface NflState {
  season: string;
  week: string;
}

function LeaguePage() {
  const { leagueId } = Route.useParams();
  // Route params are always plain strings - convexApi.ts's FunctionReference
  // types expect the branded Id<"seasons"> convex/values declares, same as
  // infinidraft's own route param (see infinidraft/src/routes/league/
  // $leagueId's usage) - a cast at this one boundary, not threaded through
  // as a real type guarantee.
  const seasonId = leagueId as Id<"seasons">;
  const { isAuthenticated } = useConvexAuth();

  // null = no manual pick yet, so the tab defaults to Elimination Watch for
  // a guillotine league (win/loss doesn't mean anything without head-to-
  // head games), Playoffs once they've started, or Standings otherwise -
  // see the tableView derivation below. Once the viewer picks a tab themselves, that choice sticks
  // regardless of which league format this turns out to be.
  const [manualTableView, setManualTableView] = useState<
    "standings" | "projected" | "playoffs" | "power" | "elimination" | null
  >(null);

  const seasonsList: LinkedSeason[] | undefined = useQuery(
    api.leagues.listLinkedSeasons,
    isAuthenticated ? {} : "skip",
  );
  const season = seasonsList?.find((s) => s._id === leagueId);
  const isGuillotine = season?.leagueType === "guillotine";

  // The league's playoff picture - fetched once per league visit, since
  // whether the playoffs have started picks the default view.
  const getPlayoffs = useAction(api.infinileague.season.playoffs.getPlayoffs);
  const [playoffs, setPlayoffs] = useState<LeaguePlayoffs | undefined>(undefined);
  const [playoffsError, setPlayoffsError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated || season === undefined || isGuillotine) return;
    setPlayoffs(undefined);
    setPlayoffsError(null);
    getPlayoffs({ seasonId })
      .then(setPlayoffs)
      .catch((err) => setPlayoffsError(getErrorMessage(err, "Failed to load playoffs.")));
    // Same dep convention as the getPowerRankings effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, season === undefined, isGuillotine]);

  // Before the bracket is set: seed it from today's standings or the
  // projected final ones.
  const [bracketSeeding, setBracketSeeding] = useState<"current" | "projected">("current");
  // rows = the projected standings it was seeded from, so a refresh of
  // those reseeds it.
  const [projectedPlayoffs, setProjectedPlayoffs] = useState<
    | { leagueId: string; rows: ProjectedStandingsRow[]; data?: LeaguePlayoffs; error?: string }
    | undefined
  >(undefined);

  const tableView =
    manualTableView ??
    (isGuillotine
      ? "elimination"
      : playoffs && playoffs.phase !== "regular"
        ? "playoffs"
        : "standings");

  const syncStatus: RosterSyncStatusRow[] | undefined = useQuery(
    api.infinileague.season.rosterPlayers.getRosterSyncStatus,
    isAuthenticated ? { seasonId } : "skip",
  );
  const standings: StandingsRow[] | undefined = useQuery(
    api.infinileague.season.standings.getStandings,
    isAuthenticated ? { seasonId } : "skip",
  );
  const syncSleeperRoster = useAction(api.sleeper.league.syncLeagueRoster);
  const syncYahooRoster = useAction(
    api.infinidraft.yahoo.league.syncYahooLeagueRoster,
  );
  const syncEspnRoster = useAction(api.espn.league.syncEspnLeagueRoster);

  // Bumped by each successful runSync below - power rankings, position
  // ranks and projected standings all read rosters and records, so each
  // refetches once a sync finishes.
  const [syncCount, setSyncCount] = useState(0);

  const getPowerRankings = useAction(
    api.infinileague.season.powerRankings.getPowerRankings,
  );
  const [powerRankings, setPowerRankings] = useState<
    PowerRankingRow[] | undefined
  >(undefined);
  const [powerRankingsError, setPowerRankingsError] = useState<string | null>(
    null,
  );

  // A post-sync refresh keeps the current rows up until the new ones land.
  const powerRankingsLeagueRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    if (powerRankingsLeagueRef.current !== leagueId) setPowerRankings(undefined);
    powerRankingsLeagueRef.current = leagueId;
    setPowerRankingsError(null);
    getPowerRankings({ seasonId })
      .then((rows) => {
        if (!cancelled) setPowerRankings(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setPowerRankingsError(getErrorMessage(err, "Failed to load power rankings."));
        }
      });
    return () => {
      cancelled = true;
    };
    // Refetch whenever the league switches or a sync finishes - deliberately
    // excludes getPowerRankings/seasonId itself (derived from leagueId) from
    // deps, same convention as the auto-sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, syncCount]);

  // Projected final standings - fetched the first time its tab opens for a
  // league (it gathers every team's rest-of-season lineups plus the
  // provider's schedule), then kept until a roster sync finishes - a fetch
  // made mid-sync can read some teams' new records and others' old ones.
  const getProjectedStandings = useAction(
    api.infinileague.season.projectedStandings.getProjectedStandings,
  );
  const [projectedStandings, setProjectedStandings] = useState<
    ProjectedStandingsRow[] | undefined
  >(undefined);
  const [projectedStandingsError, setProjectedStandingsError] = useState<
    string | null
  >(null);
  const projectedLoadedRef = useRef<string | null>(null);

  // Also wanted by the playoff bracket's projected seeding.
  const wantsProjected =
    tableView === "projected" || (tableView === "playoffs" && bracketSeeding === "projected");

  useEffect(() => {
    if (!isAuthenticated || !wantsProjected) return;
    const key = `${leagueId}:${syncCount}`;
    if (projectedLoadedRef.current === key) return;
    // A post-sync refresh keeps the current rows up until the new ones land.
    const isRefresh = projectedLoadedRef.current?.startsWith(`${leagueId}:`) === true;
    projectedLoadedRef.current = key;
    if (!isRefresh) setProjectedStandings(undefined);
    setProjectedStandingsError(null);
    getProjectedStandings({ seasonId })
      .then((rows) => {
        if (projectedLoadedRef.current === key) setProjectedStandings(rows);
      })
      .catch((err) => {
        if (projectedLoadedRef.current !== key) return;
        setProjectedStandingsError(getErrorMessage(err, "Failed to load projected standings."));
      });
    // Same dep convention as the getPowerRankings effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, wantsProjected, syncCount]);

  // The bracket seeded by projected final standings, once they're in.
  useEffect(() => {
    if (!isAuthenticated || !wantsProjected || tableView !== "playoffs") return;
    if (!projectedStandings || projectedPlayoffs?.rows === projectedStandings) return;
    const rows = projectedStandings;
    // Reseeding after a refresh keeps the current bracket up meanwhile.
    const previous = projectedPlayoffs?.leagueId === leagueId ? projectedPlayoffs.data : undefined;
    setProjectedPlayoffs({ leagueId, rows, ...(previous ? { data: previous } : {}) });
    const projectedOrder = rows.map((row) => row.teamId as Id<"seasonTeams">);
    getPlayoffs({ seasonId, projectedOrder })
      .then((data) =>
        setProjectedPlayoffs((current) =>
          current?.rows === rows ? { leagueId, rows, data } : current,
        ),
      )
      .catch((err) =>
        setProjectedPlayoffs((current) =>
          current?.rows === rows
            ? { leagueId, rows, error: getErrorMessage(err, "Failed to load playoffs.") }
            : current,
        ),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, wantsProjected, tableView, projectedStandings]);

  const getEliminationWatch = useAction(
    api.infinileague.season.eliminationWatch.getEliminationWatch,
  );
  const [eliminationWatch, setEliminationWatch] = useState<
    EliminationWatchRow[] | undefined
  >(undefined);
  const [eliminationWatchError, setEliminationWatchError] = useState<
    string | null
  >(null);

  useEffect(() => {
    if (!isAuthenticated || !isGuillotine) return;
    setEliminationWatch(undefined);
    setEliminationWatchError(null);
    getEliminationWatch({ seasonId })
      .then(setEliminationWatch)
      .catch((err) =>
        setEliminationWatchError(
          getErrorMessage(err, "Failed to load elimination watch."),
        ),
      );
    // Same dep convention as the getPowerRankings effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, isGuillotine]);

  // This week's slate with live game status - drives Elimination Watch's
  // live projections (see lib/eliminationWatch.ts) and, while any game is
  // being played, a periodic re-fetch so lineups and points so far keep up.
  // Guillotine only - the other views don't change during games.
  const nflState: NflState | null | undefined = useQuery(
    api.nflState.getNflState,
    isAuthenticated && isGuillotine ? {} : "skip",
  );
  // Same pre-season clamp as gatherPowerRankingsInputs' current week.
  const currentWeek = nflState ? String(Math.max(Number(nflState.week), 1)) : null;
  const weekGames: WeekGame[] | undefined = useQuery(
    api.sleeper.livePoints.getWeekGames,
    nflState && currentWeek ? { season: nflState.season, week: currentWeek } : "skip",
  );
  const now = useNow(60 * 1000);
  const anyGameLive = isGuillotine && isAnyGameLive(weekGames, now);

  useEffect(() => {
    if (!isAuthenticated || !anyGameLive) return;
    let cancelled = false;
    // A failed refresh keeps the last rows on screen rather than an error.
    const id = setInterval(() => {
      getEliminationWatch({ seasonId })
        .then((rows) => {
          if (!cancelled) setEliminationWatch(rows);
        })
        .catch(() => {});
    }, LIVE_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, anyGameLive]);

  const liveEliminationWatch = useMemo(
    () => eliminationWatch && rankLive(eliminationWatch, weekGames, now),
    [eliminationWatch, weekGames, now],
  );

  // Backs every team card's long-press popover radar chart (see
  // GlassTeamCard) - fetched once per league visit rather than per popover,
  // since ranking any one team's positions needs every team's roster
  // gathered anyway (see getTeamPositionRanks).
  const getTeamPositionRanks = useAction(
    api.infinileague.season.powerRankings.getTeamPositionRanks,
  );
  const [positionRanks, setPositionRanks] = useState<
    TeamPositionRanks[] | undefined
  >(undefined);
  const [positionRanksError, setPositionRanksError] = useState<string | null>(
    null,
  );

  // Same post-sync refresh as power rankings above.
  const positionRanksLeagueRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    if (positionRanksLeagueRef.current !== leagueId) setPositionRanks(undefined);
    positionRanksLeagueRef.current = leagueId;
    setPositionRanksError(null);
    getTeamPositionRanks({ seasonId })
      .then((rows) => {
        if (!cancelled) setPositionRanks(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setPositionRanksError(getErrorMessage(err, "Failed to load position rankings."));
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, isAuthenticated, syncCount]);
  const positionRanksByTeam = new Map(
    (positionRanks ?? []).map((row) => [row.teamId, row]),
  );

  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  // Guards the auto-sync effect below to firing at most once per mount/
  // league-switch, rather than once per re-render while syncStatus is still
  // undefined (loading).
  const autoSyncedRef = useRef<string | null>(null);

  const lastSyncedAt =
    syncStatus && syncStatus.length > 0
      ? Math.max(...syncStatus.map((row) => row.syncedAt))
      : undefined;
  const isStale =
    lastSyncedAt === undefined || Date.now() - lastSyncedAt > ROSTER_STALE_MS;

  const runSync = async () => {
    if (!season) return; // not loaded yet - nothing to branch on
    setSyncing(true);
    setSyncError(null);
    try {
      if (season.yahooLeagueKey) {
        await syncYahooRoster({ seasonId });
      } else if (season.espnLeagueId) {
        await syncEspnRoster({ seasonId });
      } else {
        await syncSleeperRoster({ seasonId });
      }
      setSyncCount((count) => count + 1);
    } catch (err) {
      setSyncError(getErrorMessage(err, "Failed to sync roster."));
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (syncStatus === undefined) return; // still loading
    if (season === undefined) return; // still loading - runSync needs it to pick a provider
    if (autoSyncedRef.current === leagueId) return; // already tried this visit
    if (!isStale) return;
    autoSyncedRef.current = leagueId;
    void runSync();
    // Deliberately excludes isStale/runSync from deps - this should fire at
    // most once per (leagueId, syncStatus-has-loaded) transition, not every
    // time isStale's underlying Date.now() comparison would flip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId, syncStatus, season]);

  if (season === undefined) {
    return (
      <Stack gap="md">
        <span className={classes.skeletonBar} style={{ width: "55%", height: 22 }} />
        <span className={classes.skeletonBar} style={{ height: 42 }} />
        <Stack gap={CARD_GAP}>
          {Array.from({ length: 8 }, (_, index) => (
            <GlassRosterSkeletonCard key={index} />
          ))}
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack gap="md">
      {/* League name in the same title style as the other tabs, with the
          roster sync's status quietly under it and the sync itself as a
          round glass button - a status line rather than a toolbar. */}
      <div className={classes.pageHeader}>
        <div style={{ minWidth: 0 }}>
          <Title order={3}>{season.name}</Title>
          <div className={classes.pageHeaderStatus} aria-live="polite">
            {syncing
              ? "Syncing rosters…"
              : lastSyncedAt !== undefined
                ? `Synced ${formatRelativeTime(lastSyncedAt)}`
                : "Rosters haven't synced yet"}
          </div>
        </div>
        <button
          type="button"
          className={classes.glassIconButton}
          onClick={() => void runSync()}
          disabled={syncing}
          aria-label={syncing ? "Syncing rosters" : "Sync rosters now"}
        >
          <RefreshCw size={16} strokeWidth={2.5} className={syncing ? classes.spinning : undefined} />
        </button>
      </div>
      {syncError && (
        <Alert color="red" withCloseButton onClose={() => setSyncError(null)}>
          <ErrorMessage message={syncError} />
        </Alert>
      )}
      {positionRanksError && (
        <Alert
          color="red"
          withCloseButton
          onClose={() => setPositionRanksError(null)}
        >
          <ErrorMessage message={positionRanksError} />
        </Alert>
      )}
      <GlassSegmented
        label="League view"
        value={tableView}
        onChange={setManualTableView}
        options={[
          // Standings' win/loss record (current or projected) doesn't mean
          // anything in a guillotine league (no head-to-head games) -
          // swapped for Elimination Watch instead. Power rankings is
          // unaffected either way.
          ...(isGuillotine
            ? [{ label: "Elimination Watch", value: "elimination" as const }]
            : [
                { label: "Standings", value: "standings" as const },
                { label: "Projected", value: "projected" as const },
                ...(playoffs?.hasPlayoffs === false
                  ? []
                  : [{ label: "Playoffs", value: "playoffs" as const }]),
              ]),
          { label: "Power rankings", value: "power" as const },
        ]}
      />
      {tableView === "elimination" ? (
        <>
          {eliminationWatchError && (
            <Alert
              color="red"
              withCloseButton
              onClose={() => setEliminationWatchError(null)}
            >
              <ErrorMessage message={eliminationWatchError} />
            </Alert>
          )}
          <EliminationWatchList
            leagueId={leagueId}
            rows={liveEliminationWatch}
            positionRanksByTeam={positionRanksByTeam}
          />
        </>
      ) : tableView === "projected" ? (
        <>
          {projectedStandingsError && (
            <Alert
              color="red"
              withCloseButton
              onClose={() => setProjectedStandingsError(null)}
            >
              <ErrorMessage message={projectedStandingsError} />
            </Alert>
          )}
          {!projectedStandingsError && (
            <ProjectedStandingsList
              leagueId={leagueId}
              rows={projectedStandings}
              positionRanksByTeam={positionRanksByTeam}
            />
          )}
        </>
      ) : tableView === "playoffs" ? (
        (() => {
          // Seeding only means anything before the bracket is set.
          const seedable = playoffs?.hasPlayoffs === true && playoffs.phase === "regular";
          const projected = seedable && bracketSeeding === "projected";
          const projectedForLeague =
            projectedPlayoffs?.leagueId === leagueId ? projectedPlayoffs : undefined;
          const shown = projected ? projectedForLeague?.data : playoffs;
          const error = projected
            ? (projectedStandingsError ?? projectedForLeague?.error)
            : playoffsError;
          return (
            <>
              {seedable && (
                <GlassSegmented
                  compact
                  label="Bracket seeding"
                  value={bracketSeeding}
                  onChange={setBracketSeeding}
                  options={[
                    { label: "Today", value: "current" },
                    { label: "Projected", value: "projected" },
                  ]}
                />
              )}
              {error ? (
                <Alert color="red"><ErrorMessage message={error} /></Alert>
              ) : shown === undefined || standings === undefined ? (
                <Stack gap={CARD_GAP}>
                  {Array.from({ length: 6 }, (_, index) => (
                    <GlassRosterSkeletonCard key={index} />
                  ))}
                </Stack>
              ) : (
                <PlayoffBracket playoffs={shown} standings={standings} />
              )}
            </>
          );
        })()
      ) : tableView === "standings" ? (
        standings === undefined ? (
          <Stack gap={CARD_GAP}>
            {Array.from({ length: 8 }, (_, index) => (
              <GlassRosterSkeletonCard key={index} />
            ))}
          </Stack>
        ) : (
          <StandingsList
            leagueId={leagueId}
            rows={standings}
            positionRanksByTeam={positionRanksByTeam}
          />
        )
      ) : (
        <>
          {powerRankingsError && (
            <Alert
              color="red"
              withCloseButton
              onClose={() => setPowerRankingsError(null)}
            >
              <ErrorMessage message={powerRankingsError} />
            </Alert>
          )}
          <PowerRankingsList
            leagueId={leagueId}
            rows={powerRankings}
            positionRanksByTeam={positionRanksByTeam}
          />
        </>
      )}
    </Stack>
  );
}
