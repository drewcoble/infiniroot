import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  mutation,
  query,
  MutationCtx,
  QueryCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { readFaabMode, recordAward } from "../../lib/faabLedger";
import { createMoveCheck, supportsMoveChecks } from "../../lib/moveChecks";
import { dailyRunAfterDays, nextWeeklyOccurrence } from "../../lib/timezone";
import { createDropResolver, revalidateTeamsDrops } from "../../lib/dropList";
import { getOrCreateDailyCycle } from "./drops";
import {
  createEligibilityChecker,
  findManualPickProblems,
  manualCyclePlatform,
  type CycleType,
  type ManualPickProblem,
} from "./eligibility";
import { loadWaiverPositions, rankBids, rerankOpenAuctions } from "./ranking";
import { auctionOrder, moveToBottom, seedWaiverOrderIfUnset } from "./waiverOrder";
import {
  LATE_CLOSE_MS,
  LATE_CLOSE_WARNING,
  rostersConfirmedForClose,
  scheduleCycleClose,
  scheduleWaiverSettingsCheck,
} from "../../lib/auctionClose";
import { errorMessage, recordJobResult, type JobResult } from "./jobHealth";
import { scheduleRunClosedAlerts } from "../../lib/alerts";
import { moveFinishBy, nextYahooWeeklyRun, timingPlatformFor } from "../../lib/platformTiming";
import { listVisibleCorrections, type CorrectionRow } from "../../lib/auctionCorrections";
import { canStartRun } from "../../lib/seasonCalendar";

// How late ensureAuctionCycles lets a cycle's own close job be before it
// closes the cycle itself. The job syncs the platform first
// (platformSync.ts's closeCycleWithSync), so a cycle stays "open" a little
// past closesAt; closing it inline sooner would skip that sync.
const MISSED_CLOSE_GRACE_MS = 10 * 60 * 1000;

// The run a player whose win fell through goes into: the next day's run,
// or the open weekly run when that day is the weekly run's own day (there's
// no daily run then). Used for wins that failed at close and for wins the
// commissioner voided (story 97 - corrections.ts). Reads only, so the
// void's review step can show it: `cycleId` is the run when it's already
// open (the weekly run, or that day's daily run), and null for a daily run
// not created yet. Null overall when there's nowhere to put him (no
// settings row, no open weekly run, or bidding paused or stopped for the
// season - story 120).
export async function planNextRun(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  now: number,
): Promise<{
  type: "daily" | "weekly";
  runDate: string;
  runAt: number;
  cycleId: Id<"faAuctionCycles"> | null;
} | null> {
  const settings = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  if (!settings) return null;
  const run = dailyRunAfterDays(
    now,
    1,
    settings.closeHour,
    settings.closeMinute,
    settings.timeZone,
  );
  if (run.weekday === settings.closeWeekday) {
    // The open weekly run already passed the calendar's checks when it
    // started (story 120).
    const weekly = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_type_status", (q) =>
        q.eq("seasonId", seasonId).eq("type", "weekly").eq("status", "open"),
      )
      .first();
    if (!weekly) return null;
    return { type: "weekly", runDate: run.runDate, runAt: weekly.closesAt, cycleId: weekly._id };
  }
  // Story 120: no daily run while paused, or one closing after the stop -
  // the player goes back to the pool instead.
  if (!canStartRun(settings, now, run.runAt)) return null;
  const openDaily = await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_type_status", (q) =>
      q.eq("seasonId", seasonId).eq("type", "daily").eq("status", "open"),
    )
    .collect();
  const existing = openDaily.find((cycle) => cycle.runDate === run.runDate);
  return {
    type: "daily",
    runDate: run.runDate,
    runAt: existing?.closesAt ?? run.runAt,
    cycleId: existing?._id ?? null,
  };
}

// planNextRun's run, creating that day's daily run when it isn't open yet.
export async function nextRunForMovedPlayers(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  now: number,
): Promise<{ cycleId: Id<"faAuctionCycles">; runDate: string } | null> {
  const plan = await planNextRun(ctx, seasonId, now);
  if (!plan) return null;
  const cycleId =
    plan.cycleId ?? (await getOrCreateDailyCycle(ctx, seasonId, plan.runDate, plan.runAt));
  return { cycleId, runDate: plan.runDate };
}

// Where wins that failed at close send their players (nextRunForMovedPlayers),
// locked there with carriedOver, so a waiver sync can take each back out if
// the platform turns him into a free agent. Every failed win in one close
// goes to the same run, so the run is found once, not once per player.
async function carryFailedWins(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  fpids: number[],
  now: number,
): Promise<{ cycleId: Id<"faAuctionCycles">; runDate: string } | null> {
  if (fpids.length === 0) return null;
  const target = await nextRunForMovedPlayers(ctx, seasonId, now);
  if (!target) return null;
  for (const fpid of fpids) {
    await ctx.db.insert("faAuctionFpidCycles", {
      seasonId,
      fpid,
      cycleId: target.cycleId,
      carriedOver: true,
    });
  }
  return target;
}

