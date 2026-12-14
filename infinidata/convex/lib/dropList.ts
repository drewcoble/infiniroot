import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { scheduleInvalidBidAlert, scheduleInvalidBidCleared } from "./alerts";

/**
 * The ordered drop list and the roster limit on bids (Shortcut #93).
 *
 * A bid needs a drop when the roster is full. Each team keeps one ordered
 * drop list (faAuctionDropLists), shared across every open run the same
 * way the FAAB cap is, and each bid can keep its own order of it
 * (faAuctionBids.dropOrder). Open roster spots count as drops that cost
 * nothing and are used before any listed player.
 *
 * The lock is on the count, not on one fixed player per bid: a team needs
 * at least as many drops (open spots plus listed active players) as bids
 * it's winning. Every bid is checked as if it wins (assertHasDrop), and a
 * leading bid that loses its drop later - a listed player traded away on
 * the platform, the roster filling up - stays in place and keeps leading,
 * flagged (revalidateTeamDrops). At close each win takes the first player
 * in its own order still on the team and not used by an earlier win
 * (createDropResolver); a win with nothing left fails.
 *
 * Secret, like max bids: a team's list and its bids' orders are only ever
 * read back by the team's own managers (displayTeamIds) - never another
 * team and never the commissioner, who may act for any team but doesn't
 * see this. Others only ever see that a leader is short a drop. The
 * team-facing query and mutations live in infinileague/auction/dropList.ts;
 * this file is shared with the roster sync (rosterSync.ts).
 */

// A win that filled an open spot takes that spot as soon as the run closes,
// but the platform roster only shows the new player once the move is made
// there. Until a sync shows him (or this long passes, in case the move was
// never made), the spot counts as taken.
export const PENDING_MOVE_MS = 3 * 24 * 60 * 60 * 1000;

const MISSING_DROP_MESSAGE =
  "Your roster is full. Add a player to your drop list to make room for this bid.";

// Every active roster spot the league has - seasons.rosterSlots, which
// each provider's settings mapping fills without IR/taxi slots.
function rosterCapacity(season: Doc<"seasons">): number {
  return Object.values(season.rosterSlots).reduce((sum, count) => sum + count, 0);
}

export interface DropContext {
  // Active spots nobody fills, after wins whose move isn't on the platform
  // yet.
  openSpots: number;
  // The stored list kept to players still on the team in an active spot,
  // in list order - an IR player can stay listed but doesn't open a spot.
  listFpids: number[];
  storedList: Doc<"faAuctionDropLists"> | null;
  rosterFpids: Set<number>;
}

export function dropCount(context: DropContext): number {
  return context.openSpots + context.listFpids.length;
}

export async function loadDropList(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"faAuctionDropLists"> | null> {
  return await ctx.db
    .query("faAuctionDropLists")
    .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId))
    .unique();
}

export async function loadDropContext(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  now: number,
): Promise<DropContext> {
  const [roster, storedList, recentLedger] = await Promise.all([
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect(),
    loadDropList(ctx, season._id, teamId),
    // Only awards recent enough to still be pending on the platform - not
    // the team's whole season ledger, which this runs for on every bid.
    ctx.db
      .query("faAuctionLedger")
      .withIndex("by_season_team_created", (q) =>
        q.eq("seasonId", season._id).eq("teamId", teamId).gte("createdAt", now - PENDING_MOVE_MS),
      )
      .collect(),
  ]);
  const rosterFpids = new Set(roster.map((row) => row.fpid));
  const activeFpids = new Set(roster.filter((row) => !row.reserve).map((row) => row.fpid));

  // Recent wins on an open spot whose player the platform doesn't show yet.
  let pendingOpenSpots = 0;
  for (const entry of recentLedger) {
    if (entry.kind !== "award" || entry.fpid === undefined || entry.cycleId === undefined) continue;
    if (rosterFpids.has(entry.fpid)) continue;
    const cycleId = entry.cycleId;
    const fpid = entry.fpid;
    const result = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycleId).eq("fpid", fpid))
      .unique();
    // A win the commissioner voided (story 97) no longer holds a spot.
    if (result?.resolvedOpenSpot && result.resolvedWinnerTeamId === entry.teamId) {
      pendingOpenSpots++;
    }
  }

  return {
    openSpots: Math.max(0, rosterCapacity(season) - activeFpids.size - pendingOpenSpots),
    listFpids: (storedList?.fpids ?? []).filter((fpid) => activeFpids.has(fpid)),
    storedList,
    rosterFpids,
  };
}

