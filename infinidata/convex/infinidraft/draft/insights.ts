import { v } from "convex/values";
import { query, mutation, type QueryCtx, type MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { scoringConfigValidator } from "../../scoring";
import { requireSeasonOwner } from "../../lib/access";
import { buildInputsFingerprint } from "../gemini/preDraftInsights";

// Resolves this season's kept fpids for the staleness fingerprint below -
// keepers live on draftPicks (keyed by draftId, not seasonId), so this
// needs the real draft first. A season with no draft yet (shouldn't happen -
// convex/leagues.ts creates one atomically) just has no keepers.
async function listKeeperFpids(
  ctx: QueryCtx | MutationCtx,
  seasonId: Id<"seasons">,
): Promise<number[]> {
  const draft = await ctx.db
    .query("drafts")
    .withIndex("by_season_kind", (q) =>
      q.eq("seasonId", seasonId).eq("kind", "real"),
    )
    .first();
  if (!draft) return [];
  const keepers = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_keeper", (q) =>
      q.eq("draftId", draft._id).eq("isKeeper", true),
    )
    .collect();
  return keepers.map((k) => k.fpid);
}

// Owner-only (this page is never a public/shareable link, unlike Report
// Card - see convex/infinidraft/draft/reportCard.ts's getDraftReportCardPublic comment
// for that contrast): requireSeasonOwner throws unless the caller IS the
// owner. Open to every owner: InfiniDraft has no paid tier (sc-496).
export const getPreDraftInsights = query({
  args: {
    seasonId: v.id("seasons"),
    week: v.string(),
    scoringConfig: scoringConfigValidator,
  },
  handler: async (ctx, args) => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);

    const cached = await ctx.db
      .query("preDraftInsights")
      .withIndex("by_season_week_scoring", (q) =>
        q
          .eq("seasonId", args.seasonId)
          .eq("week", args.week)
          .eq("scoring", args.scoringConfig.scoring),
      )
      .unique();
    if (!cached) return { status: "ok" as const, data: null };

    const keeperFpids = await listKeeperFpids(ctx, args.seasonId);
    const currentFingerprint = buildInputsFingerprint(season, keeperFpids);

    return {
      status: "ok" as const,
      data: {
        insights: cached.insights,
        model: cached.model,
        generatedAt: cached.generatedAt,
      },
      isStale: currentFingerprint !== cached.inputsFingerprint,
    };
  },
});

// Frontend-triggered backfill, same convention as convex/infinidraft/draft/reportCard.ts's
// ensureReportSummaryGenerated - fires once per page view whenever there's
// no cached row yet; idempotent (checks for an existing row, and
// generatePreDraftInsights itself re-checks before spending a Gemini call).
export const ensureInsightsGenerated = mutation({
  args: {
    seasonId: v.id("seasons"),
    week: v.string(),
    scoringConfig: scoringConfigValidator,
  },
  handler: async (ctx, args) => {
    await requireSeasonOwner(ctx, args.seasonId);

    const existing = await ctx.db
      .query("preDraftInsights")
      .withIndex("by_season_week_scoring", (q) =>
        q
          .eq("seasonId", args.seasonId)
          .eq("week", args.week)
          .eq("scoring", args.scoringConfig.scoring),
      )
      .unique();
    if (existing) return;

    await ctx.scheduler.runAfter(
      0,
      internal.infinidraft.gemini.preDraftInsights.generatePreDraftInsights,
      args,
    );
  },
});

// Manual "Regenerate"/"Refresh" action - clears whatever's cached (stale or
// not) and re-schedules generation, same pattern as
// convex/infinidraft/draft/reportCard.ts's regenerateReportSummary.
export const regenerateInsights = mutation({
  args: {
    seasonId: v.id("seasons"),
    week: v.string(),
    scoringConfig: scoringConfigValidator,
  },
  handler: async (ctx, args) => {
    await requireSeasonOwner(ctx, args.seasonId);

    const existing = await ctx.db
      .query("preDraftInsights")
      .withIndex("by_season_week_scoring", (q) =>
        q
          .eq("seasonId", args.seasonId)
          .eq("week", args.week)
          .eq("scoring", args.scoringConfig.scoring),
      )
      .collect();
    for (const row of existing) await ctx.db.delete(row._id);

    await ctx.scheduler.runAfter(
      0,
      internal.infinidraft.gemini.preDraftInsights.generatePreDraftInsights,
      args,
    );
  },
});
