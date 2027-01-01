import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";

// Written only by convex/injuries.ts's applyInjuryFetch (see the schema
// comment on injurySnapshots for the three row kinds).

// Every snapshot recorded for one player during one season - grouped by
// week client-side (src/components/PlayerSeasonGameLog.tsx) since a single
// week can have more than one row (see the schema comment).
export const getSeasonSnapshots = query({
  args: { fpid: v.number(), season: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("injurySnapshots")
      .withIndex("by_fpid_season", (q) =>
        q.eq("fpid", args.fpid).eq("season", args.season),
      )
      .collect();
  },
});

// Repair for snapshots stored under the wrong season (the injury cron wrote
// 2027 rows on New Year's 2027, during the 2026 season). "carryForward" rows
// only repeat what the right season already has, so they're deleted; a real
// "change" or "cleared" event is moved to the right season instead of lost.
// Only looks at rows created at or after `since`, and refuses to run while
// the cron is still writing the wrong season. Dry run unless `apply` is set.
export const repairMisfiledSeason = internalMutation({
  args: {
    from: v.string(),
    to: v.string(),
    since: v.number(),
    apply: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const syncState = await ctx.db.query("injurySyncState").first();
    if (syncState?.season !== args.to) {
      throw new Error(`The injury sync is on ${syncState?.season ?? "no season"}, not ${args.to}.`);
    }
    const rows = await ctx.db
      .query("injurySnapshots")
      .withIndex("by_creation_time", (q) => q.gte("_creationTime", args.since))
      .collect();
    let deleted = 0;
    let moved = 0;
    for (const row of rows) {
      if (row.season !== args.from) continue;
      if (row.kind === "carryForward") {
        if (args.apply) await ctx.db.delete(row._id);
        deleted += 1;
      } else {
        if (args.apply) await ctx.db.patch(row._id, { season: args.to });
        moved += 1;
      }
    }
    return { applied: args.apply ?? false, deleted, moved };
  },
});
