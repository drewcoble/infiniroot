import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { scheduleClosingSoonAlert } from "./alerts";

/**
 * How an InfiniFaab cycle close is scheduled and whether its rosters count
 * as confirmed (story 91) - shared by cycles.ts, bids.ts (anti-snipe),
 * drops.ts (daily runs) and platformSync.ts, kept here so none of them has
 * to import another's Convex functions.
 */

// A close's rosters count as confirmed only on a clean platform sync this
// recent - the sync closeCycleWithSync runs right before it, in practice.
export const CONFIRM_WINDOW_MS = 5 * 60 * 1000;

// A close this long after closesAt didn't come from the run's own close job
// on time - the job itself ran late, or the backstop (platformSync.ts's
// CLOSE_BACKSTOP_MS, 5 minutes) or ensureAuctionCycles closed it. The run report tells the commissioner
// (story 112). A normal close, sync included, takes seconds.
export const LATE_CLOSE_MS = 4 * 60 * 1000;

// The run report's note for such a close. Worded for both ways it happens:
// the close job itself ran late, or it didn't finish and the backup check
// closed the run (story 196).
export const LATE_CLOSE_WARNING =
  "This run closed late: its scheduled close ran late or didn't finish, " +
  "so the run closed after its close time.";

export function isPlatformLinked(season: Doc<"seasons">): boolean {
  return Boolean(season.yahooLeagueKey || season.sleeperLeagueId || season.espnLeagueId);
}

export async function readPlatformSyncRow(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionPlatformSync"> | null> {
  return await ctx.db
    .query("faAuctionPlatformSync")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
}

// The last sync worked and finished within windowMs of now.
export function syncedCleanlyWithin(
  row: Doc<"faAuctionPlatformSync"> | null,
  now: number,
  windowMs: number,
): boolean {
  return (
    row !== null &&
    row.failingSince === undefined &&
    row.lastSyncedAt !== undefined &&
    now - row.lastSyncedAt <= windowMs
  );
}

// closeCycle's verdict: false only for a platform-linked league whose last
// sync failed or is older than CONFIRM_WINDOW_MS. A league with no
// platform has nothing to confirm against.
export async function rostersConfirmedForClose(
  ctx: Pick<QueryCtx, "db">,
  season: Doc<"seasons">,
  now: number,
): Promise<boolean> {
  if (!isPlatformLinked(season)) return true;
  return syncedCleanlyWithin(
    await readPlatformSyncRow(ctx, season._id),
    now,
    CONFIRM_WINDOW_MS,
  );
}

// Schedules a cycle's close for `at` - always through platformSync.ts's
// closeCycleWithSync, so every close runs on rosters synced right before
// it. Returns the job id to store as closeJobId (an anti-snipe extension
// cancels it).
export async function scheduleCycleClose(
  ctx: MutationCtx,
  cycleId: Id<"faAuctionCycles">,
  at: number,
): Promise<Id<"_scheduled_functions">> {
  // The run's closing-soon alerts (story 106), an hour before.
  await scheduleClosingSoonAlert(ctx, cycleId, at);
  return await ctx.scheduler.runAt(
    at,
    internal.infinileague.auction.platformSync.closeCycleWithSync,
    { cycleId },
  );
}

// Re-checks the league's waiver settings against InfiniFaab's
// recommendations when a run opens (story 86 - infinileague/auction/
// settingsCheck.ts's refreshWaiverSettings). Opening is a mutation and
// can't wait on the platform, so the read runs right after it, and is
// skipped when a roster sync just read the settings. Every place that
// opens a run calls this.
export async function scheduleWaiverSettingsCheck(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<void> {
  const season = await ctx.db.get(seasonId);
  if (!season || !isPlatformLinked(season)) return;
  await ctx.scheduler.runAfter(
    0,
    internal.infinileague.auction.settingsCheck.refreshWaiverSettings,
    { seasonId },
  );
}
