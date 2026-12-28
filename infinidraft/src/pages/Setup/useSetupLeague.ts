import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";

export type SetupSeason = FunctionReturnType<typeof api.leagues.listSeasons>[number];

export interface SetupLeague {
  season: SetupSeason;
  teams: Doc<"seasonTeams">[];
  // "Sleeper", "Yahoo", "ESPN", or null for a league set up by hand.
  provider: string | null;
  isStarted: boolean;
}

export function providerOf(
  season: Pick<SetupSeason, "sleeperLeagueId" | "yahooLeagueKey" | "espnLeagueId">,
): string | null {
  if (season.sleeperLeagueId) return "Sleeper";
  if (season.yahooLeagueKey) return "Yahoo";
  if (season.espnLeagueId) return "ESPN";
  return null;
}

// The league the setup flow is working on, or undefined while loading,
// or null when it isn't one of yours.
export function useSetupLeague(
  seasonId: Id<"seasons"> | undefined,
): SetupLeague | null | undefined {
  const seasons = useQuery(api.leagues.listSeasons, {});
  const teams = useQuery(
    api.infinidraft.draft.teams.listSeasonTeams,
    seasonId ? { seasonId } : "skip",
  );
  if (!seasonId) return null;
  if (seasons === undefined) return undefined;
  const season = seasons.find((s) => s._id === seasonId);
  if (!season) return null;
  if (teams === undefined) return undefined;
  return {
    season,
    teams: [...teams].sort((a, b) => a.order - b.order),
    provider: providerOf(season),
    isStarted: season.draftStatus !== "pre_draft",
  };
}

type SeasonFields = Pick<
  Doc<"seasons">,
  | "teamCount"
  | "salaryCap"
  | "scoring"
  | "teScoring"
  | "sixPointPassTds"
  | "rosterSlots"
  | "flexPositions"
  | "superflexPositions"
>;

// Saves some of the league's scoring/roster/budget fields through the same
// updateSeason mutation Settings uses, which takes the whole set.
export function useSaveSeasonFields() {
  const updateSeason = useMutation(api.leagues.updateSeason);
  return async (season: SetupSeason, changes: Partial<SeasonFields>) => {
    await updateSeason({
      id: season._id,
      name: season.name,
      teamCount: changes.teamCount ?? season.teamCount,
      salaryCap: changes.salaryCap ?? season.salaryCap,
      scoring: changes.scoring ?? season.scoring,
      teScoring: changes.teScoring ?? season.teScoring ?? "NONE",
      sixPointPassTds:
        changes.sixPointPassTds ?? season.sixPointPassTds ?? false,
      rosterSlots: changes.rosterSlots ?? season.rosterSlots,
      flexPositions: changes.flexPositions ?? season.flexPositions,
      superflexPositions: changes.superflexPositions ?? season.superflexPositions,
    });
  };
}
