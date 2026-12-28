import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonParticipant } from "../../lib/access";
import { runSleeperRosterSync } from "../../sleeper/league";
import { runYahooRosterSync } from "../../infinidraft/yahoo/league";
import { runEspnRosterSync } from "../../espn/league";
import { isPlatformLinked, readPlatformSyncRow, syncedCleanlyWithin } from "../../lib/auctionClose";
import type { WaiverProvider, WaiverReadings } from "../../lib/waiverSettingsCheck";
import {
  errorMessage,
  readFailingJobNotices,
  recordJobResult,
  type FailingJobNotice,
} from "./jobHealth";

/**
 * InfiniFaab's own platform sync (story 91). Rosters and platform FAAB spent
 * used to refresh only when someone opened InfiniLeague, so closeCycle's
 * "is this player still unrostered" re-check could run on stale rosters.
 *
 * - Every SYNC_INTERVAL (convex/crons.ts) each auction-enabled league's
 *   rosters sync from its platform, one scheduled action per league, spaced
 *   STAGGER_MS apart so commissioners' Yahoo calls don't all land at once.
 *   The provider syncs are the same ones InfiniLeague runs (they write
 *   rosterPlayers and faabSpent through convex/rosterSync.ts, which also
 *   settles pending awards for a league that mirrors FAAB on the platform -
 *   lib/faabLedger.ts). Yahoo uses the league owner's stored connection
 *   (withYahooToken), like the waiver sync.
 * - Every cycle close goes through closeCycleWithSync: it syncs rosters
 *   (and, on Yahoo, the waiver pool the weekly re-check reads) and then
 *   runs cycles.ts's closeCycle on that fresh data. A failed sync never
 *   stops the close - closeCycle marks the run "rosters not confirmed"
 *   instead (faAuctionCycles.rostersUnconfirmed).
 * - faAuctionPlatformSync records how it's going: Settings shows the last
 *   sync that worked, and the commissioner's Dashboard shows a notice
 *   (with Reconnect Yahoo when the token is dead) while syncs are failing.
 */

export const SYNC_INTERVAL_MINUTES = 30;
const STAGGER_MS = 15 * 1000;
// A scheduled sync skips a league that synced cleanly this recently - a
// close or a reconnect just did it.
const SCHEDULED_MIN_GAP_MS = 10 * 60 * 1000;
// Cycles closing together (a weekly and a manual run, say) share one sync
// that finished this recently rather than each calling the platform again.
const PRE_CLOSE_REUSE_MS = 60 * 1000;
// Auction leagues are a handful; this only bounds the read.
const MAX_SYNC_SEASONS = 500;
const MAX_ERROR_LENGTH = 500;
// How long after a close job starts its backstop close runs. Convex never
// retries a failed action, so if this job dies mid-sync (a crash, a
// timeout) the run would otherwise wait for ensureAuctionCycles' cron, 10
// to 25 minutes late. A scheduled mutation runs exactly once, and closeCycle
// is a no-op on a run that's already closed. Long enough that a normal
// sync (seconds) always finishes first.
export const CLOSE_BACKSTOP_MS = 5 * 60 * 1000;

// Cron entry (convex/crons.ts): one sync action per auction-enabled,
// platform-linked league, staggered. Only schedules - each league's sync
// is its own action, so one slow or failing league never holds up another
// and no single function does every league's work.
export const scheduleAuctionSyncs = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ scheduled: number }> => {
    const settingsRows = await ctx.db.query("faAuctionSettings").take(MAX_SYNC_SEASONS);
    let scheduled = 0;
    for (const settings of settingsRows) {
      if (!settings.enabled) continue;
      const season = await ctx.db.get(settings.seasonId);
      if (!season || !isPlatformLinked(season)) continue;
      await ctx.scheduler.runAfter(
        scheduled * STAGGER_MS,
        internal.infinileague.auction.platformSync.syncAuctionSeason,
        { seasonId: season._id, reason: "scheduled" },
      );
      scheduled += 1;
    }
    return { scheduled };
  },
});

// A reconnected (or newly connected) Yahoo account: sync that owner's
// auction leagues now, so the Dashboard notice clears without waiting for
// the next scheduled run. Scheduled by oauth.ts's saveTokens when there
// was no token on file before.
export const syncOwnerAuctionSeasons = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<void> => {
    const settingsRows = await ctx.db.query("faAuctionSettings").take(MAX_SYNC_SEASONS);
    let scheduled = 0;
    for (const settings of settingsRows) {
      if (!settings.enabled) continue;
      const season = await ctx.db.get(settings.seasonId);
      if (!season?.yahooLeagueKey) continue;
      const league = await ctx.db.get(season.leagueId);
      if (league?.ownerId !== args.userId) continue;
      await ctx.scheduler.runAfter(
        scheduled * STAGGER_MS,
        internal.infinileague.auction.platformSync.syncAuctionSeason,
        { seasonId: season._id, reason: "reconnect" },
      );
      scheduled += 1;
    }
  },
});

