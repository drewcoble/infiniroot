import { v } from "convex/values";
import { internalMutation } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { scheduleInvalidBidCleared } from "../../lib/alerts";
import { revalidateTeamsDrops } from "../../lib/dropList";

// A player carried into a run after his win failed at close (cycles.ts's
// carryFailedWins) stays only while the platform still shows him on waivers
// - the commissioner extends his waiver date there. Once a sync shows him
// as a free agent, he leaves the run, every bid on him is canceled, and the
// run's report says so. Skipped for an empty sync, which is far more
// likely a bad response than a league with nobody on waivers.
async function dropCarriedPlayersOffWaivers(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  onWaivers: Set<number>,
  now: number,
): Promise<void> {
  if (onWaivers.size === 0) return;
  const season = await ctx.db.get(seasonId);
  if (!season) return;
  const carried = await ctx.db
    .query("faAuctionFpidCycles")
    .withIndex("by_season_carried", (q) => q.eq("seasonId", seasonId).eq("carriedOver", true))
    .collect();
  for (const lock of carried) {
    if (onWaivers.has(lock.fpid)) continue;
    const cycle = await ctx.db.get(lock.cycleId);
    const [bids, state, player] = await Promise.all([
      ctx.db
        .query("faAuctionBids")
        .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", lock.cycleId).eq("fpid", lock.fpid))
        .collect(),
      ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", lock.cycleId).eq("fpid", lock.fpid))
        .unique(),
      ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", lock.fpid))
        .first(),
    ]);
    for (const bid of bids) {
      await ctx.db.delete(bid._id);
      // A flagged bid's invalid-bid alert reads as cleared (story 242).
      await scheduleInvalidBidCleared(ctx, bid, "removed");
    }
    if (state) await ctx.db.delete(state._id);
    await ctx.db.delete(lock._id);
    if (cycle) {
      const name = player?.name ?? `Player #${lock.fpid}`;
      const canceled =
        bids.length === 0
          ? ""
          : ` ${bids.length === 1 ? "1 bid was" : `${bids.length} bids were`} canceled.`;
      await ctx.db.patch(cycle._id, {
        warnings: [
          ...(cycle.warnings ?? []),
          `${name} was taken out of this run: the platform shows the player as a free agent.` +
            canceled,
        ],
      });
    }
    // The canceled bids free their FAAB and drops.
    await revalidateTeamsDrops(
      ctx,
      season,
      bids.map((bid) => bid.teamId),
      now,
    );
  }
}

// Diffed against what's stored: a player who left the pool is deleted, a
// new one inserted, a changed clearsAt patched, and an unchanged row left
// alone. This runs every 20 minutes (convex/crons.ts) and before each close,
// and the pool barely moves between polls - replacing every row each time
// re-ran every Players screen and cost two writes per player. clearsAt
// absent means "Yahoo poll says still on waivers, exact clear time unknown"
// (see convex/infinidraft/yahoo/waivers.ts); present means a real computed
// Sleeper clear time (see convex/sleeper/transactions.ts). syncedAt is when
// the row was first written or last changed.
export const replaceWaiverPlayersForSeason = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    rows: v.array(
      v.object({ fpid: v.number(), clearsAt: v.optional(v.number()) }),
    ),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("waiverPlayers")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    const now = Date.now();
    const incoming = new Map(args.rows.map((row) => [row.fpid, row]));
    const kept = new Set<number>();
    for (const row of existing) {
      const next = incoming.get(row.fpid);
      // Gone from the pool, or a second row for a player already kept.
      if (!next || kept.has(row.fpid)) {
        await ctx.db.delete(row._id);
        continue;
      }
      kept.add(row.fpid);
      if (next.clearsAt !== row.clearsAt) {
        // Patching a field to undefined removes it.
        await ctx.db.patch(row._id, { clearsAt: next.clearsAt, syncedAt: now });
      }
    }
    for (const row of incoming.values()) {
      if (kept.has(row.fpid)) continue;
      await ctx.db.insert("waiverPlayers", {
        seasonId: args.seasonId,
        fpid: row.fpid,
        ...(row.clearsAt !== undefined ? { clearsAt: row.clearsAt } : {}),
        syncedAt: now,
      });
    }
    await dropCarriedPlayersOffWaivers(
      ctx,
      args.seasonId,
      new Set(args.rows.map((row) => row.fpid)),
      now,
    );
    return { upserted: args.rows.length };
  },
});