// Freezes resolved*  on every faAuctionState row in the cycle, writes each
// win to the FAAB ledger (so the winner's remaining FAAB drops before the
// next run - lib/faabLedger.ts) and marks it closed - no roster writes
// (this is a coordination tool, not a source of truth for rosters - see
// AUCTION_PLAN). Re-checks eligibility (see
// eligibility.ts) right before freezing each winner, now passing the cycle
// itself so a locked player's looser "just unrostered" rule applies instead
// of the weekly cycle's kickoff gate: if a player
// cleared waivers (or got synced as a real add on the platform) before the
// cycle actually closed, that player's result is voided (resolvedAt set,
// resolvedWinnerTeamId left absent) instead of declaring a false winner.
// Each win also takes its drop (dropList.ts's createDropResolver): an open
// spot, else the highest player on the bid's own list that still leaves a
// drop for each of the team's other winning bids (later wins in this run and
// bids in runs still open). A win with no drop left fails - no one
// gets the player, no FAAB is charged, second place is never awarded it -
// and the player moves to the next run (carryFailedWins).
// A platform-linked league whose sync right before close didn't work (see
// platformSync.ts) still closes, but the run is marked rostersUnconfirmed.
// Shared between the scheduled closeCycle entrypoint below and
// ensureAuctionCycles' defensive fallback (a stale "open" cycle whose
// closesAt already passed, e.g. if the scheduler somehow missed it) - both
// need the exact same logic, and a mutation can call a plain function
// directly within the same transaction without another runMutation hop.
// Exported for the large-league guard test (cycles.limits.test.ts).
export async function closeCycleHandler(
  ctx: MutationCtx,
  cycleId: Id<"faAuctionCycles">,
): Promise<void> {
  const cycle = await ctx.db.get(cycleId);
  if (!cycle || cycle.status === "closed") return;
  const season = await ctx.db.get(cycle.seasonId);
  if (!season) return;

  const now = Date.now();
  const stateRows = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycleId))
    .collect();
  // Wins that close at the same moment resolve higher price first (fpid
  // keeps it deterministic) - the order a win on waiver moves the waiver
  // order in.
  stateRows.sort((a, b) => b.currentPrice - a.currentPrice || a.fpid - b.fpid);

  await seedWaiverOrderIfUnset(ctx, season._id);
  const teams = await ctx.db
    .query("seasonTeams")
    .withIndex("by_season", (q) => q.eq("seasonId", season._id))
    .collect();
  const teamNameById = new Map(teams.map((t) => [t._id, t.name]));
  const orderBefore = auctionOrder(teams).map((t) => t._id);
  let orderAfter: Id<"seasonTeams">[] | null = null;
  const warnings: string[] = [];
  // It closed well after its close time (story 112): its own close job ran
  // late, or didn't finish and the backup check closed it. Whether rosters
  // were confirmed is its own note (rostersUnconfirmed).
  if (now - cycle.closesAt >= LATE_CLOSE_MS) {
    warnings.push(LATE_CLOSE_WARNING);
  }
  const faabMode = await readFaabMode(ctx, season._id);
  const checkMoves = supportsMoveChecks(season);
  const drops = createDropResolver(ctx, season, cycleId, now);
  const failed: Array<{ fpid: number; teamId: Id<"seasonTeams"> }> = [];
  const playerName = async (fpid: number) =>
    (
      await ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
        .first()
    )?.name ?? `Player #${fpid}`;

  // Everything read per run, not per auction (Convex caps a transaction
  // at 4,096 index reads): the eligibility facts, every bid in the run, and
  // the waiver order, read again only after a win on waiver moves it.
  const isEligible = await createEligibilityChecker(ctx, season);
  const bidsByFpid = new Map<number, Doc<"faAuctionBids">[]>();
  for (const bid of await ctx.db
    .query("faAuctionBids")
    .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", cycleId))
    .collect()) {
    const bids = bidsByFpid.get(bid.fpid) ?? [];
    bids.push(bid);
    bidsByFpid.set(bid.fpid, bids);
  }
  let positions = await loadWaiverPositions(ctx, season._id);

  // The run's locked players (daily runs, manual runs, drops pinned to the
  // weekly run) - read before the loop for each one's drop time, freed
  // once the run is closed below.
  const lockRows = await ctx.db
    .query("faAuctionFpidCycles")
    .withIndex("by_cycle", (q) => q.eq("cycleId", cycleId))
    .collect();
  // Story 89: when each win has to be applied on the platform by
  // (lib/platformTiming.ts), and whether the player already cleared waivers
  // there before this close.
  const timingPlatform = timingPlatformFor(season);
  const weeklyRunAt = timingPlatform ? nextYahooWeeklyRun(cycle.closesAt) : 0;
  const droppedAtByFpid = new Map(lockRows.map((lock) => [lock.fpid, lock.droppedAt]));
  let runFinishBy: number | undefined;

  for (const state of stateRows) {
    const stillEligible = await isEligible(cycle, state.fpid);
    const clearedEarly = isEligible.clearedOnPlatform(state.fpid);
    // Re-ranked here rather than trusting leadingTeamId: a win on waiver
    // earlier in this run may have moved two applied waivers' spots.
    const ranked = rankBids(bidsByFpid.get(state.fpid) ?? [], positions);
    const winner = ranked.sorted[0];
    // Settled either way below: whoever led it stops holding a drop for it.
    drops.done(state.fpid);

    const drop = stillEligible && winner ? await drops.resolve(winner) : null;
    if (stillEligible && winner && !drop) {
      await ctx.db.patch(state._id, {
        leadingTeamId: winner.teamId,
        resolvedAt: now,
        resolvedFailedTeamId: winner.teamId,
        resolvedFailure: "noDrop",
        ...(clearedEarly ? { resolvedClearedEarly: true } : {}),
      });
      failed.push({ fpid: state.fpid, teamId: winner.teamId });
    } else if (stillEligible && winner && drop) {
      const waiverPosition = positions.get(winner.teamId);
      const finishBy = moveFinishBy(
        timingPlatform,
        cycle,
        droppedAtByFpid.get(state.fpid),
        weeklyRunAt,
      );
      if (finishBy !== undefined) {
        runFinishBy = runFinishBy === undefined ? finishBy : Math.min(runFinishBy, finishBy);
      }
      await ctx.db.patch(state._id, {
        leadingTeamId: winner.teamId,
        resolvedWinnerTeamId: winner.teamId,
        resolvedPrice: state.currentPrice,
        resolvedAt: now,
        ...("openSpot" in drop ? { resolvedOpenSpot: true } : { resolvedDropFpid: drop.dropFpid }),
        ...(ranked.tie ? { resolvedByTie: true } : {}),
        ...(ranked.onWaiver
          ? {
              resolvedOnWaiver: true,
              ...(waiverPosition !== undefined ? { resolvedWaiverPosition: waiverPosition } : {}),
            }
          : {}),
        ...(finishBy !== undefined ? { resolvedFinishBy: finishBy } : {}),
        ...(clearedEarly ? { resolvedClearedEarly: true } : {}),
      });
      const ledgerEntryId = await recordAward(ctx, {
        cycle,
        teamId: winner.teamId,
        fpid: state.fpid,
        price: state.currentPrice,
        mode: faabMode,
        now,
      });
      // The commissioner makes the move on the platform by hand; the
      // transactions poll checks it landed (story 96, moveChecks.ts).
      if (checkMoves) {
        await createMoveCheck(ctx, {
          cycle,
          fpid: state.fpid,
          teamId: winner.teamId,
          price: state.currentPrice,
          drop,
          ledgerEntryId,
          now,
        });
      }

      // A locked player (a daily run's, or a drop pinned to the weekly run)
      // stays winnable after clearing Yahoo waivers as long as no one has
      // added the player, so the win stands - but any manager can add a
      // free agent, so the commissioner hears about it first.
      if (clearedEarly) {
        const name = await playerName(state.fpid);
        warnings.push(
          `${name} cleared waivers on Yahoo before this run closed and is a free agent there ` +
            `now. Add ${name} to ${teamNameById.get(winner.teamId) ?? "the winning team"} on ` +
            "Yahoo first: any manager can pick up a free agent.",
        );
      }

      // A tied team with no waiver position never had the option to apply
      // one - the commissioner hears about it.
      if (ranked.tie) {
        const unpositioned = ranked.sorted
          .filter((bid) => bid.maxBid === winner.maxBid && positions.get(bid.teamId) === undefined)
          .map((bid) => teamNameById.get(bid.teamId) ?? "A team");
        if (unpositioned.length > 0) {
          warnings.push(
            `${await playerName(state.fpid)} ended in a tie, and ` +
              `${unpositioned.join(", ")} couldn't apply a waiver: no waiver position. ` +
              "Set the waiver order in Settings.",
          );
        }
      }
      // Only a win on an applied waiver moves the order; a tie won by
      // bidding first doesn't.
      if (ranked.onWaiver) {
        orderAfter = await moveToBottom(ctx, season._id, winner.teamId);
        positions = await loadWaiverPositions(ctx, season._id);
      }
    } else {
      // Voided - the player cleared waivers (or was never bid on) before
      // close. resolvedAt alone (no winner) marks "checked, no result" -
      // distinct from a row that was never reached by close at all.
      await ctx.db.patch(state._id, {
        resolvedAt: now,
        ...(clearedEarly ? { resolvedClearedEarly: true } : {}),
      });
    }
  }

  // Used drops leave their teams' lists.
  await drops.flush();
  const rostersConfirmed = await rostersConfirmedForClose(ctx, season, now);
  await ctx.db.patch(cycleId, {
    status: "closed",
    ...(rostersConfirmed ? {} : { rostersUnconfirmed: true }),
    ...(runFinishBy !== undefined ? { finishBy: runFinishBy } : {}),
  });

  // The cycle's locked fpids (a daily run's or manual cycle's players, or
  // drops pinned to the weekly cycle) are freed back to the pool the
  // instant it closes.
  for (const lock of lockRows) {
    await ctx.db.delete(lock._id);
  }

  // Failed wins go into the next run - after this run's own locks are gone.
  const target = await carryFailedWins(
    ctx,
    season._id,
    failed.map(({ fpid }) => fpid),
    now,
  );
  for (const { fpid, teamId } of failed) {
    const name = await playerName(fpid);
    const team = teamNameById.get(teamId) ?? "A team";
    if (!target) {
      warnings.push(
        `${team}'s win on ${name} failed: no drop left. ${name} is back in the player pool.`,
      );
      continue;
    }
    warnings.push(
      `${team}'s win on ${name} failed: no drop left. ${name} moves to the ${target.runDate} run.` +
        (season.yahooLeagueKey
          ? ` Extend ${name}'s waiver date on Yahoo so the player stays on waivers until then.`
          : ""),
    );
  }

  if (orderAfter || warnings.length > 0) {
    await ctx.db.patch(cycleId, {
      ...(orderAfter ? { waiverOrderBefore: orderBefore, waiverOrderAfter: orderAfter } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  }

  // Two applied waivers on one max in another open run may rank the other
  // way now.
  if (orderAfter) await rerankOpenAuctions(ctx, season._id, now);

  // Wins took open spots and drops, and a re-rank may have moved leads:
  // every team's bids in the runs still open get their drops re-checked.
  await revalidateTeamsDrops(
    ctx,
    season,
    teams.map((t) => t._id),
    now,
  );

  // Story 112: this league's closes are working (a failure is recorded by
  // the action that ran the close - this transaction keeps nothing then).
  await recordJobResult(ctx, { seasonId: season._id, job: "close", ok: true, cycleId }, now);

  // Story 106: results for every team that bid and the commissioner's
  // alerts, written by their own job after this close commits.
  await scheduleRunClosedAlerts(ctx, cycleId);
}

// What platformSync.ts's closeCycleWithSync runs once the platform sync
// is done (every scheduled close, see scheduleCycleClose). onlyIfDue skips
// a cycle whose close moved later in the meantime. No auth check - only
// ever invoked by our own scheduler.
export const closeCycle = internalMutation({
  args: { cycleId: v.id("faAuctionCycles"), onlyIfDue: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<void> => {
    if (args.onlyIfDue) {
      const cycle = await ctx.db.get(args.cycleId);
      if (!cycle || cycle.closesAt > Date.now()) return;
    }
    await closeCycleHandler(ctx, args.cycleId);
  },
});

// The cycle backstop for one league: ensure there's an open, non-expired
// WEEKLY cycle (daily runs and manual cycles are created on their own,
// out-of-band - see drops.ts and startManualAuctionCycle below). The
// scheduler call below is what actually fires each cycle's close precisely
// on time; this is the self-healing backstop (same philosophy as this
// codebase's other syncs) in case a scheduled job was somehow lost - now
// generalized to self-heal ANY open cycle's type, since a lost close job
// could in principle happen to a dedicated cycle too. One transaction per
// league (ensureAuctionCycles below), so one league's failure can't stop
// another's, and each records how it went (story 112).
export const ensureSeasonCycles = internalMutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<void> => {
    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (!settings?.enabled) return;
    const now = Date.now();

    const openCycles = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_status", (q) =>
        q.eq("seasonId", settings.seasonId).eq("status", "open"),
      )
      .collect();

    // Story 120: no capping to the stop here. Runs the calendar starts
    // already close by it (canStartRun below), and a stop the commissioner
    // saves pulls open runs in once, then (calendar.ts). Capping on every
    // tick would cut short commissioner-started runs and anti-snipe
    // extensions.

    let weeklyStillOpen = false;
    for (const cycle of openCycles) {
      if (cycle.closesAt > now) {
        if ((cycle.type ?? "weekly") === "weekly") weeklyStillOpen = true;
        continue;
      }
      // Its close job is syncing the platform first - give it time.
      if (now - cycle.closesAt < MISSED_CLOSE_GRACE_MS) {
        if ((cycle.type ?? "weekly") === "weekly") weeklyStillOpen = true;
        continue;
      }
      // Expired but still "open" - the scheduler missed it. Close it now
      // (with no fresh sync, so likely "rosters not confirmed").
      await closeCycleHandler(ctx, cycle._id);
    }

    // Story 120: a new weekly run only while bidding is open (after the
    // opening, not paused, before the stop) and only if it closes by the
    // stop - never one that runs past it.
    const closesAt = nextWeeklyOccurrence(
      now,
      settings.closeWeekday,
      settings.closeHour,
      settings.closeMinute,
      settings.timeZone,
    );
    if (!weeklyStillOpen && canStartRun(settings, now, closesAt)) {
      const cycleId = await ctx.db.insert("faAuctionCycles", {
        seasonId: settings.seasonId,
        type: "weekly",
        opensAt: now,
        closesAt,
        status: "open",
      });
      const jobId = await scheduleCycleClose(ctx, cycleId, closesAt);
      await ctx.db.patch(cycleId, { closeJobId: jobId });
      await scheduleWaiverSettingsCheck(ctx, settings.seasonId);
    }

    await recordJobResult(ctx, { seasonId: settings.seasonId, job: "cycleBackstop", ok: true }, now);
  },
});