export const getSeasonForSync = internalQuery({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<{
    season: Doc<"seasons">;
    league: Doc<"leagues">;
    sync: Doc<"faAuctionPlatformSync"> | null;
  } | null> => {
    const season = await ctx.db.get(args.seasonId);
    if (!season) return null;
    const league = await ctx.db.get(season.leagueId);
    if (!league) return null;
    return { season, league, sync: await readPlatformSyncRow(ctx, args.seasonId) };
  },
});

export const recordSyncResult = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    ok: v.boolean(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<void> => {
    // A sync that was running when its league was deleted: writing now
    // would leave a row behind for a season that's gone (story 264).
    if ((await ctx.db.get(args.seasonId)) === null) return;
    const now = Date.now();
    const existing = await readPlatformSyncRow(ctx, args.seasonId);
    const error = (args.error ?? "Sync failed.").slice(0, MAX_ERROR_LENGTH);
    // Story 112's per-job record (the admin view) - this row stays the
    // source for closes and the Dashboard's sync notice.
    await recordJobResult(
      ctx,
      { seasonId: args.seasonId, job: "rosterSync", ok: args.ok, error },
      now,
    );
    if (!existing) {
      await ctx.db.insert("faAuctionPlatformSync", {
        seasonId: args.seasonId,
        lastAttemptAt: now,
        ...(args.ok ? { lastSyncedAt: now } : { failingSince: now, lastError: error }),
      });
      return;
    }
    // Patching a field to undefined removes it.
    await ctx.db.patch(
      existing._id,
      args.ok
        ? { lastSyncedAt: now, lastAttemptAt: now, failingSince: undefined, lastError: undefined }
        : { lastAttemptAt: now, failingSince: existing.failingSince ?? now, lastError: error },
    );
  },
});

// The provider sync itself - the same dispatch infiniyoffs' refresh uses.
// Before a close, Yahoo's waiver pool syncs too: the weekly cycle's
// re-check reads it (eligibility.ts). The scheduled run leaves that to the
// waiver cron, which already runs more often (convex/crons.ts).
// Each sync also stores the league's waiver settings as read, for the
// settings check (settingsCheck.ts, story 86). That write is a nice-to-have
// on the side: if it fails, it's logged and the last readings stay in
// place, so it can never turn a good roster sync into a failed one (which
// would mark the next close "rosters not confirmed" - story 208).
async function runPlatformSync(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
  includeWaivers: boolean,
): Promise<void> {
  const record = async (provider: WaiverProvider, readings: WaiverReadings): Promise<void> => {
    try {
      await ctx.runMutation(internal.infinileague.auction.settingsCheck.recordWaiverReadings, {
        seasonId: season._id,
        provider,
        readings,
      });
    } catch (error) {
      console.error(
        `InfiniFaab waiver settings write failed for season ${season._id}: ${errorMessage(error)}`,
      );
    }
  };
  if (season.yahooLeagueKey) {
    const { waiverReadings } = await runYahooRosterSync(ctx, season, league);
    await record("yahoo", waiverReadings);
    if (includeWaivers) {
      await ctx.runAction(internal.infinidraft.yahoo.waivers.syncYahooWaiverPlayers, {
        seasonId: season._id,
      });
    }
  } else if (season.sleeperLeagueId) {
    const { waiverReadings } = await runSleeperRosterSync(ctx, season);
    await record("sleeper", waiverReadings);
  } else if (season.espnLeagueId) {
    const { waiverReadings } = await runEspnRosterSync(ctx, season);
    await record("espn", waiverReadings);
  }
}

const syncReason = v.union(v.literal("scheduled"), v.literal("preClose"), v.literal("reconnect"));

// One league's sync, recording the outcome. Never throws - returns whether
// the league's rosters are fresh (true also when there was nothing to do).
async function syncSeason(
  ctx: ActionCtx,
  seasonId: Id<"seasons">,
  reason: "scheduled" | "preClose" | "reconnect",
): Promise<boolean> {
  const found = await ctx.runQuery(internal.infinileague.auction.platformSync.getSeasonForSync, {
    seasonId,
  });
  if (!found || !isPlatformLinked(found.season)) return true;
  const now = Date.now();
  if (reason === "scheduled" && syncedCleanlyWithin(found.sync, now, SCHEDULED_MIN_GAP_MS)) {
    return true;
  }
  if (reason === "preClose" && syncedCleanlyWithin(found.sync, now, PRE_CLOSE_REUSE_MS)) {
    return true;
  }
  try {
    await runPlatformSync(ctx, found.season, found.league, reason === "preClose");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`InfiniFaab ${reason} sync failed for season ${seasonId}: ${message}`);
    await ctx.runMutation(internal.infinileague.auction.platformSync.recordSyncResult, {
      seasonId,
      ok: false,
      error: message,
    });
    return false;
  }
  await ctx.runMutation(internal.infinileague.auction.platformSync.recordSyncResult, {
    seasonId,
    ok: true,
  });
  return true;
}

