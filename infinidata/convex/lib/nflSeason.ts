// The NFL season year at `now`, which is not always the calendar year.
// January and February belong to the season that kicked off the September
// before: the playoffs and fantasy finals run past New Year's. The year moves
// on March 1 (midnight Eastern, always UTC-5 on that date), after the Super
// Bowl and around when Sleeper, ESPN and Yahoo open the next season.
// Mirrored in shared/nflSeason.ts for the apps; nflSeason.test.ts checks both.
const EASTERN_STANDARD_OFFSET_MS = 5 * 60 * 60 * 1000;
const ROLLOVER_MONTH = 2; // March, zero-based

export function nflSeasonYear(now: number): string {
  const eastern = new Date(now - EASTERN_STANDARD_OFFSET_MS);
  const year = eastern.getUTCFullYear();
  return String(eastern.getUTCMonth() < ROLLOVER_MONTH ? year - 1 : year);
}