// Cron-driven (see convex/crons.ts): ensureSeasonCycles for every season
// with the auction enabled. A league whose backstop throws keeps none of
// that transaction's writes, so its failure is recorded from here.
export const ensureAuctionCycles = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const seasons = await ctx.runQuery(
      internal.infinileague.auction.waiverSync.listEnabledAuctionSeasons,
      {},
    );
    const failures: JobResult[] = [];
    for (const season of seasons) {
      try {
        await ctx.runMutation(internal.infinileague.auction.cycles.ensureSeasonCycles, {
          seasonId: season._id,
        });
      } catch (error) {
        console.error(`Auction cycle backstop failed for season ${season._id}:`, error);
        failures.push({
          seasonId: season._id,
          job: "cycleBackstop",
          ok: false,
          error: errorMessage(error),
        });
      }
    }
    if (failures.length > 0) {
      await ctx.runMutation(internal.infinileague.auction.jobHealth.recordJobResults, {
        results: failures,
      });
    }
  },
});

// One-off migration: backfill `type: "weekly"` onto every faAuctionCycles
// row that predates the field (every row that existed before this feature -
// "weekly" was the only kind of cycle back then). Run once via `npx convex
// run infinileague/auction/cycles:backfillCycleTypes` after deploying the
// schema change, before tightening `type` to required in a follow-up
// deploy. Safe to re-run - a no-op once every row has a type.
export const backfillCycleTypes = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ patched: number }> => {
    const cycles = await ctx.db.query("faAuctionCycles").collect();
    let patched = 0;
    for (const cycle of cycles) {
      if (cycle.type === undefined) {
        await ctx.db.patch(cycle._id, { type: "weekly" });
        patched++;
      }
    }
    return { patched };
  },
});

