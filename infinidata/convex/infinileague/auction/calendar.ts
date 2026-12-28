import { v } from "convex/values";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { api, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner } from "../../lib/access";
import { scheduleCycleClose } from "../../lib/auctionClose";
import {
  closeCappedToStop,
  DEFAULT_LAST_WEEK,
  DEFAULT_REGULAR_SEASON_END_WEEK,
  easternDateTime,
  eliminatedTeams,
  endOfEasternDay,
  nflWeekEndsAt,
  platformSeasonEndsAt,
  suggestedOpening,
  teamMayBid,
} from "../../lib/seasonCalendar";
import { fetchYahooLeagueSettings, yahooRegularSeasonEndWeek } from "../../infinidraft/yahoo/league";
import { findNodesByKey } from "../../infinidraft/yahoo/client";
import { withYahooToken } from "../../infinidraft/yahoo/oauth";
import { cachedYahoo } from "../../infinidraft/yahoo/cache";
import { currentWeekFor, loadPlayoffs } from "../season/playoffs";
import { DEFAULT_SETTINGS } from "./settings";
import {
  readWaiverSettingsRow,
  seasonWaiverProvider,
  type WaiverProvider,
  type WaiverReadings,
} from "../../lib/waiverSettingsCheck";

/**
 * Story 120, the season calendar: when bidding opens after the draft, when
 * it stops, a commissioner pause, and whether teams out of the playoffs
 * can still bid. The rules themselves are lib/seasonCalendar.ts; this file
 * holds the commissioner's controls, the platform read that suggests the
 * dates, and the playoff-elimination refresh. cycles.ts (weekly runs and
 * carried failed wins), drops.ts (daily runs) and bids.ts (eliminated
 * teams) ask the calendar before starting a run or taking a bid.
 */

// Yahoo league settings change rarely; this read only feeds suggestions.
const SUGGESTIONS_CACHE_MS = 60 * 60 * 1000;

async function readSettings(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionSettings"> | null> {
  return await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
}