// A bid's own order of the list: its saved order, kept to players still
// listed, then any listed since in list order.
export function effectiveDropOrder(dropOrder: number[] | undefined, listFpids: number[]): number[] {
  const listed = new Set(listFpids);
  const order: number[] = [];
  for (const fpid of dropOrder ?? []) {
    if (listed.has(fpid) && !order.includes(fpid)) order.push(fpid);
  }
  for (const fpid of listFpids) {
    if (!order.includes(fpid)) order.push(fpid);
  }
  return order;
}

export interface OpenTeamBid {
  bid: Doc<"faAuctionBids">;
  cycle: Doc<"faAuctionCycles">;
}

// The team's bids in every open run - read per open cycle, so it never
// scans the team's bids from closed runs.
export async function listOpenTeamBids(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<OpenTeamBid[]> {
  const openCycles = await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_status", (q) => q.eq("seasonId", seasonId).eq("status", "open"))
    .collect();
  const perCycle = await Promise.all(
    openCycles.map(async (cycle) =>
      (
        await ctx.db
          .query("faAuctionBids")
          .withIndex("by_cycle_team", (q) => q.eq("cycleId", cycle._id).eq("teamId", teamId))
          .collect()
      ).map((bid) => ({ bid, cycle })),
    ),
  );
  return perCycle.flat();
}

export interface LeadingTeamBid extends OpenTeamBid {
  state: Doc<"faAuctionState">;
}

// The team's open bids that currently lead, each with its public board row.
export async function listLeadingTeamBids(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  openBids?: OpenTeamBid[],
): Promise<LeadingTeamBid[]> {
  const bids = openBids ?? (await listOpenTeamBids(ctx, seasonId, teamId));
  const withState = await Promise.all(
    bids.map(async ({ bid, cycle }) => ({
      bid,
      cycle,
      state: await ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", bid.fpid))
        .unique(),
    })),
  );
  return withState.filter(
    (row): row is LeadingTeamBid => row.state?.leadingTeamId === teamId,
  );
}

// The order wins resolve in at close: earlier close first, then (same
// moment) higher price first - closeCycle's own order.
function resolutionOrder(a: LeadingTeamBid, b: LeadingTeamBid): number {
  return (
    a.cycle.closesAt - b.cycle.closesAt ||
    b.state.currentPrice - a.state.currentPrice ||
    a.bid.fpid - b.bid.fpid
  );
}

// The drop check, run on every bid as if it wins (placeBid, Match and apply
// waiver, applyWaiver): open spots plus listed players must cover the bids
// the team already leads plus this one. `leading` leaves out this auction.
export async function assertHasDrop(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  leading: LeadingTeamBid[],
  now: number,
): Promise<void> {
  const context = await loadDropContext(ctx, season, teamId, now);
  if (dropCount(context) < leading.length + 1) {
    throw new Error(MISSING_DROP_MESSAGE);
  }
}

// Re-checks the team's leading bids against its drops and flags the ones
// that would fail if every run closed now: with D drops and W winning bids,
// the last W - D in close order. A flagged bid stays in place and keeps
// leading (and keeps its max held against the FAAB cap); the flag clears as
// soon as a drop appears. Bids that don't lead are never flagged. Writes
// only what changed.
export async function revalidateTeamDrops(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  now: number,
): Promise<void> {
  const openBids = await listOpenTeamBids(ctx, season._id, teamId);
  if (openBids.length === 0) return;
  const [context, leading] = await Promise.all([
    loadDropContext(ctx, season, teamId, now),
    listLeadingTeamBids(ctx, season._id, teamId, openBids),
  ]);
  leading.sort(resolutionOrder);
  const shortCount = Math.max(0, leading.length - dropCount(context));
  const shortIds = new Set(leading.slice(leading.length - shortCount).map((row) => row.bid._id));
  const leadingIds = new Set(leading.map((row) => row.bid._id));

  for (const { bid } of openBids) {
    const short = shortIds.has(bid._id);
    if (short && bid.shortDropAt === undefined) {
      await ctx.db.patch(bid._id, { shortDropAt: now });
      // The invalid-bid alert (story 106), right away.
      await scheduleInvalidBidAlert(ctx, bid._id);
    } else if (!short && bid.shortDropAt !== undefined) {
      await ctx.db.patch(bid._id, { shortDropAt: undefined });
      // Its invalid-bid alerts read as cleared (story 242).
      await scheduleInvalidBidCleared(ctx, bid, leadingIds.has(bid._id) ? "fixed" : "notLeading");
    }
  }
  for (const { bid, state } of leading) {
    const short = shortIds.has(bid._id);
    if ((state.leaderShortDrop ?? false) !== short) {
      await ctx.db.patch(state._id, { leaderShortDrop: short ? true : undefined });
    }
  }
}

export async function revalidateTeamsDrops(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  teamIds: Iterable<Id<"seasonTeams"> | undefined>,
  now: number,
): Promise<void> {
  for (const teamId of new Set(teamIds)) {
    if (teamId !== undefined) await revalidateTeamDrops(ctx, season, teamId, now);
  }
}

// A roster sync: players no longer on the team leave its drop list, then
// its leading bids are re-checked (an open spot may have appeared, or a
// listed player may be gone).
export async function syncDropListToRoster(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  rosterFpids: number[],
): Promise<void> {
  const season = await ctx.db.get(seasonId);
  if (!season) return;
  const stored = await loadDropList(ctx, seasonId, teamId);
  const now = Date.now();
  if (stored) {
    const onTeam = new Set(rosterFpids);
    const kept = stored.fpids.filter((fpid) => onTeam.has(fpid));
    if (kept.length !== stored.fpids.length) {
      await ctx.db.patch(stored._id, { fpids: kept, updatedAt: now });
    }
  }
  await revalidateTeamDrops(ctx, season, teamId, now);
}

export type ResolvedDrop = { openSpot: true } | { dropFpid: number };

// closeCycle's drop assignment, one run at a time: each win (in close
// order) takes an open spot if one is left, else the first player in its
// own order still on the team and not used by an earlier win. Null means
// nothing is left and the win fails. Each team's roster is read once, the
// first time it wins; flush() takes used drops off the lists.
export function createDropResolver(ctx: MutationCtx, season: Doc<"seasons">, now: number) {
  const teams = new Map<
    Id<"seasonTeams">,
    { context: DropContext; openSpots: number; used: Set<number> }
  >();

  return {
    async resolve(bid: Doc<"faAuctionBids">): Promise<ResolvedDrop | null> {
      let team = teams.get(bid.teamId);
      if (!team) {
        const context = await loadDropContext(ctx, season, bid.teamId, now);
        team = { context, openSpots: context.openSpots, used: new Set() };
        teams.set(bid.teamId, team);
      }
      if (team.openSpots > 0) {
        team.openSpots--;
        return { openSpot: true };
      }
      const used = team.used;
      const dropFpid = effectiveDropOrder(bid.dropOrder, team.context.listFpids).find(
        (fpid) => !used.has(fpid),
      );
      if (dropFpid === undefined) return null;
      used.add(dropFpid);
      return { dropFpid };
    },

    async flush(): Promise<void> {
      for (const { context, used } of teams.values()) {
        if (used.size === 0 || !context.storedList) continue;
        await ctx.db.patch(context.storedList._id, {
          fpids: context.storedList.fpids.filter((fpid) => !used.has(fpid)),
          updatedAt: now,
        });
      }
    },
  };
}