// startManualAuctionCycle's write path - creates a cycle
// scoped to a fixed, explicit set of fpids and locks each one via
// faAuctionFpidCycles so it's excluded from the weekly pool and rejected by
// any other attempt to scope it into a second cycle. Callers must have
// already validated every fpid is unrostered and not already locked -
// this only re-asserts the lock check transactionally (the actual race
// guard), it does not re-check roster status.
export async function openDedicatedCycleHandler(
  ctx: MutationCtx,
  args: {
    seasonId: Id<"seasons">;
    type: "manual";
    fpids: number[];
    durationMs: number;
  },
): Promise<Id<"faAuctionCycles">> {
  for (const fpid of args.fpids) {
    const existingLock = await ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_season_fpid", (q) =>
        q.eq("seasonId", args.seasonId).eq("fpid", fpid),
      )
      .unique();
    if (existingLock) {
      throw new Error(
        `Player #${fpid} is already part of another open bid cycle.`,
      );
    }
  }

  const now = Date.now();
  const closesAt = now + args.durationMs;
  const cycleId = await ctx.db.insert("faAuctionCycles", {
    seasonId: args.seasonId,
    type: args.type,
    opensAt: now,
    closesAt,
    status: "open",
  });
  for (const fpid of args.fpids) {
    await ctx.db.insert("faAuctionFpidCycles", {
      seasonId: args.seasonId,
      fpid,
      cycleId,
    });
  }
  const jobId = await scheduleCycleClose(ctx, cycleId, closesAt);
  await ctx.db.patch(cycleId, { closeJobId: jobId });
  await scheduleWaiverSettingsCheck(ctx, args.seasonId);
  return cycleId;
}