// bids.ts: a team out of the playoffs can't place, raise or apply a waiver
// when the league says so. Bids it placed before it was out stay in their
// runs.
export async function assertTeamMayBid(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<void> {
  const settings = await readSettings(ctx, seasonId);
  if (settings && !teamMayBid(settings, teamId)) {
    throw new Error(
      "Your team is out of the playoffs, and this league doesn't let eliminated teams bid.",
    );
  }
}

// Every open run that would close after the stop is moved to close at it
// (or right away, once the stop has passed) through the usual close job,
// so it syncs and closes like any other run. Returns how many moved.
export async function capOpenCyclesToStop(
  ctx: MutationCtx,
  settings: Pick<Doc<"faAuctionSettings">, "biddingStopsAt">,
  cycles: Doc<"faAuctionCycles">[],
  now: number,
): Promise<number> {
  let moved = 0;
  for (const cycle of cycles) {
    if (cycle.status !== "open") continue;
    const capped = closeCappedToStop(settings, cycle.closesAt, now);
    if (capped === null) continue;
    if (cycle.closeJobId) await ctx.scheduler.cancel(cycle.closeJobId);
    const closeJobId = await scheduleCycleClose(ctx, cycle._id, capped);
    await ctx.db.patch(cycle._id, { closesAt: capped, closeJobId });
    moved++;
  }
  return moved;
}

async function settingsRowFor(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionSettings">> {
  const existing = await readSettings(ctx, seasonId);
  if (existing) return existing;
  const id = await ctx.db.insert("faAuctionSettings", { seasonId, ...DEFAULT_SETTINGS });
  return (await ctx.db.get(id))!;
}

// The default stop (story 279): when the league's season ends on the
// platform, playoffs included, from the platform's own end week and end
// date. Undefined until a read gives one (no stop, so never before the
// platform stops).
function defaultStopFrom(
  season: Doc<"seasons">,
  readings: WaiverReadings | null | undefined,
): number | undefined {
  if (!readings) return undefined;
  return platformSeasonEndsAt(Number(season.year), readings.seasonEndWeek, readings.seasonEndDate);
}

// Keeps a default stop in step with the platform's season end. Called by
// settingsCheck.ts's recordWaiverReadings on every platform read (every
// roster sync, every 30 minutes, and when a run opens), so a playoff-week
// change on Yahoo moves the stop. Only for leagues on the default (no
// stop kind). A read without the end leaves the last known stop. A stop
// that moves earlier pulls open runs in through the normal close; one
// that moves later lets the next weekly run start.
export async function applyPlatformSeasonEnd(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  provider: WaiverProvider,
  readings: WaiverReadings,
): Promise<void> {
  const settings = await readSettings(ctx, seasonId);
  if (!settings || settings.biddingStopKind !== undefined) return;
  const season = await ctx.db.get(seasonId);
  // Readings from a platform the league is no longer linked to don't count.
  if (!season || seasonWaiverProvider(season) !== provider) return;
  const stopsAt = defaultStopFrom(season, readings);
  if (stopsAt === undefined || stopsAt === settings.biddingStopsAt) return;
  await ctx.db.patch(settings._id, { biddingStopsAt: stopsAt, biddingStopWeek: undefined });
  const now = Date.now();
  if (settings.biddingStopsAt === undefined || stopsAt < settings.biddingStopsAt) {
    const openCycles = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_status", (q) => q.eq("seasonId", seasonId).eq("status", "open"))
      .collect();
    await capOpenCyclesToStop(ctx, { biddingStopsAt: stopsAt }, openCycles, now);
  }
  if (settings.enabled) {
    await ctx.scheduler.runAfter(0, internal.infinileague.auction.cycles.ensureSeasonCycles, {
      seasonId,
    });
  }
}

const stopValidator = v.union(
  // The default: when the league's season ends on the platform.
  v.object({ kind: v.literal("platform") }),
  v.object({ kind: v.literal("none") }),
  v.object({
    kind: v.union(v.literal("regularSeason"), v.literal("playoffs")),
    // The last NFL week bidding covers (the regular season's last week, or
    // the playoffs' last week).
    week: v.number(),
  }),
  v.object({ kind: v.literal("date"), date: v.string() }),
);

// Commissioner-only: when bidding opens and stops, and whether teams out
// of the playoffs can still bid. Dates are Eastern Time, like the rest of
// the schedule. A null opening means "as soon as the auction is on". The
// "platform" stop (the default) follows the league's season end as last
// read; "none" means bidding doesn't stop. A new stop pulls in any open
// run that would close after it.
export const updateSeasonCalendar = mutation({
  args: {
    seasonId: v.id("seasons"),
    opens: v.union(
      v.null(),
      v.object({ date: v.string(), hour: v.number(), minute: v.number() }),
    ),
    stop: stopValidator,
    eliminatedTeamsCanBid: v.boolean(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const now = Date.now();
    const opensAt = args.opens
      ? easternDateTime(args.opens.date, args.opens.hour, args.opens.minute)
      : undefined;

    let stopsAt: number | undefined;
    if (args.stop.kind === "date") {
      stopsAt = endOfEasternDay(args.stop.date);
    } else if (args.stop.kind === "platform") {
      const provider = seasonWaiverProvider(season);
      const row = await readWaiverSettingsRow(ctx, args.seasonId);
      // Readings from a platform the league is no longer linked to don't count.
      stopsAt = defaultStopFrom(season, row && row.provider === provider ? row.readings : null);
    } else if (args.stop.kind !== "none") {
      const week = args.stop.week;
      if (!Number.isInteger(week) || week < 1 || week > 18) {
        throw new Error("The last week must be an NFL week from 1 to 18.");
      }
      stopsAt = nflWeekEndsAt(Number(season.year), week);
    }
    if (opensAt !== undefined && stopsAt !== undefined && stopsAt <= opensAt) {
      throw new Error("Bidding has to stop after it opens.");
    }

    const settings = await settingsRowFor(ctx, args.seasonId);
    await ctx.db.patch(settings._id, {
      biddingOpensAt: opensAt,
      biddingStopsAt: stopsAt,
      biddingStopKind: args.stop.kind === "platform" ? undefined : args.stop.kind,
      biddingStopWeek: "week" in args.stop ? args.stop.week : undefined,
      eliminatedTeamsCanBid: args.eliminatedTeamsCanBid,
      // The list only means something while eliminated teams can't bid;
      // the refresh below rebuilds it.
      ...(args.eliminatedTeamsCanBid ? { eliminatedTeamIds: undefined } : {}),
    });

    if (stopsAt !== undefined) {
      const openCycles = await ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_status", (q) =>
          q.eq("seasonId", args.seasonId).eq("status", "open"),
        )
        .collect();
      await capOpenCyclesToStop(ctx, { biddingStopsAt: stopsAt }, openCycles, now);
    }

    // The first weekly run starts the moment bidding opens, not at the
    // backstop's next tick.
    await ctx.scheduler.runAt(
      Math.max(opensAt ?? now, now),
      internal.infinileague.auction.cycles.ensureSeasonCycles,
      { seasonId: args.seasonId },
    );
    if (!args.eliminatedTeamsCanBid) {
      await ctx.scheduler.runAfter(
        0,
        internal.infinileague.auction.calendar.refreshSeasonEliminations,
        { seasonId: args.seasonId },
      );
    }
  },
});

// Commissioner-only pause and resume. While paused no new run starts (the
// weekly run, daily runs for drops, carried failed wins); runs already
// open keep taking bids and close as scheduled. Resuming starts the next
// weekly run right away.
export const setRunsPaused = mutation({
  args: { seasonId: v.id("seasons"), paused: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const settings = await settingsRowFor(ctx, args.seasonId);
    await ctx.db.patch(settings._id, {
      runsPaused: args.paused ? true : undefined,
      runsPausedAt: args.paused ? Date.now() : undefined,
    });
    if (!args.paused) {
      await ctx.scheduler.runAfter(0, internal.infinileague.auction.cycles.ensureSeasonCycles, {
        seasonId: args.seasonId,
      });
    }
  },
});

export interface CalendarSuggestions {
  // Where the dates came from: the platform's settings, or defaults.
  source: "yahoo" | "defaults";
  // The platform's draft time, when it has one.
  draftAt: number | null;
  // The morning after the draft (9 AM ET), when there's a draft time.
  suggestedOpensAt: number | null;
  regularSeasonEndWeek: number;
  regularSeasonEndsAt: number;
  lastWeek: number;
  playoffsEndAt: number;
}

interface YahooCalendarFacts {
  draftAt: number | null;
  regularSeasonEndWeek: number | null;
  lastWeek: number | null;
  // Yahoo's end_date, "2026-12-28" (league metadata).
  endDate?: string | null;
}

// Yahoo's draft_time (unix seconds), its last regular-season week, its
// last week and its last day - documented Yahoo settings fields, NOT confirmed against a
// live response (story 84 / YAHOO.md).
export function readYahooCalendarFacts(settingsRaw: unknown): YahooCalendarFacts {
  const field = (key: string): unknown => findNodesByKey(settingsRaw, key)[0];
  const draftSeconds = Number(field("draft_time"));
  const lastWeek = Number(field("end_week"));
  const endDate = field("end_date");
  return {
    draftAt: draftSeconds > 0 ? draftSeconds * 1000 : null,
    regularSeasonEndWeek: yahooRegularSeasonEndWeek(settingsRaw),
    lastWeek: lastWeek > 0 ? lastWeek : null,
    endDate: typeof endDate === "string" && endDate ? endDate : null,
  };
}

// Commissioner-only: the dates Settings suggests - the opening from the
// platform's draft time, and the stop options from its playoff weeks.
// Yahoo only for now; Sleeper and ESPN get the defaults until they're
// added. A failed Yahoo read falls back to the defaults too.
export const getCalendarSuggestions = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx: ActionCtx, args): Promise<CalendarSuggestions> => {
    const { season, league } = await ctx.runQuery(internal.rosterSync.requireOwnedSeasonForSync, {
      seasonId: args.seasonId,
    });
    let facts: YahooCalendarFacts | null = null;
    if (season.yahooLeagueKey) {
      const leagueKey = season.yahooLeagueKey;
      try {
        facts = await cachedYahoo(ctx, `calendar:yahoo:${leagueKey}`, SUGGESTIONS_CACHE_MS, () =>
          withYahooToken(ctx, league.ownerId, async (accessToken) =>
            readYahooCalendarFacts((await fetchYahooLeagueSettings(accessToken, leagueKey)).raw),
          ),
        );
      } catch (error) {
        console.error(`Calendar suggestions: Yahoo read failed for ${leagueKey}:`, error);
      }
    }
    const year = Number(season.year);
    const regularSeasonEndWeek = facts?.regularSeasonEndWeek ?? DEFAULT_REGULAR_SEASON_END_WEEK;
    const lastWeek = facts?.lastWeek ?? DEFAULT_LAST_WEEK;
    const draftAt = facts?.draftAt ?? null;
    return {
      source: facts ? "yahoo" : "defaults",
      draftAt,
      suggestedOpensAt: draftAt !== null ? suggestedOpening(draftAt) : null,
      regularSeasonEndWeek,
      regularSeasonEndsAt: nflWeekEndsAt(year, regularSeasonEndWeek),
      lastWeek,
      // Same rule as the default stop when Yahoo was read.
      playoffsEndAt:
        platformSeasonEndsAt(year, lastWeek, facts?.endDate ?? undefined) ??
        nflWeekEndsAt(year, lastWeek),
    };
  },
});

