import { v } from "convex/values";
import { action, internalMutation, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { resolveLeagueType } from "../../leagueType";
import { fantasyCalcKey, fantasyCalcSettingsOf } from "../../lib/dynastyValues";
import { marketValues } from "../../infinileague/season/tradeValues";
import { invalidateSeasonDraftValues } from "./carried";

// How long a dynasty pull is reused - the same 12 hours as the Trade tab's
// FantasyCalc cache (tradeValues.ts's CACHE_MS).
const DYNASTY_CACHE_MS = 12 * 60 * 60 * 1000;

export const getDynastyCacheAge = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<number | null> => {
    const cached = await ctx.db
      .query("fantasyCalcValues")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .first();
    return cached ? Date.now() - cached.fetchedAt : null;
  },
});

export const invalidateForDynastyValues = internalMutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    await invalidateSeasonDraftValues(ctx, args.seasonId);
  },
});

// Keeps a dynasty league's FantasyCalc dynasty values fresh (story 477).
// The draft room calls this when it opens a dynasty league: it does
// nothing for any other league type or while the pull is under 12 hours
// old, and otherwise fetches, saves and clears the draft's cached values
// so they recompute on the new numbers (draftValues.ts's
// computeDraftValues). A failed fetch leaves the old pull, or the redraft
// values if there's none yet.
export const ensureDynastyValues = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<null> => {
    const { season } = await ctx.runQuery(internal.rosterSync.requireOwnedSeasonForSync, {
      seasonId: args.seasonId,
    });
    if (resolveLeagueType(season) !== "dynasty") return null;
    const settings = fantasyCalcSettingsOf(season, true);
    const age = await ctx.runQuery(
      internal.infinidraft.draft.dynastyValues.getDynastyCacheAge,
      { key: fantasyCalcKey(settings) },
    );
    if (age !== null && age < DYNASTY_CACHE_MS) return null;
    const values = await marketValues(ctx, settings);
    const refreshed = await ctx.runQuery(
      internal.infinidraft.draft.dynastyValues.getDynastyCacheAge,
      { key: fantasyCalcKey(settings) },
    );
    if (values && refreshed !== null && refreshed < DYNASTY_CACHE_MS) {
      await ctx.runMutation(
        internal.infinidraft.draft.dynastyValues.invalidateForDynastyValues,
        { seasonId: args.seasonId },
      );
    }
    return null;
  },
});
