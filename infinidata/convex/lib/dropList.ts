import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { scheduleInvalidBidAlert, scheduleInvalidBidCleared } from "./alerts";
import {
  chooseDrop,
  coverInOrder,
  planDrops,
  type DropChoice,
  type DropClaim,
} from "./dropMatching";

/**
 * Per-bid drop lists and the roster limit on bids (Shortcut #93, reworked
 * by #301).
 *
 * A bid needs a drop when the roster is full. Each bid keeps its own
 * ordered drop list (faAuctionBids.dropFpids): players on the team, first
 * choice first. A player can be on any number of bids' lists, as long as
 * the lists together give every bid the team is winning a different
 * player - a one-to-one assignment (lib/dropMatching.ts). Open roster spots
 * count as a drop for any bid and are used first.
 *
 * Bids have a priority: earlier close, then higher price - the order wins
 * resolve in at close. Every bid is checked as if it wins (assertBidDrops):
 * the bids the team leads plus this one must all be covered. A leading bid
 * that loses its drop later - a listed player traded away on the platform,
 * the roster filling up - stays in place and keeps leading, flagged
 * (revalidateTeamDrops), lowest priority first. At close each win takes an
 * open spot or the highest player on its own list that still leaves a full
 * assignment for the team's other winning bids (createDropResolver), so
 * order only decides who gets a preferred player, never whether a bid keeps
 * a drop. A win with nothing left fails.
 *
 * Secret, like max bids: a bid's list is only ever read back by the team's
 * own managers (displayTeamIds) - never another team and never the
 * commissioner, who may bid for any team but doesn't see this. Others only
 * ever see that a leader is short a drop. The team-facing query and
 * mutations live in infinileague/auction/dropList.ts; this file is shared
 * with bids.ts, cycles.ts and the roster sync (rosterSync.ts).
 *
 * Before #301 a team kept one list (faAuctionDropLists) and each bid an
 * order of it (dropOrder). A bid with no list of its own yet reads that
 * effective order until infinileague/auction/dropList.ts's
 * backfillBidDropLists has run.
 */

// A win that filled an open spot takes that spot as soon as the run closes,
// but the platform roster only shows the new player once the move is made
// there. Until a sync shows the player (or this long passes, in case the move was
// never made), the spot counts as taken.
export const PENDING_MOVE_MS = 3 * 24 * 60 * 60 * 1000;

// Every active roster spot the league has - seasons.rosterSlots, which
// each provider's settings mapping fills without IR/taxi slots.
function rosterCapacity(season: Doc<"seasons">): number {
  return Object.values(season.rosterSlots).reduce((sum, count) => sum + count, 0);
}

export interface DropContext {
  // Active spots nobody fills, after wins whose move isn't on the platform
  // yet.
  openSpots: number;
  // Players on the team in an active spot - the only ones whose drop opens
  // a spot. An IR player can stay listed but doesn't count.
  activeFpids: Set<number>;
  rosterFpids: Set<number>;
  // The team's list from before #301, read only when a bid has no list of
  // its own yet.
  legacyList: Doc<"faAuctionDropLists"> | null;
}

async function loadLegacyList(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"faAuctionDropLists"> | null> {
  return await ctx.db
    .query("faAuctionDropLists")
    .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId))
    .unique();
}