// Seasons whose eliminated teams can't bid - the only ones whose bracket
// is read.
export const listEliminationSeasons = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"seasons">[]> => {
    const rows = await ctx.db.query("faAuctionSettings").collect();
    return rows
      .filter((row) => row.enabled && row.eliminatedTeamsCanBid === false)
      .map((row) => row.seasonId);
  },
});

export const getEliminationContext = internalQuery({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<{
    season: Doc<"seasons">;
    league: Doc<"leagues">;
    teams: Doc<"seasonTeams">[];
  } | null> => {
    const season = await ctx.db.get(args.seasonId);
    if (!season) return null;
    const league = await ctx.db.get(season.leagueId);
    if (!league) return null;
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    return { season, league, teams };
  },
});

// Writes the list only when it changed, so the boards don't re-run for
// nothing every refresh.
export const setEliminatedTeams = internalMutation({
  args: { seasonId: v.id("seasons"), teamIds: v.array(v.id("seasonTeams")) },
  handler: async (ctx, args): Promise<void> => {
    const settings = await readSettings(ctx, args.seasonId);
    if (!settings || settings.eliminatedTeamsCanBid !== false) return;
    const before = [...(settings.eliminatedTeamIds ?? [])].sort();
    const after = [...args.teamIds].sort();
    if (before.length === after.length && before.every((id, i) => id === after[i])) return;
    await ctx.db.patch(settings._id, { eliminatedTeamIds: after });
  },
});

