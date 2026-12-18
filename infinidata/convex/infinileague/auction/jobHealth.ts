import { v, type Infer } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import { internalMutation, query, type MutationCtx, type QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

/**
 * How InfiniFaab's scheduled jobs are doing, per league (story 112). A close,
 * roster sync, drop check, waiver refresh or cycle backstop that fails
 * during the season means a wrong or missing result, so each records its
 * outcome in faAuctionJobHealth (schema.ts):
 *
 * - rosterSync: platformSync.ts's recordSyncResult, every sync.
 * - close: a run's scheduled close. A success is recorded inside the close
 *   itself (cycles.ts's closeCycleHandler); a failure by the action that
 *   ran it (platformSync.ts's closeCycleWithSync), since a failed mutation
 *   keeps none of its writes.
 * - dropDetection / waiverRefresh: once per cron run, every league's
 *   outcome in one recordJobResults call.
 * - cycleBackstop: ensureAuctionCycles, one transaction per league.
 *
 * Who hears about it: the admin view (listFailingAuctionJobs) lists every
 * failing job with its raw error. The commissioner's Dashboard
 * (platformSync.ts's getPlatformSyncStatus) gets a plain notice for the
 * failing jobs that affect their league, never the raw error. Roster sync
 * failures already have their own Dashboard notice, so they're left out of
 * that list.
 *
 * A row clears only on that job's next success, and a league whose auction
 * is off (or whose season is gone) runs no jobs. So turning the auction off
 * or on deletes the season's rows (clearSeasonJobHealth, settings.ts), so
 * does deleting the season (leagues.ts's deleteOneSeason), and both views
 * skip seasons whose auction is off or gone (story 196).
 */

export const auctionJobValidator = v.union(
  v.literal("rosterSync"),
  v.literal("close"),
  v.literal("dropDetection"),
  v.literal("waiverRefresh"),
  v.literal("cycleBackstop"),
);
export type AuctionJob = Infer<typeof auctionJobValidator>;

const MAX_ERROR_LENGTH = 500;
// Bounds the reads: one row per job per league, a handful of jobs.
const MAX_SEASON_ROWS = 20;
// Auction leagues are a handful; this only bounds the admin read.
const MAX_FAILING_ROWS = 500;

// How many failures in a row before the commissioner is told. The 20-minute
// polls hit a provider's rate limit or a blip now and then and recover by
// the next run, so those wait for three in a row (about an hour). A close
// or the cycle backstop failing is never a blip.
const NOTIFY_AFTER_FAILURES: Record<AuctionJob, number> = {
  rosterSync: 1,
  close: 1,
  cycleBackstop: 1,
  dropDetection: 3,
  waiverRefresh: 3,
};

export interface JobResult {
  seasonId: Id<"seasons">;
  job: AuctionJob;
  ok: boolean;
  error?: string;
  cycleId?: Id<"faAuctionCycles">;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJobRow(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
  job: AuctionJob,
): Promise<Doc<"faAuctionJobHealth"> | null> {
  return await ctx.db
    .query("faAuctionJobHealth")
    .withIndex("by_season_job", (q) => q.eq("seasonId", seasonId).eq("job", job))
    .unique();
}

// Records one job's outcome for one league, in the caller's transaction.
// A close that worked clears a failing close only when it's the same run,
// or the run that failed has closed since - another run closing fine says
// nothing about the one still stuck.
export async function recordJobResult(
  ctx: Pick<MutationCtx, "db">,
  result: JobResult,
  now: number = Date.now(),
): Promise<void> {
  const existing = await readJobRow(ctx, result.seasonId, result.job);
  if (result.ok) {
    let stillFailing = false;
    if (
      result.job === "close" &&
      existing?.failingSince !== undefined &&
      existing.cycleId !== undefined &&
      existing.cycleId !== result.cycleId
    ) {
      const failedCycle = await ctx.db.get(existing.cycleId);
      stillFailing = failedCycle !== null && failedCycle.status === "open";
    }
    if (!existing) {
      await ctx.db.insert("faAuctionJobHealth", {
        seasonId: result.seasonId,
        job: result.job,
        lastSuccessAt: now,
      });
    } else if (stillFailing) {
      await ctx.db.patch(existing._id, { lastSuccessAt: now });
    } else {
      // Patching a field to undefined removes it.
      await ctx.db.patch(existing._id, {
        lastSuccessAt: now,
        failingSince: undefined,
        consecutiveFailures: undefined,
        cycleId: undefined,
      });
    }
    return;
  }

  const error = (result.error ?? "Failed.").slice(0, MAX_ERROR_LENGTH);
  const failure = {
    lastErrorAt: now,
    lastError: error,
    ...(result.cycleId !== undefined ? { cycleId: result.cycleId } : {}),
  };
  if (!existing) {
    await ctx.db.insert("faAuctionJobHealth", {
      seasonId: result.seasonId,
      job: result.job,
      ...failure,
      failingSince: now,
      consecutiveFailures: 1,
    });
    return;
  }
  await ctx.db.patch(existing._id, {
    ...failure,
    failingSince: existing.failingSince ?? now,
    consecutiveFailures: (existing.consecutiveFailures ?? 0) + 1,
  });
}

// Deletes every job-health row for one season: the auction was turned off
// or on, or the season is being deleted (story 196). A handful of rows at
// most - one per job.
export async function clearSeasonJobHealth(
  ctx: Pick<MutationCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<void> {
  const rows = await ctx.db
    .query("faAuctionJobHealth")
    .withIndex("by_season_job", (q) => q.eq("seasonId", seasonId))
    .take(MAX_SEASON_ROWS);
  for (const row of rows) await ctx.db.delete(row._id);
}

// Whether a season's auction is on - a season that's gone counts as off.
async function auctionEnabled(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<boolean> {
  const settings = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  return settings?.enabled ?? false;
}

const jobResultValidator = v.object({
  seasonId: v.id("seasons"),
  job: auctionJobValidator,
  ok: v.boolean(),
  error: v.optional(v.string()),
  cycleId: v.optional(v.id("faAuctionCycles")),
});

// For actions: a cron run's outcomes for every league in one transaction.
export const recordJobResults = internalMutation({
  args: { results: v.array(jobResultValidator) },
  handler: async (ctx, args): Promise<void> => {
    const now = Date.now();
    for (const result of args.results) {
      // A league deleted mid-run has nothing left to report on.
      if ((await ctx.db.get(result.seasonId)) === null) continue;
      await recordJobResult(ctx, result, now);
    }
  },
});

// What the commissioner's Dashboard notice shows - no raw errors.
export interface FailingJobNotice {
  job: Exclude<AuctionJob, "rosterSync">;
  failingSince: number;
  // "close" only: which run didn't close, and when it was due.
  cycleType?: NonNullable<Doc<"faAuctionCycles">["type"]>;
  closesAt?: number;
}

// The jobs failing for this league long enough to tell its commissioner.
// Reads only failing rows (by_season_failing), so a routine success never
// re-runs the Dashboard. Nothing while the league's auction is off - its
// jobs don't run, so nothing would ever clear the notice.
export async function readFailingJobNotices(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<FailingJobNotice[]> {
  if (!(await auctionEnabled(ctx, seasonId))) return [];
  const rows = await ctx.db
    .query("faAuctionJobHealth")
    .withIndex("by_season_failing", (q) => q.eq("seasonId", seasonId).gt("failingSince", 0))
    .take(MAX_SEASON_ROWS);
  const notices: FailingJobNotice[] = [];
  for (const row of rows) {
    if (row.job === "rosterSync" || row.failingSince === undefined) continue;
    if ((row.consecutiveFailures ?? 1) < NOTIFY_AFTER_FAILURES[row.job]) continue;
    const notice: FailingJobNotice = { job: row.job, failingSince: row.failingSince };
    if (row.job === "close" && row.cycleId !== undefined) {
      const cycle = await ctx.db.get(row.cycleId);
      // Closed since by another path (the backstop) - nothing left to tell.
      if (cycle?.status === "closed") continue;
      if (cycle) {
        notice.cycleType = cycle.type ?? "weekly";
        notice.closesAt = cycle.closesAt;
      }
    }
    notices.push(notice);
  }
  // A close that keeps throwing makes the backstop fail too (it retries the
  // same close), so while a close notice is up the backstop's would only
  // repeat it. It shows again if the backstop still fails once the close
  // clears.
  const shown = notices.some((n) => n.job === "close")
    ? notices.filter((n) => n.job !== "cycleBackstop")
    : notices;
  return shown.sort((a, b) => a.failingSince - b.failingSince);
}

export interface FailingAuctionJobRow {
  id: Id<"faAuctionJobHealth">;
  seasonId: Id<"seasons">;
  leagueName: string;
  year: string | null;
  job: AuctionJob;
  failingSince: number;
  consecutiveFailures: number;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  cycleId: Id<"faAuctionCycles"> | null;
}

// Super-admin only: every failing job in every league whose auction is
// on. Rows for a league turned off or deleted before story 196 are left
// out rather than listed forever.
export const listFailingAuctionJobs = query({
  args: {},
  handler: async (ctx): Promise<FailingAuctionJobRow[]> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("You must be signed in.");
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user_id", (q) => q.eq("userId", userId))
      .unique();
    if (profile?.role !== "super-admin") {
      throw new Error("Only super-admins can see job health.");
    }

    const rows = await ctx.db
      .query("faAuctionJobHealth")
      .withIndex("by_failing", (q) => q.gt("failingSince", 0))
      .take(MAX_FAILING_ROWS);
    // Per season: its names, or null when its auction is off or it's gone.
    const leagueNames = new Map<
      Id<"seasons">,
      { leagueName: string; year: string | null } | null
    >();
    const result: FailingAuctionJobRow[] = [];
    for (const row of rows) {
      if (row.failingSince === undefined) continue;
      let names = leagueNames.get(row.seasonId);
      if (names === undefined) {
        const season = await ctx.db.get(row.seasonId);
        const league = season ? await ctx.db.get(season.leagueId) : null;
        names =
          season && (await auctionEnabled(ctx, row.seasonId))
            ? { leagueName: league?.name ?? "Deleted league", year: season.year ?? null }
            : null;
        leagueNames.set(row.seasonId, names);
      }
      if (names === null) continue;
      result.push({
        id: row._id,
        seasonId: row.seasonId,
        ...names,
        job: row.job,
        failingSince: row.failingSince,
        consecutiveFailures: row.consecutiveFailures ?? 1,
        lastSuccessAt: row.lastSuccessAt ?? null,
        lastErrorAt: row.lastErrorAt ?? null,
        lastError: row.lastError ?? null,
        cycleId: row.cycleId ?? null,
      });
    }
    return result;
  },
});