// Commissioner-only manual override, mainly for testing: opens a WEEKLY
// cycle right now instead of waiting for the next scheduled closeWeekday/
// closeHour, with a commissioner-chosen duration rather than the real
// weekly schedule. Independent of faAuctionSettings.enabled - a
// commissioner should be able to spin up a one-off test window without
// first turning on the recurring weekly cron behavior that flag gates.
// Distinct from startManualAuctionCycle below (mechanism 3), which scopes a
// dedicated cycle to specific players rather than opening the weekly one -
// only ONE open weekly cycle is ever allowed per season, but it can coexist
// with any number of open dedicated cycles.
export const openAuctionCycleNow = mutation({
  args: { seasonId: v.id("seasons"), durationMinutes: v.number() },
  handler: async (ctx, args): Promise<Id<"faAuctionCycles">> => {
    await requireSeasonOwner(ctx, args.seasonId);
    if (!Number.isFinite(args.durationMinutes) || args.durationMinutes <= 0) {
      throw new Error("Duration must be a positive number of minutes.");
    }

    const existingOpen = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_type_status", (q) =>
        q.eq("seasonId", args.seasonId).eq("type", "weekly").eq("status", "open"),
      )
      .first();
    if (existingOpen) {
      throw new Error(
        "There's already an open auction cycle - close it first if you want to start a fresh one.",
      );
    }

    const now = Date.now();
    const closesAt = now + args.durationMinutes * 60 * 1000;
    const cycleId = await ctx.db.insert("faAuctionCycles", {
      seasonId: args.seasonId,
      type: "weekly",
      opensAt: now,
      closesAt,
      status: "open",
    });
    const jobId = await scheduleCycleClose(ctx, cycleId, closesAt);
    await ctx.db.patch(cycleId, { closeJobId: jobId });
    await scheduleWaiverSettingsCheck(ctx, args.seasonId);
    return cycleId;
  },
});