async function refreshOne(ctx: ActionCtx, seasonId: Id<"seasons">): Promise<void> {
  const context = await ctx.runQuery(
    internal.infinileague.auction.calendar.getEliminationContext,
    { seasonId },
  );
  if (!context) return;
  const { season, league, teams } = context;
  if (season.leagueType === "guillotine") return;
  const nflState = await ctx.runQuery(api.nflState.getNflState, {});
  const playoffs = await loadPlayoffs(ctx, season, league, teams, currentWeekFor(season, nflState));
  await ctx.runMutation(internal.infinileague.auction.calendar.setEliminatedTeams, {
    seasonId,
    teamIds: eliminatedTeams(
      playoffs,
      teams.map((team) => team._id),
    ),
  });
}

// Right after the commissioner turns "eliminated teams can bid" off.
export const refreshSeasonEliminations = internalAction({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<void> => {
    await refreshOne(ctx, args.seasonId);
  },
});

// Cron-driven (convex/crons.ts): every league that keeps eliminated teams
// from bidding re-reads its bracket (cached an hour on Yahoo, see
// playoffs.ts). One league's failure doesn't stop the rest; its old list
// stands until the next refresh.
export const refreshPlayoffEliminations = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const seasonIds = await ctx.runQuery(
      internal.infinileague.auction.calendar.listEliminationSeasons,
      {},
    );
    for (const seasonId of seasonIds) {
      try {
        await refreshOne(ctx, seasonId);
      } catch (error) {
        console.error(`Playoff elimination refresh failed for season ${seasonId}:`, error);
      }
    }
  },
});
