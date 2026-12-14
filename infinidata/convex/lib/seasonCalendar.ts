// When InfiniFaab's runs start and stop across a season (story 120): the
// day bidding opens (after the platform's draft), the day it stops (end of
// the regular season, end of the playoffs, or a date the commissioner
// picks), a commissioner pause, and whether teams out of the playoffs can
// still bid. Pure functions only - the settings live on faAuctionSettings
// (schema.ts), and cycles.ts / drops.ts / bids.ts ask these helpers before
// starting a run or taking a bid.

import { dailyRunAfterDays, zonedTimeToUtc } from "./timezone";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const CALENDAR_TIME_ZONE = "America/New_York";

// Used when the platform's settings can't be read: Yahoo's defaults
// (playoffs in weeks 15 to 17).
export const DEFAULT_REGULAR_SEASON_END_WEEK = 14;
export const DEFAULT_LAST_WEEK = 17;

// The suggested opening: the morning after the platform's draft, so the
// draft results and the full waiver pool are in before anyone bids.
export const SUGGESTED_OPEN_HOUR = 9;

// A first weekly run shorter than this after bidding opens is flagged in
// Settings (the run itself is not moved: on Yahoo, undrafted players leave
// waivers at Yahoo's own weekly run).
export const SHORT_FIRST_RUN_MS = DAY_MS;

// An NFL week is over once its Monday night game is: 3 AM ET Tuesday.
const WEEK_END_HOUR = 3;

export type BiddingStopKind = "regularSeason" | "playoffs" | "date";

export interface CalendarSettings {
  biddingOpensAt?: number;
  biddingStopsAt?: number;
  runsPaused?: boolean;
  eliminatedTeamsCanBid?: boolean;
  eliminatedTeamIds?: string[];
}

export type CalendarPhase = "beforeOpen" | "open" | "paused" | "ended";

export function calendarPhase(settings: CalendarSettings, now: number): CalendarPhase {
  if (settings.biddingStopsAt !== undefined && now >= settings.biddingStopsAt) return "ended";
  if (settings.biddingOpensAt !== undefined && now < settings.biddingOpensAt) return "beforeOpen";
  if (settings.runsPaused) return "paused";
  return "open";
}

// Whether a new run closing at `closesAt` may start now: bidding is open,
// not paused, and the run closes by the stop. A run that would close after
// the stop is never started (not shortened).
export function canStartRun(settings: CalendarSettings, now: number, closesAt: number): boolean {
  if (calendarPhase(settings, now) !== "open") return false;
  return settings.biddingStopsAt === undefined || closesAt <= settings.biddingStopsAt;
}

// Where an open run's close has to move so it finishes by the stop: the
// stop itself, or now if the stop has passed. Null when it already closes
// in time (or there's no stop).
export function closeCappedToStop(
  settings: CalendarSettings,
  closesAt: number,
  now: number,
): number | null {
  const stop = settings.biddingStopsAt;
  if (stop === undefined || closesAt <= stop) return null;
  return Math.max(stop, now);
}

// Whether a team may place or raise a bid: always, unless the league keeps
// teams out of the playoffs from bidding and this team is one of them.
export function teamMayBid(settings: CalendarSettings, teamId: string): boolean {
  if (settings.eliminatedTeamsCanBid !== false) return true;
  return !(settings.eliminatedTeamIds ?? []).includes(teamId);
}

// Thursday of NFL week 1 for a season: the Thursday after Labor Day (the
// first Monday of September), as a UTC calendar date.
function week1Thursday(seasonYear: number): Date {
  const septFirst = new Date(Date.UTC(seasonYear, 8, 1));
  const daysToMonday = (8 - septFirst.getUTCDay()) % 7;
  return new Date(Date.UTC(seasonYear, 8, 1 + daysToMonday + 3));
}

// When NFL week `week` of a season is over: 3 AM ET on the Tuesday after
// its Monday night game. Weeks run back to back with no gaps, so week N
// ends 7 * (N - 1) days after week 1 does.
export function nflWeekEndsAt(seasonYear: number, week: number): number {
  const thursday = week1Thursday(seasonYear);
  const tuesday = new Date(
    Date.UTC(
      thursday.getUTCFullYear(),
      thursday.getUTCMonth(),
      thursday.getUTCDate() + 5 + 7 * (week - 1),
    ),
  );
  return zonedTimeToUtc(
    tuesday.getUTCFullYear(),
    tuesday.getUTCMonth() + 1,
    tuesday.getUTCDate(),
    WEEK_END_HOUR,
    0,
    CALENDAR_TIME_ZONE,
  );
}

// "2026-12-31" -> the end of that day in Eastern Time (11:59 PM).
export function endOfEasternDay(date: string): number {
  const [year, month, day] = parseDate(date);
  return zonedTimeToUtc(year, month, day, 23, 59, CALENDAR_TIME_ZONE);
}

// "2026-09-11", 9, 0 -> that day at 9:00 AM Eastern.
export function easternDateTime(date: string, hour: number, minute: number): number {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error("Hour must be 0 to 23.");
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error("Minute must be 0 to 59.");
  }
  const [year, month, day] = parseDate(date);
  return zonedTimeToUtc(year, month, day, hour, minute, CALENDAR_TIME_ZONE);
}

function parseDate(date: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("Dates must look like 2027-09-12.");
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error(`${date} isn't a real date.`);
  }
  return [year, month, day];
}

// The suggested opening for a draft at `draftAt`: 9 AM ET the next day.
export function suggestedOpening(draftAt: number): number {
  return dailyRunAfterDays(draftAt, 1, SUGGESTED_OPEN_HOUR, 0, CALENDAR_TIME_ZONE).runAt;
}

// The playoff picture, as infinileague/season/playoffs.ts's loadPlayoffs
// returns it - only the parts elimination needs.
export interface PlayoffPicture {
  hasPlayoffs: boolean;
  phase: "regular" | "playoffs" | "complete";
  tournaments: Array<{
    kind: string;
    rounds: Array<{
      games: Array<{
        entrants: Array<{ teamId: string | null }>;
        winnerTeamId: string | null;
      }>;
    }>;
  }>;
}

// Teams out of the playoffs: once the regular season is over, every team
// not in the championship bracket, plus every team that lost a decided
// game in it. Nobody before then, nobody in a league without playoffs, and
// nobody when the bracket has no teams yet (better to let everyone bid
// than to shut every team out on a half-read bracket).
export function eliminatedTeams<T extends string>(
  playoffs: PlayoffPicture,
  teamIds: T[],
): T[] {
  if (!playoffs.hasPlayoffs || playoffs.phase === "regular") return [];
  const championship = playoffs.tournaments.find((t) => t.kind === "championship");
  if (!championship) return [];
  const inBracket = new Set<string>();
  const lost = new Set<string>();
  for (const round of championship.rounds) {
    for (const game of round.games) {
      for (const entrant of game.entrants) {
        if (!entrant.teamId) continue;
        inBracket.add(entrant.teamId);
        if (game.winnerTeamId && entrant.teamId !== game.winnerTeamId) lost.add(entrant.teamId);
      }
    }
  }
  if (inBracket.size === 0) return [];
  return teamIds.filter((id) => !inBracket.has(id) || lost.has(id));
}