// Commissioner-only manual override: closes a cycle now rather than waiting
// for closesAt. Like every close, it syncs the platform first: closesAt
// moves to now (bidding stops) and the close job runs right away, so the
// cycle reads closed a few seconds later. With no `cycleId`, targets the
// open weekly cycle (today's only caller, the Players tab's "Close now"
// button, never passes one). A `cycleId` targets a specific dedicated cycle instead - for a
// future commissioner UI that wants to end a playerDrop/manual cycle early
// without touching the weekly one.
export const closeAuctionCycleNow = mutation({
  args: { seasonId: v.id("seasons"), cycleId: v.optional(v.id("faAuctionCycles")) },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);

    let cycle: Doc<"faAuctionCycles"> | null;
    if (args.cycleId) {
      cycle = await ctx.db.get(args.cycleId);
      if (!cycle || cycle.seasonId !== args.seasonId || cycle.status !== "open") {
        throw new Error("That cycle isn't currently open.");
      }
    } else {
      cycle = await ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_type_status", (q) =>
          q.eq("seasonId", args.seasonId).eq("type", "weekly").eq("status", "open"),
        )
        .first();
      if (!cycle) {
        throw new Error("There's no open auction cycle to close.");
      }
    }

    if (cycle.closeJobId) {
      await ctx.scheduler.cancel(cycle.closeJobId);
    }
    const now = Date.now();
    const closeJobId = await scheduleCycleClose(ctx, cycle._id, now);
    await ctx.db.patch(cycle._id, { closesAt: now, closeJobId });
  },
});

// Commissioner-only (mechanism 3): hand-pick one or more players and start
// a dedicated bid cycle for them, for a custom duration - bid parameters
// (minIncrement/startingBid) reuse the season's existing faAuctionSettings,
// same as any other cycle (see bids.ts's placeBid, which doesn't
// distinguish cycle type when reading those). Who may be picked is
// eligibility.ts's rule (story 90): on Sleeper any unrostered, unlocked
// player; on Yahoo only players on Yahoo's waiver list. ESPN isn't
// supported yet.
export const startManualAuctionCycle = mutation({
  args: {
    seasonId: v.id("seasons"),
    fpids: v.array(v.number()),
    durationMinutes: v.number(),
  },
  handler: async (ctx, args): Promise<Id<"faAuctionCycles">> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const platform = manualCyclePlatform(season);
    if (platform === null) {
      throw new Error("Manual bid cycles are only available for Sleeper and Yahoo leagues.");
    }
    const fpids = [...new Set(args.fpids)];
    if (fpids.length === 0) {
      throw new Error("Select at least one player.");
    }
    if (!Number.isFinite(args.durationMinutes) || args.durationMinutes <= 0) {
      throw new Error("Duration must be a positive number of minutes.");
    }

    const problems = await findManualPickProblems(ctx, season, platform, fpids);
    if (problems.size > 0) {
      const namesWith = async (problem: ManualPickProblem) => {
        const names: string[] = [];
        for (const [fpid, p] of problems) {
          if (p !== problem) continue;
          const player = await ctx.db
            .query("players")
            .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
            .first();
          names.push(player?.name ?? `Player #${fpid}`);
        }
        return names;
      };
      const lines: string[] = [];
      const rostered = await namesWith("rostered");
      if (rostered.length > 0) lines.push(`On a roster: ${rostered.join(", ")}.`);
      const locked = await namesWith("locked");
      if (locked.length > 0) lines.push(`Already in another open bid cycle: ${locked.join(", ")}.`);
      const notOnWaivers = await namesWith("notOnWaivers");
      if (notOnWaivers.length > 0) {
        lines.push(`Not on Yahoo's waiver list: ${notOnWaivers.join(", ")}.`);
      }
      throw new Error(`These players can't go in a bid cycle. ${lines.join(" ")}`);
    }

    return await openDedicatedCycleHandler(ctx, {
      seasonId: args.seasonId,
      type: "manual",
      fpids,
      durationMs: args.durationMinutes * 60 * 1000,
    });
  },
});

