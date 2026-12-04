import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import { getErrorMessage } from "@shared/errors";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { withCurrentPresetKind, type PlayoffFormat } from "@playoffRules/format";
import { isGameFinal, useNow, type WeekGame } from "@shared/league/lib/liveGames";
import { rowGameState } from "@shared/league/lib/matchupCardData";
import { isSideFinal } from "@shared/league/lib/matchupSummary";
import { useWeekLineups } from "../hooks/useWeekLineups";
import { platformFormat } from "./platformFormat";

export type SeasonData = FunctionReturnType<typeof api.infiniyoffs.season.getSeasonData> & {
  // Teams already final this week (every starter's game over): teamId ->
  // weeks past finalThroughWeek - so their games settle before the week
  // rolls over (see useDoneWeeks).
  doneWeeks?: Record<string, number[]>;
};
export type PlayoffRules = FunctionReturnType<typeof api.infiniyoffs.rules.getRules>;

// Live scores move every few minutes during games.
const RELOAD_MS = 2 * 60 * 1000;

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
// minutes for live scores.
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

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    // A background reload that fails (often just Safari waking from sleep
    // with its socket still reconnecting) keeps the last good data showing.
    const load = (isRefresh: boolean) =>
      getSeasonData({ seasonId })
        .then((result) => {
          if (!cancelled) {
            setData(result);
            setError(null);
          }
        })
        .catch((err) => {
          if (cancelled || isRefresh) return;
          setError(getErrorMessage(err, "Failed to load the league."));
        });
    setData(undefined);
    void load(false);
    // A finished sync changes rosters, names and projections.
    refreshIfStale({ seasonId })
      .then((ran) => {
        if (ran) void load(true);
      })
      .catch(() => {});
    const timer = setInterval(() => void load(true), RELOAD_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [seasonId, isAuthenticated, getSeasonData, refreshIfStale]);

  // The full-screen splash stays up through the league's first load, so it
  // lifts once onto a ready page instead of onto a spinner.
  useLoadingSplash((data === undefined || rules === undefined) && error === null);
  const doneWeeks = useDoneWeeks(seasonId, data, isAuthenticated);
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
  isAuthenticated: boolean,
): Record<string, number[]> | null {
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
  const anyOver = (weekGames ?? []).some((game) => isGameFinal(game, now));
  const { lineups } = useWeekLineups(seasonId, week, RELOAD_MS, anyOver);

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