export const syncAuctionSeason = internalAction({
  args: { seasonId: v.id("seasons"), reason: syncReason },
  handler: async (ctx, args): Promise<void> => {
    await syncSeason(ctx, args.seasonId, args.reason);
  },
});

export const getCycleForClose = internalQuery({
  args: { cycleId: v.id("faAuctionCycles") },
  handler: async (ctx, args): Promise<Doc<"faAuctionCycles"> | null> => {
    return await ctx.db.get(args.cycleId);
  },
});

// What every cycle's scheduled close runs (cycles.ts's scheduleCycleClose):
// sync the platform, then close on that data. Bids already stop at
// closesAt (bids.ts), so nothing changes during the sync. A cycle that's
// already closed, or whose close moved later (an anti-snipe extension that
// raced this job), is left alone - its own job closes it.
export const closeCycleWithSync = internalAction({
  args: { cycleId: v.id("faAuctionCycles") },
  handler: async (ctx, args): Promise<void> => {
    const cycle = await ctx.runQuery(
      internal.infinileague.auction.platformSync.getCycleForClose,
      { cycleId: args.cycleId },
    );
    if (!cycle || cycle.status === "closed" || cycle.closesAt > Date.now()) return;
    await ctx.scheduler.runAfter(
      CLOSE_BACKSTOP_MS,
      internal.infinileague.auction.cycles.closeCycle,
      { cycleId: args.cycleId, onlyIfDue: true },
    );
    await syncSeason(ctx, cycle.seasonId, "preClose");
    try {
      await ctx.runMutation(internal.infinileague.auction.cycles.closeCycle, {
        cycleId: args.cycleId,
        onlyIfDue: true,
      });
    } catch (error) {
      // The close kept none of its writes, so the failure is recorded from
      // here (a success is recorded inside the close). Rethrown so the
      // job still shows as failed in Convex's logs.
      console.error(`InfiniFaab close failed for cycle ${args.cycleId}: ${errorMessage(error)}`);
      await ctx.runMutation(internal.infinileague.auction.jobHealth.recordJobResults, {
        results: [
          {
            seasonId: cycle.seasonId,
            job: "close",
            ok: false,
            error: errorMessage(error),
            cycleId: args.cycleId,
          },
        ],
      });
      throw error;
    }
  },
});

export interface PlatformSyncStatus {
  // "Yahoo" | "Sleeper" | "ESPN", or null for a league with no platform.
  provider: string | null;
  // The last sync that worked - null before the first one.
  lastSyncedAt: number | null;
  // Commissioner only (always false/null for everyone else): syncs are
  // failing, since when, and whether the fix is reconnecting Yahoo.
  failing: boolean;
  failingSince: number | null;
  needsYahooReconnect: boolean;
  // Commissioner only (empty for everyone else): InfiniFaab's other
  // scheduled jobs failing for this league (story 112, jobHealth.ts).
  failingJobs: FailingJobNotice[];
}

// Settings' last-synced time (anyone in the league) and the commissioner's
// Dashboard notices (sync, and the other scheduled jobs). The commissioner
// is the league owner, whose Yahoo connection the sync uses, so their
// Reconnect fixes it.
export const getPlatformSyncStatus = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<PlatformSyncStatus> => {
    const { season, league, isCommissioner } = await requireSeasonParticipant(
      ctx,
      args.seasonId,
    );
    const provider = season.yahooLeagueKey
      ? "Yahoo"
      : season.sleeperLeagueId
        ? "Sleeper"
        : season.espnLeagueId
          ? "ESPN"
          : null;
    const row = provider ? await readPlatformSyncRow(ctx, args.seasonId) : null;
    const failing = isCommissioner && row?.failingSince !== undefined;
    let needsYahooReconnect = false;
    if (isCommissioner && season.yahooLeagueKey) {
      const token = await ctx.db
        .query("yahooOAuthTokens")
        .withIndex("by_user", (q) => q.eq("userId", league.ownerId))
        .first();
      const openTokenAlert = await ctx.db
        .query("yahooAlerts")
        .withIndex("by_owner_open", (q) =>
          q.eq("ownerId", league.ownerId).eq("dismissedAt", undefined).eq("resolvedAt", undefined),
        )
        .filter((q) => q.eq(q.field("kind"), "token_failed"))
        .first();
      needsYahooReconnect = token === null || openTokenAlert !== null;
    }
    return {
      provider,
      lastSyncedAt: row?.lastSyncedAt ?? null,
      failing,
      failingSince: failing ? (row?.failingSince ?? null) : null,
      needsYahooReconnect,
      failingJobs: isCommissioner ? await readFailingJobNotices(ctx, args.seasonId) : [],
    };
  },
});