// `bids` are the bids the caller will read lists for: the old team list is
// read only when one of them has no list of its own.
export async function loadDropContext(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  now: number,
  bids: ReadonlyArray<Doc<"faAuctionBids">> = [],
): Promise<DropContext> {
  const needsLegacy = bids.some((bid) => bid.dropFpids === undefined);
  const [roster, legacyList, recentLedger] = await Promise.all([
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect(),
    needsLegacy ? loadLegacyList(ctx, season._id, teamId) : Promise.resolve(null),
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
    activeFpids,
    rosterFpids,
    legacyList,
  };
}

// A bid's stored list: its own, or - for a bid from before #301 - its
// order of the old team list (its saved order, then the rest in list
// order). Players who left the team since are dropped.
export function bidDropList(
  bid: Pick<Doc<"faAuctionBids">, "dropFpids" | "dropOrder">,
  context: DropContext,
): number[] {
  let list: number[];
  if (bid.dropFpids !== undefined) {
    list = bid.dropFpids;
  } else {
    const legacy = context.legacyList?.fpids ?? [];
    const listed = new Set(legacy);
    list = [...(bid.dropOrder ?? []).filter((fpid) => listed.has(fpid)), ...legacy];
  }
  return [...new Set(list)].filter((fpid) => context.rosterFpids.has(fpid));
}

// The players on a list whose drop would open an active spot.
export function usableDrops(list: readonly number[], context: DropContext): number[] {
  return list.filter((fpid) => context.activeFpids.has(fpid));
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

// Where a bid stands in the order wins resolve in at close: earlier close
// first, then (same moment) higher price first - closeCycle's own order -
// then fpid so it's always deterministic.
export interface BidPriority {
  closesAt: number;
  price: number;
  fpid: number;
}

export function comparePriority(a: BidPriority, b: BidPriority): number {
  return a.closesAt - b.closesAt || b.price - a.price || a.fpid - b.fpid;
}

export function leadingPriority(row: LeadingTeamBid): BidPriority {
  return { closesAt: row.cycle.closesAt, price: row.state.currentPrice, fpid: row.bid.fpid };
}

// A bid on its way in (placeBid) sits where it would if it won: at the
// price it leads at, or - not leading yet - at its max, the most it can
// cost.
export function newBidPriority(
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  maxBid: number,
  state: Doc<"faAuctionState"> | null,
  teamId: Id<"seasonTeams">,
): BidPriority {
  const price = state?.leadingTeamId === teamId ? state.currentPrice : maxBid;
  return { closesAt: cycle.closesAt, price, fpid };
}

// One bid in a drop check: its key, priority and full stored list.
export interface CheckBid<K> {
  key: K;
  priority: BidPriority;
  list: readonly number[];
}

export interface DropCheck<K> {
  // Bids the assignment leaves without a drop, lowest priority last.
  short: K[];
  // Different drops the bids need (bids minus open spots) and the
  // different usable players their lists hold together.
  needed: number;
  have: number;
}

// The matching every check uses: bids in priority order, each with its
// usable list.
export function checkDrops<K>(bids: ReadonlyArray<CheckBid<K>>, context: DropContext): DropCheck<K> {
  const sorted = [...bids].sort((a, b) => comparePriority(a.priority, b.priority));
  const claims: DropClaim<K>[] = sorted.map((bid) => ({
    key: bid.key,
    list: usableDrops(bid.list, context),
  }));
  const distinct = new Set(claims.flatMap((claim) => claim.list));
  return {
    short: coverInOrder(claims, context.openSpots).short,
    needed: Math.max(0, bids.length - context.openSpots),
    have: distinct.size,
  };
}

// What closing every run now would do with these winning bids: each one's
// drop (an open spot or a player), or null when it would fail.
export function planTeamDrops<K>(
  bids: ReadonlyArray<CheckBid<K>>,
  context: DropContext,
): Map<K, DropChoice | null> {
  const sorted = [...bids].sort((a, b) => comparePriority(a.priority, b.priority));
  return planDrops(
    sorted.map((bid) => ({ key: bid.key, list: usableDrops(bid.list, context) })),
    context.openSpots,
  );
}

// Re-checks the team's leading bids against its drops and flags the ones
// the assignment leaves without a drop, lowest priority first. A flagged
// bid stays in place and keeps leading (and keeps its max held against the
// FAAB cap); the flag clears as soon as a drop appears. Bids that don't
// lead are never flagged. Writes only what changed.
export async function revalidateTeamDrops(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  now: number,
): Promise<void> {
  const openBids = await listOpenTeamBids(ctx, season._id, teamId);
  if (openBids.length === 0) return;
  const leading = await listLeadingTeamBids(ctx, season._id, teamId, openBids);
  const context = await loadDropContext(
    ctx,
    season,
    teamId,
    now,
    leading.map((row) => row.bid),
  );
  const { short } = checkDrops(
    leading.map((row) => ({
      key: row.bid._id,
      priority: leadingPriority(row),
      list: bidDropList(row.bid, context),
    })),
    context,
  );
  const shortIds = new Set(short);
  const leadingIds = new Set(leading.map((row) => row.bid._id));

  for (const { bid } of openBids) {
    const isShort = shortIds.has(bid._id);
    if (isShort && bid.shortDropAt === undefined) {
      await ctx.db.patch(bid._id, { shortDropAt: now });
      // The invalid-bid alert (story 106), right away.
      await scheduleInvalidBidAlert(ctx, bid._id);
    } else if (!isShort && bid.shortDropAt !== undefined) {
      await ctx.db.patch(bid._id, { shortDropAt: undefined });
      // Its invalid-bid alerts read as cleared (story 242).
      await scheduleInvalidBidCleared(ctx, bid, leadingIds.has(bid._id) ? "fixed" : "notLeading");
    }
  }
  for (const { bid, state } of leading) {
    const isShort = shortIds.has(bid._id);
    if ((state.leaderShortDrop ?? false) !== isShort) {
      await ctx.db.patch(state._id, { leaderShortDrop: isShort ? true : undefined });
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

// A roster sync: players no longer on the team leave its bids' lists (and
// the old team list, while it's still read), then its leading bids are
// re-checked (an open spot may have appeared, or a listed player may be
// gone).
export async function syncDropListToRoster(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  rosterFpids: number[],
): Promise<void> {
  const season = await ctx.db.get(seasonId);
  if (!season) return;
  const now = Date.now();
  const onTeam = new Set(rosterFpids);
  for (const { bid } of await listOpenTeamBids(ctx, seasonId, teamId)) {
    if (bid.dropFpids === undefined) continue;
    const kept = bid.dropFpids.filter((fpid) => onTeam.has(fpid));
    if (kept.length !== bid.dropFpids.length) {
      await ctx.db.patch(bid._id, { dropFpids: kept });
    }
  }
  const legacy = await loadLegacyList(ctx, seasonId, teamId);
  if (legacy) {
    const kept = legacy.fpids.filter((fpid) => onTeam.has(fpid));
    if (kept.length !== legacy.fpids.length) {
      await ctx.db.patch(legacy._id, { fpids: kept, updatedAt: now });
    }
  }
  await revalidateTeamDrops(ctx, season, teamId, now);
}

export type ResolvedDrop = DropChoice;

function auctionKey(cycleId: Id<"faAuctionCycles">, fpid: number): string {
  return `${cycleId}:${fpid}`;
}

// closeCycle's drop assignment for one run. Wins come in close order
// (higher price first); each takes chooseDrop's pick: an open spot if one
// is left, else the highest player on its own list that still leaves a full
// assignment for the team's other winning bids - its later wins in this run
// and the bids it leads in runs still open. Null means nothing is left and
// the win fails. Each team's roster and bids are read once, the first time
// it wins; done() marks a player's auction in this run as settled (won,
// failed or voided) so it stops holding a drop; flush() takes used drops
// off the team's other bids' lists.
export function createDropResolver(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  cycleId: Id<"faAuctionCycles">,
  now: number,
) {
  interface TeamState {
    context: DropContext;
    openSpots: number;
    used: Set<number>;
    // The team's other winning bids still to resolve, by auction.
    pending: Map<string, CheckBid<string>>;
    openBids: OpenTeamBid[];
  }
  const teams = new Map<Id<"seasonTeams">, TeamState>();
  const settled = new Set<string>();

  async function teamState(teamId: Id<"seasonTeams">): Promise<TeamState> {
    let team = teams.get(teamId);
    if (team) return team;
    const openBids = await listOpenTeamBids(ctx, season._id, teamId);
    const leading = await listLeadingTeamBids(ctx, season._id, teamId, openBids);
    const context = await loadDropContext(
      ctx,
      season,
      teamId,
      now,
      openBids.map((row) => row.bid),
    );
    const pending = new Map<string, CheckBid<string>>();
    for (const row of leading) {
      const key = auctionKey(row.cycle._id, row.bid.fpid);
      pending.set(key, {
        key,
        priority: leadingPriority(row),
        list: bidDropList(row.bid, context),
      });
    }
    team = { context, openSpots: context.openSpots, used: new Set(), pending, openBids };
    teams.set(teamId, team);
    return team;
  }

  return {
    async resolve(bid: Doc<"faAuctionBids">): Promise<ResolvedDrop | null> {
      const team = await teamState(bid.teamId);
      const key = auctionKey(cycleId, bid.fpid);
      team.pending.delete(key);
      const others = [...team.pending.values()]
        .filter((other) => !settled.has(other.key))
        .sort((a, b) => comparePriority(a.priority, b.priority))
        .map((other) => ({ key: other.key, list: usableDrops(other.list, team.context) }));
      const choice = chooseDrop(
        { key, list: usableDrops(bidDropList(bid, team.context), team.context) },
        others,
        team.openSpots,
        team.used,
      );
      if (choice && "openSpot" in choice) team.openSpots--;
      else if (choice) team.used.add(choice.dropFpid);
      return choice;
    },

    // This run's auction on `fpid` is settled - whoever led it no longer
    // needs a drop for it.
    done(fpid: number): void {
      settled.add(auctionKey(cycleId, fpid));
    },

    async flush(): Promise<void> {
      for (const team of teams.values()) {
        if (team.used.size === 0) continue;
        for (const { bid, cycle } of team.openBids) {
          if (cycle._id === cycleId) continue;
          const list = bid.dropFpids;
          if (list === undefined || !list.some((fpid) => team.used.has(fpid))) continue;
          await ctx.db.patch(bid._id, { dropFpids: list.filter((fpid) => !team.used.has(fpid)) });
        }
        const legacy = team.context.legacyList;
        if (legacy && legacy.fpids.some((fpid) => team.used.has(fpid))) {
          await ctx.db.patch(legacy._id, {
            fpids: legacy.fpids.filter((fpid) => !team.used.has(fpid)),
            updatedAt: now,
          });
        }
      }
    },
  };
}
