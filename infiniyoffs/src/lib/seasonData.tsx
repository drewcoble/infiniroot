import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import { getErrorMessage } from "@shared/errors";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { withCurrentPresetKind, type PlayoffFormat } from "@playoffRules/format";
import { isAnyGameLive, isGameFinal, useNow, type WeekGame } from "@shared/league/lib/liveGames";
import { rowGameState } from "@shared/league/lib/matchupCardData";
import { isSideFinal, LIVE_REFRESH_MS } from "@shared/league/lib/matchupSummary";
import { useWeekLineups } from "../hooks/useWeekLineups";
import { platformFormat } from "./platformFormat";

export type SeasonData = FunctionReturnType<typeof api.infiniyoffs.season.getSeasonData> & {
  // Teams already final this week (every starter's game over): teamId ->
  // weeks past finalThroughWeek - so their games settle before the week
  // rolls over (see useDoneWeeks).
  doneWeeks?: Record<string, number[]>;
};
export type PlayoffRules = FunctionReturnType<typeof api.infiniyoffs.rules.getRules>;

interface SeasonDataValue {
  data: SeasonData | undefined;
  error: string | null;
  rules: PlayoffRules | undefined;
  // The commissioner's format, else one built from the platform's own
  // playoffs. Null for a league with no playoffs at all.
  format: PlayoffFormat | null | undefined;
  isCustom: boolean;
}

const SeasonDataContext = createContext<SeasonDataValue>({
  data: undefined,
  error: null,
  rules: undefined,
  format: undefined,
  isCustom: false,
});

// Loads the league's season data once per league visit for every tab -
// syncing rosters first if they're stale - and reloads it every couple of
// minutes while NFL games are live.
export function SeasonDataProvider({
  seasonId,
  children,
}: {
  seasonId: Id<"seasons">;
  children: ReactNode;
}) {
  const { isAuthenticated } = useConvexAuth();
  const getSeasonData = useAction(api.infiniyoffs.season.getSeasonData);
  const refreshIfStale = useAction(api.infiniyoffs.refresh.refreshIfStale);
  const rules = useQuery(api.infiniyoffs.rules.getRules, isAuthenticated ? { seasonId } : "skip");
  const [data, setData] = useState<SeasonData | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  // Bumped to reload in the background, keeping the current data up.
  const [reloads, setReloads] = useState(0);
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    loadedRef.current = false;
    setData(undefined);
    getSeasonData({ seasonId })
      .then((result) => {
        if (cancelled) return;
        loadedRef.current = true;
        setData(result);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Failed to load the league."));
      });
    // A finished sync changes rosters, names and projections.
    refreshIfStale({ seasonId })
      .then((ran) => {
        if (ran && !cancelled) setReloads((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [seasonId, isAuthenticated, getSeasonData, refreshIfStale]);

  // A background reload that fails (often just Safari waking from sleep
  // with its socket still reconnecting) keeps the last good data showing.
  useEffect(() => {
    if (reloads === 0 || !loadedRef.current) return;
    let cancelled = false;
    getSeasonData({ seasonId })
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setError(null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloads, seasonId, getSeasonData]);

  const nflState = useQuery(api.nflState.getNflState, isAuthenticated ? {} : "skip");
  const week =
    data && data.currentWeek > data.finalThroughWeek && data.currentWeek <= 18
      ? String(data.currentWeek)
      : null;
  const weekGames: WeekGame[] | undefined = useQuery(
    api.sleeper.livePoints.getWeekGames,
    isAuthenticated && nflState && week ? { season: nflState.season, week } : "skip",
  );
  const now = useNow(60 * 1000);
  const anyGameLive = isAnyGameLive(weekGames, now);
  const wasLive = useRef(false);

  useEffect(() => {
    // One last reload once the final game ends picks up its final score.
    if (!anyGameLive) {
      if (wasLive.current) setReloads((n) => n + 1);
      wasLive.current = false;
      return;
    }
    wasLive.current = true;
    const timer = setInterval(() => setReloads((n) => n + 1), LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [anyGameLive]);

  // The full-screen splash stays up through the league's first load, so it
  // lifts once onto a ready page instead of onto a spinner.
  useLoadingSplash((data === undefined || rules === undefined) && error === null);
  const doneWeeks = useDoneWeeks(seasonId, data, week, weekGames, now, anyGameLive);
  const withDone = useMemo(
    () => (data && doneWeeks ? { ...data, doneWeeks } : data),
    [data, doneWeeks],
  );
  const saved = (rules?.format ?? null) as PlayoffFormat | null;
  const custom = saved && withCurrentPresetKind(saved);
  const format =
    rules === undefined || withDone === undefined
      ? undefined
      : (custom ?? platformFormat(withDone));

  return (
    <SeasonDataContext.Provider
      value={{ data: withDone, error, rules, format, isCustom: custom !== null }}
    >
      {children}
    </SeasonDataContext.Provider>
  );
}

export function useSeasonData(): SeasonDataValue {
  return useContext(SeasonDataContext);
}

// This week's teams whose every starter has played - the Matchup tab's
// "Final" for their side, from their lineups and the NFL games' status,
// refreshed with the league's data once any game this week is over. Null
// while there's nothing to add.
function useDoneWeeks(
  seasonId: Id<"seasons">,
  data: SeasonData | undefined,
  week: string | null,
  weekGames: WeekGame[] | undefined,
  now: number,
  anyGameLive: boolean,
): Record<string, number[]> | null {
  const anyOver = (weekGames ?? []).some((game) => isGameFinal(game, now));
  const { lineups } = useWeekLineups(
    seasonId,
    week,
    anyGameLive ? LIVE_REFRESH_MS : null,
    anyOver,
  );

  return useMemo(() => {
    if (!data || !week || !weekGames || !lineups) return null;
    const gameOf = new Map(weekGames.map((game) => [game.team, game]));
    const done: Record<string, number[]> = {};
    for (const team of data.teams) {
      if (data.points[team.teamId]?.[Number(week)] === undefined) continue;
      // The Matchup tab's own "Final" (no starter live or still to play),
      // so a game settles here exactly when its header says Final.
      const rows = lineups.get(team.teamId);
      if (rows && isSideFinal(rows, (row) => rowGameState(row, gameOf, now))) {
        done[team.teamId] = [Number(week)];
      }
    }
    return done;
  }, [data, week, weekGames, lineups, now]);
}
