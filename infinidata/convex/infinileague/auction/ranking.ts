import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

export type TieBreakMode = "earliest" | "waiverOrder";

// Launch bid rules (Shortcut #118): bidding starts at $0, every new bid
// must clear the current price by $1, and equal maxes go by InfiniFaab's
// waiver order. Used for a season with no faAuctionSettings row and to seed
// a new one (settings.ts's DEFAULT_SETTINGS).
export const BID_RULE_DEFAULTS = {
  minIncrement: 1,
  startingBid: 0,
  antiSnipeMinutes: 5,
  tieBreakMode: "waiverOrder" as TieBreakMode,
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
    tieBreakMode: settings?.tieBreakMode ?? BID_RULE_DEFAULTS.tieBreakMode,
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
  // The top max is shared, so the tiebreak picked the leader.
  tie: boolean;
  // Teams tied at the top with no waiver position (waiverOrder only) - the
  // tie fell back to first bid among them.
  unpositionedTiedTeams: Id<"seasonTeams">[];
}

// Highest max first. Equal maxes: waiverOrder puts the better (lower)
// waiver position first, falling back to first bid when either team has no
// position; earliest is first bid wins - whoever placed that max first.
export function rankBids(
  bids: Doc<"faAuctionBids">[],
  mode: TieBreakMode,
  positions: WaiverPositions,
): RankedBids {
  const sorted = [...bids].sort((a, b) => {
    if (b.maxBid !== a.maxBid) return b.maxBid - a.maxBid;
    if (mode === "waiverOrder") {
      const posA = positions.get(a.teamId);
      const posB = positions.get(b.teamId);
      if (posA !== undefined && posB !== undefined && posA !== posB) return posA - posB;
    }
    return maxPlacedAt(a) - maxPlacedAt(b) || a.createdAt - b.createdAt;
  });
  const top = sorted[0];
  const tied = top ? sorted.filter((bid) => bid.maxBid === top.maxBid) : [];
  const tie = tied.length > 1;
  const unpositionedTiedTeams =
    tie && mode === "waiverOrder"
      ? tied.filter((bid) => positions.get(bid.teamId) === undefined).map((bid) => bid.teamId)
      : [];
  return { sorted, tie, unpositionedTiedTeams };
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
// same as a player nobody has bid on).
export async function recomputeAuctionState(
  ctx: MutationCtx,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  rules: BidRules,
  now: number,
): Promise<void> {
  const bids = await listBidsForPlayer(ctx, cycle._id, fpid);
  const state = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", fpid))
    .unique();

  if (bids.length === 0) {
    if (state) await ctx.db.delete(state._id);
    return;
  }

  const positions =
    rules.tieBreakMode === "waiverOrder"
      ? await loadWaiverPositions(ctx, cycle.seasonId)
      : new Map();
  const ranked = rankBids(bids, rules.tieBreakMode, positions);
  const fields = {
    currentPrice: priceFor(ranked, rules),
    leadingTeamId: ranked.sorted[0]!.teamId,
    bidCount: bids.length,
    updatedAt: now,
  };
  if (state) {
    await ctx.db.patch(state._id, fields);
  } else {
    await ctx.db.insert("faAuctionState", {
      cycleId: cycle._id,
      seasonId: cycle.seasonId,
      fpid,
      ...fields,
    });
  }
}

// After the waiver order moves, a tied player in another open run may now
// belong to a different team. Only the leader can change - a tie's price is
// the tied max whichever team holds it.
export async function refreshTiedLeaders(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<void> {
  const rules = await readBidRules(ctx, seasonId);
  if (rules.tieBreakMode !== "waiverOrder") return;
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
      const ranked = rankBids(
        await listBidsForPlayer(ctx, cycle._id, state.fpid),
        rules.tieBreakMode,
        positions,
      );
      const leader = ranked.sorted[0];
      if (ranked.tie && leader && leader.teamId !== state.leadingTeamId) {
        await ctx.db.patch(state._id, { leadingTeamId: leader.teamId });
      }
    }
  }
}
