import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { scheduleCycleClose, scheduleWaiverSettingsCheck } from "../../lib/auctionClose";
import { dailyRunAfterDays } from "../../lib/timezone";
import { fetchCurrentNflWeek } from "../../sleeper/state";
import { fetchSleeperDrops } from "../../sleeper/transactions";
import { fetchEspnDrops } from "../../espn/transactions";
import { fetchYahooTransactions } from "../../infinidraft/yahoo/transactions";
import type { IncomingTransaction } from "./moveChecks";
import { getCurrentWeekKickoffForFpid } from "./eligibility";
import { errorMessage, type JobResult } from "./jobHealth";
import { calendarPhase, canStartRun } from "../../lib/seasonCalendar";

/**
 * Daily auction runs for dropped players, on every provider.
 *
 * A player dropped on day N (in the auction's time zone) joins day
 * N+dropDelayDays's daily run - one "daily" cycle per league per day,
 * closing at the weekly run's time of day, so everyone dropped into the
 * same day settles together. Two exceptions pin the player to the weekly
 * cycle instead (a lock row on it, so the weekly cycle takes him whatever
 * its usual eligibility rule says):
 * - his run would land on the weekly run's own weekday - there's no daily
 *   run that day;
 * - his current-week game kicks off before his run.
 *
 * Detection polls each provider's transactions every 20 minutes (this
 * week's and last week's) and dedups through faAuctionProcessedDrops. On
 * Yahoo the same read also feeds the move check (story 96, moveChecks.ts),
 * and only transactions it hasn't read before are looked at.
 */

const DEFAULT_DROP_DELAY_DAYS = 1;

export interface DropCandidate {
  // Provider-prefixed ("sleeper:123") - see faAuctionProcessedDrops.
  transactionId: string;
  fpid: number;
  droppedAt: number;
}

const dropCandidateValidator = v.object({
  transactionId: v.string(),
  fpid: v.number(),
  droppedAt: v.number(),
});

// No auth check - only ever called from the cron-triggered action below.
export const listDropDetectionSeasons = internalQuery({
  args: {},
  handler: async (
    ctx,
  ): Promise<Array<{ season: Doc<"seasons">; league: Doc<"leagues"> }>> => {
    const settingsRows = await ctx.db.query("faAuctionSettings").collect();
    const result: Array<{ season: Doc<"seasons">; league: Doc<"leagues"> }> = [];
    for (const settings of settingsRows) {
      if (!settings.enabled) continue;
      const season = await ctx.db.get(settings.seasonId);
      if (!season) continue;
      const league = await ctx.db.get(season.leagueId);
      if (league) result.push({ season, league });
    }
    return result;
  },
});

// The open daily cycle for `runDate`, created (with its scheduled close) the
// first time a player is dropped into it - or carried into it by a win that
// failed at close (cycles.ts).
export async function getOrCreateDailyCycle(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  runDate: string,
  runAt: number,
): Promise<Id<"faAuctionCycles">> {
  const openDaily = await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_type_status", (q) =>
      q.eq("seasonId", seasonId).eq("type", "daily").eq("status", "open"),
    )
    .collect();
  const existing = openDaily.find((cycle) => cycle.runDate === runDate);
  if (existing) return existing._id;

  const cycleId = await ctx.db.insert("faAuctionCycles", {
    seasonId,
    type: "daily",
    runDate,
    opensAt: Date.now(),
    closesAt: runAt,
    status: "open",
  });
  const jobId = await scheduleCycleClose(ctx, cycleId, runAt);
  await ctx.db.patch(cycleId, { closeJobId: jobId });
  await scheduleWaiverSettingsCheck(ctx, seasonId);
  return cycleId;
}