// Story 102: the viewer's own bid on a closed auction - their own team's
// max only (displayTeamIds), never another team's, even for the
// commissioner. won/lost/failed/voided is from that team's side.
export interface MyAuctionResult {
  teamName: string;
  maxBid: number;
  outcome: "won" | "lost" | "failed" | "voided";
}

export interface AuctionResultRow {
  cycleId: Id<"faAuctionCycles">;
  closesAt: number;
  // The run's kind ("weekly", "daily", ...), for the per-run header.
  cycleType: CycleType;
  fpid: number;
  playerName: string | null;
  position: string | null;
  // How many teams bid (public, like on the open board).
  bidCount: number;
  // Null when none of the viewer's own teams bid on this player.
  mine: MyAuctionResult | null;
  winnerTeamName: string | null;
  price: number | null;
  // How the win was decided - null for a voided result.
  howWon: "onlyBid" | "outbid" | "tieBidFirst" | "tieWaiver" | null;
  // The winner's waiver spot when it won on waiver.
  waiverPosition: number | null;
  // The roster move the win used - shown once the run closes, since the
  // move happens on the platform anyway: the player dropped, or an open
  // spot. Both null for a voided or failed result.
  dropPlayerName: string | null;
  usedOpenSpot: boolean;
  // A win that failed at close: the team with the top bid, and why.
  failedTeamName: string | null;
  failure: "noDrop" | null;
  // Story 89 (Yahoo only): the player cleared waivers on the platform
  // before the run closed. Shown to everyone, like a voided result.
  clearedEarly: boolean;
  // Commissioner only (null for everyone else): when this win has to be
  // applied on the platform - the player clears waivers there then.
  finishBy: number | null;
  // Story 97: the commissioner voided this win - the team that had won it
  // (price keeps what it was) and when. No one gets the player; the run's
  // history (listRunReports' corrections) says who, why and where he went.
  voidedTeamName: string | null;
  voidedAt: number | null;
}

// Resolved cycles' results, newest cycle first - infinifaab's Results tab.
export const listResults = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<AuctionResultRow[]> => {
    const { isCommissioner, displayTeamIds } = await requireSeasonParticipant(
      ctx,
      args.seasonId,
    );
    const closedCycles = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_status", (q) =>
        q.eq("seasonId", args.seasonId).eq("status", "closed"),
      )
      .collect();
    closedCycles.sort((a, b) => b.closesAt - a.closesAt);
    const ownTeams = (
      await Promise.all(displayTeamIds.map((teamId) => ctx.db.get(teamId)))
    ).filter((team): team is Doc<"seasonTeams"> => team !== null);

    const rows: AuctionResultRow[] = [];
    for (const cycle of closedCycles) {
      const stateRows = await ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
        .collect();
      // The viewer's own teams' bids in this run, by player - one indexed
      // read per own team (usually one).
      const myBids = new Map<number, { team: Doc<"seasonTeams">; maxBid: number }>();
      for (const team of ownTeams) {
        const bids = await ctx.db
          .query("faAuctionBids")
          .withIndex("by_cycle_team", (q) => q.eq("cycleId", cycle._id).eq("teamId", team._id))
          .collect();
        for (const bid of bids) {
          if (!myBids.has(bid.fpid)) myBids.set(bid.fpid, { team, maxBid: bid.maxBid });
        }
      }
      for (const state of stateRows) {
        if (state.resolvedAt === undefined) continue;
        const player = await ctx.db
          .query("players")
          .withIndex("by_fpid", (q) => q.eq("fpid", state.fpid))
          .first();
        const winnerTeam =
          state.resolvedWinnerTeamId !== undefined
            ? await ctx.db.get(state.resolvedWinnerTeamId)
            : null;
        const dropPlayer =
          state.resolvedDropFpid !== undefined && state.resolvedVoidedTeamId === undefined
            ? await ctx.db
                .query("players")
                .withIndex("by_fpid", (q) => q.eq("fpid", state.resolvedDropFpid!))
                .first()
            : null;
        const failedTeam =
          state.resolvedFailedTeamId !== undefined
            ? await ctx.db.get(state.resolvedFailedTeamId)
            : null;
        const voidedTeam =
          state.resolvedVoidedTeamId !== undefined
            ? await ctx.db.get(state.resolvedVoidedTeamId)
            : null;
        const voided = state.resolvedVoidedTeamId !== undefined;
        const myBid = myBids.get(state.fpid);
        const mine: MyAuctionResult | null = myBid
          ? {
              teamName: myBid.team.name,
              maxBid: myBid.maxBid,
              outcome:
                state.resolvedVoidedTeamId === myBid.team._id
                  ? "voided"
                  : state.resolvedFailedTeamId === myBid.team._id
                    ? "failed"
                    : state.resolvedWinnerTeamId === myBid.team._id
                      ? "won"
                      : "lost",
            }
          : null;
        rows.push({
          cycleId: cycle._id,
          closesAt: cycle.closesAt,
          cycleType: cycle.type ?? "weekly",
          fpid: state.fpid,
          playerName: player?.name ?? null,
          position: player?.position ?? null,
          bidCount: state.bidCount,
          mine,
          winnerTeamName: winnerTeam?.name ?? null,
          price: state.resolvedPrice ?? null,
          howWon:
            state.resolvedWinnerTeamId === undefined
              ? null
              : state.resolvedOnWaiver
                ? "tieWaiver"
                : state.resolvedByTie
                  ? "tieBidFirst"
                  : state.bidCount === 1
                    ? "onlyBid"
                    : "outbid",
          waiverPosition: state.resolvedWaiverPosition ?? null,
          dropPlayerName:
            state.resolvedDropFpid !== undefined && !voided
              ? (dropPlayer?.name ?? `Player #${state.resolvedDropFpid}`)
              : null,
          usedOpenSpot: !voided && (state.resolvedOpenSpot ?? false),
          failedTeamName: failedTeam?.name ?? null,
          failure: state.resolvedFailure ?? null,
          clearedEarly: state.resolvedClearedEarly ?? false,
          finishBy: isCommissioner && !voided ? (state.resolvedFinishBy ?? null) : null,
          voidedTeamName: voided ? (voidedTeam?.name ?? "Removed team") : null,
          voidedAt: state.resolvedVoidedAt ?? null,
        });
      }
    }
    return rows;
  },
});

