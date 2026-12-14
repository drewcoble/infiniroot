// How InfiniFaab's run times line up with the platform's own waiver timing
// (story 89). InfiniFaab only reads the platform: the commissioner applies
// each win by hand there, so every run needs time between InfiniFaab's
// close and the moment the platform lets the player go - after that, any
// manager can add the player as a free agent.
//
// Yahoo only for now (the launch league). Sleeper (After Game Waivers /
// daily processing) and ESPN (3 to 5 AM ET) come later.
//
// Every Yahoo timing fact below is a working assumption from story 84
// (comments 180 and 187) and the settings decision on story 85 (comment
// 186), not yet checked against a live league. Each one is a named
// constant so it can be corrected in one place once 84 is finished.

import { nextWeeklyOccurrence } from "./timezone";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// UNVERIFIED (story 84): under Yahoo's "Game Time - Tuesday" waiver rule,
// Yahoo runs its weekly waiver claims Tuesday at 11:59 PM Pacific
// (Wednesday 2:59 AM Eastern). Players still on waivers then become free
// agents.
export const YAHOO_WEEKLY_WAIVER_RUN = {
  weekday: 2, // Tuesday
  hour: 23,
  minute: 59,
  timeZone: "America/Los_Angeles",
} as const;

// UNVERIFIED (story 84 comment 187): InfiniFaab's recommended "Time Players
// Are On Waivers" (story 85's decision), and that it covers dropped players
// only. Assumes the league kept the recommended value.
export const YAHOO_DROP_WAIVER_DAYS = 2;

// UNVERIFIED (story 84 comment 187): a dropped player clears Yahoo waivers
// exactly YAHOO_DROP_WAIVER_DAYS after the drop, to the minute, not in an
// overnight batch. If Yahoo batches overnight, the real window is longer
// than this predicts, so the warnings err on the safe side.

// The least time the commissioner should have to apply a run's wins on the
// platform before the players clear there (story 89's "for example 2
// hours").
export const MIN_COMMISSIONER_WINDOW_MS = 2 * HOUR_MS;

// A weekly close more than this long before Yahoo's next weekly run really
// lands just after the previous one: the week's waiver players became free
// agents on Yahoo before InfiniFaab's results were in. Four days leaves
// every close from Saturday night to Tuesday night as "before the run".
export const MAX_WEEKLY_LEAD_MS = 4 * DAY_MS;

export type TimingPlatform = "yahoo";

// Which platform's timing applies to a season - null where InfiniFaab has
// no timing rules yet (Sleeper, ESPN, or no platform at all).
export function timingPlatformFor(season: {
  yahooLeagueKey?: string;
}): TimingPlatform | null {
  return season.yahooLeagueKey !== undefined ? "yahoo" : null;
}

// Yahoo's first weekly waiver run strictly after `after`.
export function nextYahooWeeklyRun(after: number): number {
  return nextWeeklyOccurrence(
    after,
    YAHOO_WEEKLY_WAIVER_RUN.weekday,
    YAHOO_WEEKLY_WAIVER_RUN.hour,
    YAHOO_WEEKLY_WAIVER_RUN.minute,
    YAHOO_WEEKLY_WAIVER_RUN.timeZone,
  );
}

// When a dropped player clears Yahoo waivers and becomes a free agent.
export function yahooDropClearsAt(droppedAt: number): number {
  return droppedAt + YAHOO_DROP_WAIVER_DAYS * DAY_MS;
}

export type WeeklyWindowStatus = "ok" | "tooShort" | "afterPlatformRun";

export interface WeeklyWindow {
  // InfiniFaab's weekly close, and Yahoo's next weekly waiver run after it.
  closesAt: number;
  platformRunAt: number;
  // The commissioner's window: platformRunAt - closesAt.
  windowMs: number;
  status: WeeklyWindowStatus;
}

// The commissioner's window after a weekly close.
export function weeklyCommissionerWindow(closesAt: number): WeeklyWindow {
  const platformRunAt = nextYahooWeeklyRun(closesAt);
  const windowMs = platformRunAt - closesAt;
  const status: WeeklyWindowStatus =
    windowMs > MAX_WEEKLY_LEAD_MS
      ? "afterPlatformRun"
      : windowMs < MIN_COMMISSIONER_WINDOW_MS
        ? "tooShort"
        : "ok";
  return { closesAt, platformRunAt, windowMs, status };
}

export type DailyWindowStatus = "ok" | "tooShort" | "clearsBeforeClose";

export interface DailyWindow {
  // The tightest case: a player dropped right at midnight (Eastern) on day
  // N, whose run closes on day N+dropDelayDays at the close time. Negative
  // when the player would clear Yahoo waivers before the run even closes.
  windowMs: number;
  status: DailyWindowStatus;
}

// The commissioner's window after a daily drop run, for the tightest drop
// of the day. Wall-clock arithmetic: a daylight-saving change between the
// drop and the close moves the real window by an hour, which this ignores.
export function dailyDropWindow(
  dropDelayDays: number,
  closeHour: number,
  closeMinute: number,
): DailyWindow {
  const closeAfterMidnight =
    dropDelayDays * DAY_MS + closeHour * HOUR_MS + closeMinute * MINUTE_MS;
  const windowMs = YAHOO_DROP_WAIVER_DAYS * DAY_MS - closeAfterMidnight;
  const status: DailyWindowStatus =
    windowMs <= 0
      ? "clearsBeforeClose"
      : windowMs < MIN_COMMISSIONER_WINDOW_MS
        ? "tooShort"
        : "ok";
  return { windowMs, status };
}

// When the commissioner has to finish applying one win on the platform
// (the player clears waivers there then). Undefined when InfiniFaab can't
// tell: no platform timing, a run with no known drop time (a carried-over
// failed win, whose waiver date the commissioner extended by hand, or a
// drop logged before drop times were kept), or a manual run.
// - weekly run (including drops pinned to it): Yahoo's next weekly waiver
//   run. Assumes "Game Time - Tuesday" keeps a dropped player whose game
//   kicked off on waivers until then (story 84 comment 187).
// - daily run: the drop time plus Yahoo's waiver days.
export function moveFinishBy(
  platform: TimingPlatform | null,
  cycle: { type?: string; closesAt: number },
  droppedAt: number | undefined,
  weeklyRunAt: number,
): number | undefined {
  if (platform !== "yahoo") return undefined;
  const type = cycle.type ?? "weekly";
  if (type === "weekly") return weeklyRunAt;
  if (type === "daily" && droppedAt !== undefined) return yahooDropClearsAt(droppedAt);
  return undefined;
}
