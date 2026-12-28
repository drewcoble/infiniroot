import { v } from "convex/values";
import { query } from "../../_generated/server";
import { requireSeasonOwner } from "../../lib/access";
import { nextWeeklyOccurrence } from "../../lib/timezone";
import {
  dailyDropWindow,
  MIN_COMMISSIONER_WINDOW_MS,
  timingPlatformFor,
  weeklyCommissionerWindow,
  YAHOO_DROP_WAIVER_DAYS,
  type DailyWindowStatus,
  type TimingPlatform,
  type WeeklyWindowStatus,
} from "../../lib/platformTiming";
import { AUCTION_TIME_ZONE } from "./settings";

export interface ScheduleTiming {
  platform: TimingPlatform;
  minWindowMs: number;
  // The next weekly close for this schedule, Yahoo's weekly waiver run
  // after it, and the commissioner's window between them.
  weekly: {
    closesAt: number;
    platformRunAt: number;
    windowMs: number;
    status: WeeklyWindowStatus;
  };
  // A daily drop run's tightest window: a player dropped right at midnight.
  daily: {
    windowMs: number;
    status: DailyWindowStatus;
    platformWaiverDays: number;
  };
}

// Story 89: the Settings tab's check that the schedule leaves the
// commissioner time to apply wins on the platform before the players clear
// waivers there. Takes the schedule as arguments - the form's unsaved
// values - so the warning follows the commissioner's edits before Save.
// Commissioner only; null where InfiniFaab has no timing rules for the
// league's platform yet (Sleeper, ESPN) or the values are out of range.
// Reads only what the owner check reads (season and league).
export const getScheduleTiming = query({
  args: {
    seasonId: v.id("seasons"),
    closeWeekday: v.number(),
    closeHour: v.number(),
    closeMinute: v.number(),
    dropDelayDays: v.number(),
  },
  handler: async (ctx, args): Promise<ScheduleTiming | null> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const platform = timingPlatformFor(season);
    if (!platform) return null;
    const inRange = (value: number, min: number, max: number) =>
      Number.isInteger(value) && value >= min && value <= max;
    if (
      !inRange(args.closeWeekday, 0, 6) ||
      !inRange(args.closeHour, 0, 23) ||
      !inRange(args.closeMinute, 0, 59) ||
      !inRange(args.dropDelayDays, 1, 7)
    ) {
      return null;
    }
    // Convex may serve this from cache for a while, so "the next close"
    // can be a week old - harmless: the window is the same every week,
    // give or take a daylight-saving hour.
    const closesAt = nextWeeklyOccurrence(
      Date.now(),
      args.closeWeekday,
      args.closeHour,
      args.closeMinute,
      AUCTION_TIME_ZONE,
    );
    const weekly = weeklyCommissionerWindow(closesAt);
    const daily = dailyDropWindow(args.dropDelayDays, args.closeHour, args.closeMinute);
    return {
      platform,
      minWindowMs: MIN_COMMISSIONER_WINDOW_MS,
      weekly,
      daily: { ...daily, platformWaiverDays: YAHOO_DROP_WAIVER_DAYS },
    };
  },
});