export interface AuctionRunReport {
  cycleId: Id<"faAuctionCycles">;
  closesAt: number;
  // Team names first to last, when a win on waiver moved the order in this
  // run.
  waiverOrderBefore: string[] | null;
  waiverOrderAfter: string[] | null;
  // Commissioner only - empty for everyone else.
  warnings: string[];
  // False when the league's platform sync right before close didn't work:
  // results stand, but no one checked that the winners were still
  // unrostered on the platform.
  rostersConfirmed: boolean;
  // Commissioner only (null for everyone else), story 89: when the run's
  // first win has to be applied on the platform. Doesn't by itself put a
  // run in this list - the commissioner report (stories 94/95) reads it.
  finishBy: number | null;
  // Story 97: the commissioner's corrections to this run, oldest first -
  // who made each and when. Managers see voids and their own teams'
  // adjustments (lib/auctionCorrections.ts).
  corrections: CorrectionRow[];
}

// Each closed run's waiver order change, warnings and "rosters not
// confirmed" mark, for the Results tab (which wins were on waiver is on
// each result row - listResults' howWon). Runs with none of these are left
// out.
export const listRunReports = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<AuctionRunReport[]> => {
    const viewer = await requireSeasonParticipant(ctx, args.seasonId);
    const { isCommissioner } = viewer;
    const closedCycles = await ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_status", (q) =>
        q.eq("seasonId", args.seasonId).eq("status", "closed"),
      )
      .collect();
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    const nameById = new Map(teams.map((t) => [t._id, t.name]));
    const names = (ids: Id<"seasonTeams">[] | undefined) =>
      ids ? ids.map((id) => nameById.get(id) ?? "Removed team") : null;
    const correctionsByCycle = new Map<string, CorrectionRow[]>();
    for (const row of await listVisibleCorrections(ctx, args.seasonId, viewer, teams)) {
      if (row.cycleId === null) continue;
      const list = correctionsByCycle.get(row.cycleId) ?? [];
      list.push(row);
      correctionsByCycle.set(row.cycleId, list);
    }

    return closedCycles
      .map((cycle) => ({
        cycleId: cycle._id,
        closesAt: cycle.closesAt,
        waiverOrderBefore: names(cycle.waiverOrderBefore),
        waiverOrderAfter: names(cycle.waiverOrderAfter),
        warnings: isCommissioner ? (cycle.warnings ?? []) : [],
        rostersConfirmed: cycle.rostersUnconfirmed !== true,
        finishBy: isCommissioner ? (cycle.finishBy ?? null) : null,
        corrections: correctionsByCycle.get(cycle._id) ?? [],
      }))
      .filter(
        (report) =>
          report.waiverOrderAfter !== null ||
          report.warnings.length > 0 ||
          !report.rostersConfirmed ||
          report.corrections.length > 0,
      )
      .sort((a, b) => b.closesAt - a.closesAt);
  },
});
