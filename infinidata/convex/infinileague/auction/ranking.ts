import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { scheduleOutbidAlert } from "../../lib/alerts";

// Launch bid rules (Shortcut #118): bidding starts at $0 and every new bid
// must clear the current price by $1. Used for a season with no
// faAuctionSettings row and to seed a new one (settings.ts's
// DEFAULT_SETTINGS).
export const BID_RULE_DEFAULTS = {
  minIncrement: 1,
  startingBid: 0,
  antiSnipeMinutes: 5,
};

export type BidRules = typeof BID_RULE_DEFAULTS;

export async function readBidRules(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
): Promise<BidRules> {
  const settings = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  return {
    minIncrement: settings?.minIncrement ?? BID_RULE_DEFAULTS.minIncrement,
    startingBid: settings?.startingBid ?? BID_RULE_DEFAULTS.startingBid,
    antiSnipeMinutes: settings?.antiSnipeMinutes ?? BID_RULE_DEFAULTS.antiSnipeMinutes,
  };
}

// When the bid's current max was placed - rows from before maxPlacedAt
// existed fall back to their first bid time.
export function maxPlacedAt(bid: Doc<"faAuctionBids">): number {
  return bid.maxPlacedAt ?? bid.createdAt;
}

export type WaiverPositions = Map<Id<"seasonTeams">, number | undefined>;

export async function loadWaiverPositions(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
): Promise<WaiverPositions> {
  const teams = await ctx.db
    .query("seasonTeams")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .collect();
  return new Map(teams.map((t) => [t._id, t.auctionWaiverPosition]));
}

export interface RankedBids {
  sorted: Doc<"faAuctionBids">[];
  // The top max is shared.
  tie: boolean;
  // The leader holds a tie with its applied waiver.
  onWaiver: boolean;
}

// One tie rule for every league: first bid wins, with a waiver option.
// Highest max first. Equal maxes: an applied waiver beats none, and between
// applied waivers the better (lower) spot leads - read from the current
// waiver order, so a win on waiver earlier in the run counts. Otherwise the
// team whose current max was placed first leads.
export function rankBids(bids: Doc<"faAuctionBids">[], positions: WaiverPositions): RankedBids {
  const spot = (bid: Doc<"faAuctionBids">) =>
    bid.waiverAppliedAt === undefined
      ? Infinity
      : (positions.get(bid.teamId) ?? Number.MAX_SAFE_INTEGER);
  const sorted = [...bids].sort(
    (a, b) =>
      b.maxBid - a.maxBid ||
      spot(a) - spot(b) ||
      maxPlacedAt(a) - maxPlacedAt(b) ||
      a.createdAt - b.createdAt,
  );
  const [leader, second] = sorted;
  const tie = leader !== undefined && second !== undefined && leader.maxBid === second.maxBid;
  return { sorted, tie, onWaiver: tie && leader.waiverAppliedAt !== undefined };
}

// The visible price: the runner-up's max plus the increment, capped at the
// leader's own max; the starting bid with only one bidder.
export function priceFor(ranked: RankedBids, rules: BidRules): number {
  const [leader, second] = ranked.sorted;
  if (!leader) return rules.startingBid;
  return second ? Math.min(leader.maxBid, second.maxBid + rules.minIncrement) : rules.startingBid;
}

export async function listBidsForPlayer(
  ctx: QueryCtx,
  cycleId: Id<"faAuctionCycles">,
  fpid: number,
): Promise<Doc<"faAuctionBids">[]> {
  return await ctx.db
    .query("faAuctionBids")
    .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", cycleId).eq("fpid", fpid))
    .collect();
}

// Re-ranks one player's bids and writes the public board row - inserted on
// the first bid, deleted when the last bid is canceled (no row = no bids,
// same as a player nobody has bid on). A waiver applied to a bid that no
// longer leads is cleared, which frees it for another player.
export interface RecomputedAuction extends RankedBids {
  // Who led before this recompute - with the new leader, the teams whose
  // drop check (dropList.ts's revalidateTeamDrops) may have changed.
  previousLeaderId: Id<"seasonTeams"> | undefined;
}

export async function recomputeAuctionState(
  ctx: MutationCtx,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  rules: BidRules,
  now: number,
  positions?: WaiverPositions,
): Promise<RecomputedAuction> {
  const bids = await listBidsForPlayer(ctx, cycle._id, fpid);
  const state = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", fpid))
    .unique();
  const ranked = {
    ...rankBids(bids, positions ?? (await loadWaiverPositions(ctx, cycle.seasonId))),
    previousLeaderId: state?.leadingTeamId,
  };

  const leader = ranked.sorted[0];
  if (!leader) {
    if (state) await ctx.db.delete(state._id);
    return ranked;
  }
  for (const bid of ranked.sorted.slice(1)) {
    if (bid.waiverAppliedAt !== undefined) {
      await ctx.db.patch(bid._id, { waiverAppliedAt: undefined });
    }
  }

  const fields = {
    currentPrice: priceFor(ranked, rules),
    leadingTeamId: leader.teamId,
    bidCount: bids.length,
    leaderOnWaiver: ranked.onWaiver,
  };
  if (!state) {
    await ctx.db.insert("faAuctionState", {
      cycleId: cycle._id,
      seasonId: cycle.seasonId,
      fpid,
      ...fields,
      updatedAt: now,
    });
  } else if (state.leadingTeamId !== fields.leadingTeamId) {
    // The old leader's short-a-drop flag isn't the new leader's - the
    // caller re-checks the new leader (dropList.ts's revalidateTeamDrops).
    await ctx.db.patch(state._id, { ...fields, leaderShortDrop: undefined, updatedAt: now });
  } else if (
    state.currentPrice !== fields.currentPrice ||
    state.bidCount !== fields.bidCount ||
    (state.leaderOnWaiver ?? false) !== fields.leaderOnWaiver
  ) {
    await ctx.db.patch(state._id, { ...fields, updatedAt: now });
  }
  return ranked;
}

// After the waiver order moves, two applied waivers on one max may now
// rank the other way. Re-ranks every open auction this season; the caller
// re-checks drops for any team whose lead changed (closeCycle re-checks
// every team).
export async function rerankOpenAuctions(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  now: number,
): Promise<void> {
  const rules = await readBidRules(ctx, seasonId);
  const positions = await loadWaiverPositions(ctx, seasonId);
  const openCycles = await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_status", (q) => q.eq("seasonId", seasonId).eq("status", "open"))
    .collect();
  for (const cycle of openCycles) {
    const states = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
      .collect();
    for (const state of states) {
      const ranked = await recomputeAuctionState(ctx, cycle, state.fpid, rules, now, positions);
      const leaderId = ranked.sorted[0]?.teamId;
      if (ranked.previousLeaderId !== undefined && leaderId !== undefined && leaderId !== ranked.previousLeaderId) {
        await scheduleOutbidAlert(ctx, {
          cycleId: cycle._id,
          fpid: state.fpid,
          teamId: ranked.previousLeaderId,
        });
      }
    }
  }
}
