import type { LinkedSeason } from "@shared-core/useMyAuctionSeasons";

// Where one season sits in its league's history, from the season list the
// header already loads (useMyAuctionSeasons) - no extra query. isPast also
// covers a member whose team didn't carry over to the newer season. After a
// season rollover (story 114) last season is "past": its auction is off,
// but its Results stay readable.
export interface SeasonPlace {
  season: LinkedSeason | undefined;
  // A newer season of the same league exists.
  isPast: boolean;
  // The league's InfiniFaab season just before this one, if any (seasons
  // imported only as draft history don't count - they have no results).
  previous: LinkedSeason | undefined;
}

export function seasonPlace(
  seasons: readonly LinkedSeason[] | undefined,
  seasonId: string,
): SeasonPlace {
  const season = seasons?.find((s) => s._id === seasonId);
  if (!season || !seasons) return { season, isPast: false, previous: undefined };
  const sameLeague = seasons.filter((s) => s.leagueId === season.leagueId);
  const year = Number(season.year);
  const isPast =
    season.hasNewerSeason === true || sameLeague.some((s) => Number(s.year) > year);
  const previous = sameLeague
    .filter((s) => Number(s.year) < year && s.hasAuctionSettings === true)
    .reduce<LinkedSeason | undefined>(
      (best, s) => (best === undefined || Number(s.year) > Number(best.year) ? s : best),
      undefined,
    );
  return { season, isPast, previous };
}