async function isProcessed(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  drop: DropCandidate,
): Promise<boolean> {
  const existing = await ctx.db
    .query("faAuctionProcessedDrops")
    .withIndex("by_season_transaction_fpid", (q) =>
      q.eq("seasonId", seasonId).eq("transactionId", drop.transactionId).eq("fpid", drop.fpid),
    )
    .first();
  if (existing) return true;
  // Logged before ESPN/Yahoo support, under the bare Sleeper id.
  if (!drop.transactionId.startsWith("sleeper:")) return false;
  const legacy = await ctx.db
    .query("faAuctionProcessedDrops")
    .withIndex("by_season_txn_fpid", (q) =>
      q
        .eq("seasonId", seasonId)
        .eq("sleeperTransactionId", drop.transactionId.slice("sleeper:".length))
        .eq("fpid", drop.fpid),
    )
    .first();
  return legacy !== null;
}

// Places each newly seen drop in its daily run (or pins it to the weekly
// cycle) and logs it - one transaction per season per poll, so the roster,
// lock and kickoff reads are shared and a drop is never half-processed.
export const processDrops = internalMutation({
  args: { seasonId: v.id("seasons"), drops: v.array(dropCandidateValidator) },
  handler: async (ctx, args): Promise<{ processed: number }> => {
    const season = await ctx.db.get(args.seasonId);
    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (!season || !settings?.enabled) return { processed: 0 };

    const fresh: DropCandidate[] = [];
    for (const drop of args.drops) {
      if (!(await isProcessed(ctx, args.seasonId, drop))) fresh.push(drop);
    }
    if (fresh.length === 0) return { processed: 0 };

    const [rosteredRows, weeklyCycle] = await Promise.all([
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
        .collect(),
      ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_type_status", (q) =>
          q.eq("seasonId", args.seasonId).eq("type", "weekly").eq("status", "open"),
        )
        .first(),
    ]);
    const rosteredFpids = new Set(rosteredRows.map((r) => r.fpid));
    const delayDays = settings.dropDelayDays ?? DEFAULT_DROP_DELAY_DAYS;
    const now = Date.now();
    // Story 120: before bidding opens, while paused, or after it stops,
    // drops start no run (logged, so they aren't looked at again).
    const running = calendarPhase(settings, now) === "open";

    const log = async (
      drop: DropCandidate,
      outcome: Doc<"faAuctionProcessedDrops">["outcome"],
      cycleId?: Id<"faAuctionCycles">,
    ) => {
      await ctx.db.insert("faAuctionProcessedDrops", {
        seasonId: args.seasonId,
        transactionId: drop.transactionId,
        fpid: drop.fpid,
        processedAt: now,
        outcome,
        ...(cycleId !== undefined ? { cycleId } : {}),
      });
    };

    // Oldest first, so a player dropped twice in one poll window lands by
    // his first drop and the second is "already covered".
    fresh.sort((a, b) => a.droppedAt - b.droppedAt);
    for (const drop of fresh) {
      if (rosteredFpids.has(drop.fpid)) {
        await log(drop, "skippedRerostered");
        continue;
      }
      const lock = await ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) =>
          q.eq("seasonId", args.seasonId).eq("fpid", drop.fpid),
        )
        .unique();
      if (lock) {
        await log(drop, "skippedAlreadyCovered", lock.cycleId);
        continue;
      }

      const run = dailyRunAfterDays(
        drop.droppedAt,
        delayDays,
        settings.closeHour,
        settings.closeMinute,
        settings.timeZone,
      );
      // His run already passed (an old drop seen for the first time) - he's
      // just a free agent now, in whatever pool the provider's rules put him.
      if (run.runAt <= now) {
        await log(drop, "skippedStale");
        continue;
      }
      if (!running) {
        await log(drop, "skippedNotRunning");
        continue;
      }

      // Per player, not the whole players table - a poll sees a few drops.
      const kickoffAt = await getCurrentWeekKickoffForFpid(ctx, season, drop.fpid);
      const toWeekly =
        run.weekday === settings.closeWeekday ||
        (kickoffAt !== undefined && kickoffAt <= run.runAt);
      if (toWeekly) {
        if (weeklyCycle) {
          await ctx.db.insert("faAuctionFpidCycles", {
            seasonId: args.seasonId,
            fpid: drop.fpid,
            cycleId: weeklyCycle._id,
            droppedAt: drop.droppedAt,
          });
        }
        await log(drop, "pinnedToWeekly", weeklyCycle?._id);
        continue;
      }

      // A daily run that would close after the stop never starts.
      if (!canStartRun(settings, now, run.runAt)) {
        await log(drop, "skippedNotRunning");
        continue;
      }
      const cycleId = await getOrCreateDailyCycle(ctx, args.seasonId, run.runDate, run.runAt);
      await ctx.db.insert("faAuctionFpidCycles", {
        seasonId: args.seasonId,
        fpid: drop.fpid,
        cycleId,
        droppedAt: drop.droppedAt,
      });
      await log(drop, "dailyRun", cycleId);
    }
    return { processed: fresh.length };
  },
});

