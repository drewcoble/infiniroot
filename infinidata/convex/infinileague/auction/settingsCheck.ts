import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  query,
  type ActionCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { requireSeasonParticipant } from "../../lib/access";
import { readFaabMode } from "../../lib/faabLedger";
import { syncedCleanlyWithin } from "../../lib/auctionClose";
import { applyPlatformSeasonEnd } from "./calendar";
import {
  checkSeasonWaiverSettings,
  countNeedsChange,
  readWaiverSettingsRow,
  sameReadings,
  waiverProviderValidator,
  waiverReadingsValidator,
  type WaiverProvider,
  type WaiverReadings,
  type WaiverSettingCheck,
} from "../../lib/waiverSettingsCheck";
import { withYahooToken } from "../../infinidraft/yahoo/oauth";
import { fetchYahooLeagueSettings } from "../../infinidraft/yahoo/league";
import { mapYahooWaiverReadings } from "../../infinidraft/yahoo/leagueSettingsMapping";
import { fetchSleeperLeagueSettings } from "../../sleeper/league";
import { mapSleeperWaiverReadings } from "../../sleeper/leagueSettingsMapping";
import { fetchEspnLeague } from "../../espn/league";
import { mapEspnWaiverReadings } from "../../espn/leagueSettingsMapping";

/**
 * The waiver settings check (story 86): the league's live waiver settings
 * against InfiniFaab's recommendations (lib/waiverSettingsCheck.ts has the
 * list and the comparison).
 *
 * - Readings are stored as read, one faPlatformWaiverSettings row per
 *   season, by platformSync.ts after every roster sync it runs (every 30
 *   minutes and right before each close) and by refreshWaiverSettings
 *   below when a run opens.
 * - getWaiverSettingsCheck compares them on every read, so a change on
 *   InfiniFaab's side (its budget, the FAAB mode) shows straight away.
 *   Commissioner only.
 * - A drift (someone turns FAAB off mid-season) shows as a warning on the
 *   commissioner's Dashboard league card (leagues.ts's
 *   listMyAuctionSeasons, settingsNeedChange - lib/waiverSettingsCheck.ts's
 *   seasonSettingsNeedChange) and in Settings.
 */

// A run opening within this long of a clean roster sync uses that sync's
// readings rather than calling the platform again - same gap as the
// scheduled sync's own skip (platformSync.ts).
const OPEN_REUSE_MS = 10 * 60 * 1000;

export interface WaiverSettingsCheckResult {
  provider: WaiverProvider;
  // When the settings were first read as they are now; null before the
  // first read.
  readAt: number | null;
  settings: WaiverSettingCheck[];
  needsChange: number;
}

// Per setting: recommended value, current value (null = can't read,
// confirm by hand) and ok / needs change. Null for anyone but the
// commissioner, and for a league with no platform.
export const getWaiverSettingsCheck = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<WaiverSettingsCheckResult | null> => {
    const { season, isCommissioner } = await requireSeasonParticipant(ctx, args.seasonId);
    if (!isCommissioner) return null;
    const row = await readWaiverSettingsRow(ctx, args.seasonId);
    const check = checkSeasonWaiverSettings(season, row, await readFaabMode(ctx, args.seasonId));
    if (!check) return null;
    return {
      provider: check.provider,
      readAt: row && row.provider === check.provider ? row.readAt : null,
      settings: check.settings,
      needsChange: countNeedsChange(check.settings),
    };
  },
});

// Stores one read. Writes only when something changed, so screens reading
// the check don't re-run on every sync. keepTeamBalances: a settings-only
// read (no team balances) keeps the last roster sync's maxTeamFaabLeft.
export const recordWaiverReadings = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    provider: waiverProviderValidator,
    readings: waiverReadingsValidator,
    keepTeamBalances: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<void> => {
    const existing = await readWaiverSettingsRow(ctx, args.seasonId);
    let readings: WaiverReadings = args.readings;
    if (
      args.keepTeamBalances &&
      existing?.provider === args.provider &&
      existing.readings.maxTeamFaabLeft !== undefined &&
      readings.maxTeamFaabLeft === undefined
    ) {
      readings = { ...readings, maxTeamFaabLeft: existing.readings.maxTeamFaabLeft };
    }
    if (!existing) {
      await applyPlatformSeasonEnd(ctx, args.seasonId, args.provider, readings);
      await ctx.db.insert("faPlatformWaiverSettings", {
        seasonId: args.seasonId,
        provider: args.provider,
        readings,
        readAt: Date.now(),
      });
      return;
    }
    // The default season stop follows the platform's season end (story
    // 279). Before the early return below: a commissioner who just went
    // back to the default is caught up by the next read either way.
    await applyPlatformSeasonEnd(ctx, args.seasonId, args.provider, readings);
    if (existing.provider === args.provider && sameReadings(existing.readings, readings)) return;
    // replace, not patch: a setting that's no longer readable has to go.
    await ctx.db.replace(existing._id, {
      seasonId: args.seasonId,
      provider: args.provider,
      readings,
      readAt: Date.now(),
    });
  },
});

// Settings only, no rosters: one platform call. Also the setup flow's
// re-check (setup.ts's recheckPlatformSettings).
export async function readPlatformWaiverSettings(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
): Promise<{ provider: WaiverProvider; readings: WaiverReadings } | null> {
  if (season.yahooLeagueKey) {
    const yahooLeagueKey = season.yahooLeagueKey;
    const settings = await withYahooToken(ctx, league.ownerId, (accessToken) =>
      fetchYahooLeagueSettings(accessToken, yahooLeagueKey),
    );
    return { provider: "yahoo", readings: mapYahooWaiverReadings(settings.raw) };
  }
  if (season.sleeperLeagueId) {
    const leagueSettings = await fetchSleeperLeagueSettings(season.sleeperLeagueId);
    return { provider: "sleeper", readings: mapSleeperWaiverReadings(leagueSettings.settings) };
  }
  if (season.espnLeagueId) {
    const espnLeague = await fetchEspnLeague(season.espnLeagueId, season.year, ["mSettings"]);
    return {
      provider: "espn",
      readings: mapEspnWaiverReadings(espnLeague.settings?.acquisitionSettings),
    };
  }
  return null;
}

// Re-checks the settings when a run opens (scheduled by lib/
// auctionClose.ts's scheduleWaiverSettingsCheck). Skipped when a roster
// sync just read them. Never throws: a failed read leaves the last
// readings in place, and the next sync tries again.
export const refreshWaiverSettings = internalAction({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<void> => {
    const found = await ctx.runQuery(internal.infinileague.auction.platformSync.getSeasonForSync, {
      seasonId: args.seasonId,
    });
    if (!found) return;
    if (syncedCleanlyWithin(found.sync, Date.now(), OPEN_REUSE_MS)) return;
    try {
      const read = await readPlatformWaiverSettings(ctx, found.season, found.league);
      if (!read) return;
      await ctx.runMutation(internal.infinileague.auction.settingsCheck.recordWaiverReadings, {
        seasonId: args.seasonId,
        provider: read.provider,
        readings: read.readings,
        keepTeamBalances: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`InfiniFaab settings check failed for season ${args.seasonId}: ${message}`);
    }
  },
});
