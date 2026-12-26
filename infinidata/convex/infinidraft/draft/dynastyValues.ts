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

// How old the shared dynasty pull for these settings is, and whether this
// league's cached draft values predate it. Leagues with the same team
// count, QBs and PPR share one pull, so another league's fetch can leave
// this one's values behind (or still on redraft values).
export const getDynastyCacheState = internalQuery({
  args: { seasonId: v.id("seasons"), key: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ age: number | null; valuesBehind: boolean }> => {
    const cached = await ctx.db
      .query("fantasyCalcValues")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .first();
    if (!cached) return { age: null, valuesBehind: false };
    const draft = await ctx.db
      .query("drafts")
      .withIndex("by_season_kind", (q) => q.eq("seasonId", args.seasonId).eq("kind", "real"))
      .first();
    const sets = draft
      ? await ctx.db
          .query("draftValueSets")
          .withIndex("by_draft_week_scoring_teScoring_sixPointPassTds", (q) =>
            q.eq("draftId", draft._id),
          )
          .collect()
      : [];
    const valuesBehind = sets.some(
      (set) =>
        set.computedAt < cached.fetchedAt ||
        !set.rows.some((row) => row.redraftDollarValue !== undefined),
    );
    return { age: Date.now() - cached.fetchedAt, valuesBehind };
  },
});

export const invalidateForDynastyValues = internalMutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    await invalidateSeasonDraftValues(ctx, args.seasonId);
  },
});

// Keeps a dynasty league's FantasyCalc dynasty values fresh (story 477).
// The draft room calls this when it opens a dynasty league. It does
// nothing for any other league type. Otherwise it fetches when the pull is
// 12 hours old or more, and clears (and rebuilds) the draft's cached
// values when it fetched or when they predate the pull another league
// fetched (draftValues.ts's computeDraftValues). A failed fetch leaves the
// old pull, or the redraft values if there's none yet.
export const ensureDynastyValues = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<null> => {
    const { season } = await ctx.runQuery(internal.rosterSync.requireOwnedSeasonForSync, {
      seasonId: args.seasonId,
    });
    if (resolveLeagueType(season) !== "dynasty") return null;
    const settings = fantasyCalcSettingsOf(season, true);
    const state = () =>
      ctx.runQuery(internal.infinidraft.draft.dynastyValues.getDynastyCacheState, {
        seasonId: args.seasonId,
        key: fantasyCalcKey(settings),
      });
    const before = await state();
    if (before.age !== null && before.age < DYNASTY_CACHE_MS) {
      if (before.valuesBehind) {
        await ctx.runMutation(
          internal.infinidraft.draft.dynastyValues.invalidateForDynastyValues,
          { seasonId: args.seasonId },
        );
      }
      return null;
    }
    const values = await marketValues(ctx, settings);
    const after = await state();
    if (values && after.age !== null && after.age < DYNASTY_CACHE_MS) {
      await ctx.runMutation(
        internal.infinidraft.draft.dynastyValues.invalidateForDynastyValues,
        { seasonId: args.seasonId },
      );
    }
    return null;
  },
});