// Cron-driven (convex/crons.ts). Best-effort per season: one league's
// provider hiccup (rate limit, expired Yahoo token, a private ESPN league)
// can't block every other league's drops in the same tick. Every league's
// outcome is recorded at the end, in one transaction (story 112).
export const detectDropsAllSeasons = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const seasons = await ctx.runQuery(
      internal.infinileague.auction.drops.listDropDetectionSeasons,
      {},
    );
    if (seasons.length === 0) return;
    const results: JobResult[] = [];
    const record = async () => {
      await ctx.runMutation(internal.infinileague.auction.jobHealth.recordJobResults, {
        results,
      });
    };

    let week: number;
    try {
      week = Number(await fetchCurrentNflWeek());
    } catch (err) {
      // No league can be checked without the week - each one's drops wait.
      console.error("Drop detection couldn't read the current NFL week:", err);
      for (const { season } of seasons) {
        results.push({
          seasonId: season._id,
          job: "dropDetection",
          ok: false,
          error: `Couldn't read the current NFL week: ${errorMessage(err)}`,
        });
      }
      await record();
      return;
    }
    // Offseason/draft prep - no transactions round to check.
    if (!Number.isFinite(week) || week < 1) return;
    const weeks = [...new Set([week, Math.max(1, week - 1)])];

    for (const { season, league } of seasons) {
      try {
        let drops: DropCandidate[] = [];
        // Yahoo only for now (story 96): Sleeper and ESPN wins get no move
        // check yet.
        let moves: IncomingTransaction[] | null = null;
        let resolvedUnmatched: string[] = [];
        if (season.sleeperLeagueId) {
          drops = await fetchSleeperDrops(season.sleeperLeagueId, weeks);
        } else if (season.espnLeagueId) {
          drops = await fetchEspnDrops(ctx, season, weeks);
        } else if (season.yahooLeagueKey) {
          ({ drops, transactions: moves, resolvedUnmatched } = await fetchYahooTransactions(
            ctx,
            season,
            league,
          ));
        } else {
          // No platform to check - nothing to record either.
          continue;
        }
        if (drops.length > 0) {
          await ctx.runMutation(internal.infinileague.auction.drops.processDrops, {
            seasonId: season._id,
            drops,
          });
        }
        // After the drops: the move check logs each transaction as read (and
        // stops retrying the resolved ones, story 201), so a drop that failed
        // to process above is looked up again next poll.
        // Every poll, new transactions or not - the waiting checks are
        // re-checked against the rosters and the clock too.
        if (moves) {
          await ctx.runMutation(internal.infinileague.auction.moveChecks.processPlatformMoves, {
            seasonId: season._id,
            provider: "yahoo",
            transactions: moves,
            resolvedUnmatched,
          });
        }
        results.push({ seasonId: season._id, job: "dropDetection", ok: true });
      } catch (err) {
        console.error(`Drop detection failed for season ${season._id}:`, err);
        results.push({
          seasonId: season._id,
          job: "dropDetection",
          ok: false,
          error: errorMessage(err),
        });
      }
    }
    if (results.length > 0) await record();
  },
});
