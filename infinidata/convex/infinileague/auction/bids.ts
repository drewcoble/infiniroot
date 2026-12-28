import { v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { getCurrentUserId } from "../../lib/currentUser";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonParticipant, requireTeamAccess } from "../../lib/access";
import { scheduleCycleClose } from "../../lib/auctionClose";
import { scheduleInvalidBidCleared, scheduleOutbidAlert } from "../../lib/alerts";
import { leagueFaab, readFaabMode, teamRemainingFaab } from "../../lib/faabLedger";
import type { CycleType } from "./eligibility";
import { listOpenCyclesForSeason, resolveOpenCycleForFpid } from "./cycleScope";
import {
  bidDropList,
  listLeadingTeamBids,
  listOpenTeamBids,
  loadDropContext,
  revalidateTeamsDrops,
  type LeadingTeamBid,
} from "../../lib/dropList";
import { checkDraftDrops, playerNames, type DraftDrops } from "./dropList";
import { getPlayerDisplayInfoByFpid, type PlayerDisplayInfo } from "./players";
import { POSITIONS } from "../../positions";
import {
  listBidsForPlayer,
  loadWaiverPositions,
  rankBids,
  readBidRules,
  recomputeAuctionState,
  type RecomputedAuction,
  type WaiverPositions,
} from "./ranking";
import { assertTeamMayBid } from "./calendar";

const MS_PER_MINUTE = 60 * 1000;

// The auctions this team CURRENTLY LEADS, across EVERY open cycle this
// season, leaving out one player (the one being bid on). Several cycles
// (the weekly one plus any number of daily/manual ones) can be open at
// once, so the FAAB cap and the drop check both have to look across all of
// them or a team could pass each check independently in each run and
// collectively over-commit. A bid whose cycle already closed doesn't count
// - its win is already in the FAAB ledger (lib/faabLedger.ts). A leading
// bid flagged short a drop still counts: its max stays held until close.
async function leadingBidsExcept(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  except: { cycleId: Id<"faAuctionCycles">; fpid: number },
): Promise<LeadingTeamBid[]> {
  return (await listLeadingTeamBids(ctx, seasonId, teamId)).filter(
    ({ bid }) => !(bid.cycleId === except.cycleId && bid.fpid === except.fpid),
  );
}

// Since the price paid is always <= the winner's own max (second-price
// rule), summing maxes is a safe, conservative bound.
function maxTotal(leading: LeadingTeamBid[]): number {
  return leading.reduce((total, { bid }) => total + bid.maxBid, 0);
}

// The team's remaining FAAB from the ledger (lib/faabLedger.ts), before
// any open bids.
async function remainingFaab(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<number> {
  const team = await ctx.db.get(teamId);
  if (!team) {
    throw new Error("Team not found.");
  }
  return await teamRemainingFaab(ctx, season, team, await readFaabMode(ctx, season._id));
}

// The bid's drop list, and players added to the team's other bids in the
// same call (the bid sheet's reconcile step). Absent dropFpids keeps an
// existing bid's list (a new bid starts with none).
interface BidDrops {
  dropFpids?: number[] | undefined;
  addDrops?: Array<{ fpid: number; fpids: number[] }> | undefined;
}

// The lists placeBid saves once every check passes.
interface CheckedDrops {
  thisList: number[];
  // Other open bids whose lists grew, by bid.
  additions: Array<{ bidId: Id<"faAuctionBids">; dropFpids: number[] }>;
}

// The FAAB and drop checks, run on every bid as if it wins: this max plus
// the maxes of the bids the team already leads must fit its remaining FAAB,
// and the bids it leads plus this one must each get a different drop - an
// open spot or a player from its own list (lib/dropList.ts). Checking only
// bids that happened to take the lead would let a team stack bids it can't
// pay for or make room for, and hope ties or cancels fall its way.
async function assertBidFits(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  ownTeam: boolean,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  maxBid: number,
  drops: BidDrops,
  now: number,
): Promise<CheckedDrops> {
  const leading = await leadingBidsExcept(ctx, season._id, teamId, { cycleId: cycle._id, fpid });
  const remaining = await remainingFaab(ctx, season, teamId);
  const total = maxBid + maxTotal(leading);
  if (total > remaining) {
    throw new Error(
      `Winning this bid would commit $${total} total across your winning bids - more than your $${remaining} remaining FAAB.`,
    );
  }

  // Another team's other bids' lists are secret even from the commissioner
  // acting for it, so only its own managers can add to them.
  if (!ownTeam && (drops.addDrops?.length ?? 0) > 0) {
    throw new Error("Only this team's managers can change its other bids' drop lists.");
  }
  const draft: DraftDrops = {
    fpid,
    maxBid,
    dropFpids: drops.dropFpids,
    addDrops: drops.addDrops,
  };
  const { check, thisKey, thisList, lists, openBids, leading: winning } =
    await checkDraftDrops(ctx, season, teamId, cycle, draft, now);
  if (check.short.length > 0) {
    if (check.short.includes(thisKey)) {
      throw new Error(MISSING_DROP_MESSAGE);
    }
    if (!ownTeam) {
      throw new Error(
        "This bid would leave one of this team's winning bids without a drop. Its own managers can add players to that bid's drop list.",
      );
    }
    const shortFpids = winning
      .filter(({ bid }) => check.short.includes(bid._id))
      .map(({ bid }) => bid.fpid);
    const names = await playerNames(ctx, shortFpids);
    throw new Error(
      `This bid would leave your winning bid on ${shortFpids.map((id) => names.get(id)).join(" and ")} without a drop. Add a player to ${shortFpids.length === 1 ? "that bid's" : "those bids'"} drop list too.`,
    );
  }

  const additions: CheckedDrops["additions"] = [];
  for (const addition of drops.addDrops ?? []) {
    const row = openBids.find(({ bid }) => bid.fpid === addition.fpid)!;
    additions.push({ bidId: row.bid._id, dropFpids: lists.get(addition.fpid)! });
  }
  return { thisList, additions };
}

// Bug 353: "roster is full" read wrong when the team had empty spots that
// its winning bids already use, so this names both.
const MISSING_DROP_MESSAGE =
  "Add a player to this bid's drop list to make room for it. Your roster has no spot left once the bids you're winning are counted.";

// A bid change can move the lead: the team that lost it frees a drop, the
// team that took it needs one. Both get re-checked.
async function revalidateLeaders(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  ranked: RecomputedAuction,
  now: number,
): Promise<void> {
  await revalidateTeamsDrops(
    ctx,
    season,
    [ranked.previousLeaderId, ranked.sorted[0]?.teamId],
    now,
  );
}

// Anti-snipe: a challenger's move inside the window (a bid from a team that
// wasn't leading, or an applied waiver) extends the close and reschedules
// the exact close job - the standard "soft close" pattern silent auctions
// use to stop last-second sniping. The leader raising its own max never
// extends it: it gives nobody anything new to answer. Same for every cycle
// type.
// A later close can change which of a team's winning bids would resolve
// last, but only against bids in OTHER open runs (bids in one run all close
// together), so the leaders here are re-checked only when another run is
// open - with one open run there's nothing to re-check.
async function extendCloseForChallenger(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  cycle: Doc<"faAuctionCycles">,
  antiSnipeMinutes: number,
  now: number,
): Promise<void> {
  if (cycle.closesAt - now >= antiSnipeMinutes * MS_PER_MINUTE) return;
  const newClosesAt = now + antiSnipeMinutes * MS_PER_MINUTE;
  if (cycle.closeJobId) {
    await ctx.scheduler.cancel(cycle.closeJobId);
  }
  const newJobId = await scheduleCycleClose(ctx, cycle._id, newClosesAt);
  await ctx.db.patch(cycle._id, { closesAt: newClosesAt, closeJobId: newJobId });

  const openCycles = await listOpenCyclesForSeason(ctx, season._id);
  if (openCycles.length <= 1) return;
  const states = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
    .collect();
  await revalidateTeamsDrops(
    ctx,
    season,
    states.map((state) => state.leadingTeamId),
    now,
  );
}

// The team that led before this bid lost the lead: it gets an outbid alert
// (story 106) - scheduled, so this transaction only adds one scheduler
// write. A canceled $0 bid never alerts (cancelBid doesn't call this).
async function alertOutbidLeader(
  ctx: MutationCtx,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  previousLeaderId: Id<"seasonTeams"> | undefined,
  ranked: RecomputedAuction,
): Promise<void> {
  const leaderId = ranked.sorted[0]?.teamId;
  if (previousLeaderId === undefined || leaderId === undefined || leaderId === previousLeaderId) {
    return;
  }
  await scheduleOutbidAlert(ctx, { cycleId: cycle._id, fpid, teamId: previousLeaderId });
}

// The team's bid on this player in a cycle that's still open, if any.
async function findOpenBid(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  fpid: number,
  now: number,
): Promise<{ bid: Doc<"faAuctionBids">; cycle: Doc<"faAuctionCycles"> } | null> {
  const openBids = await listOpenTeamBids(ctx, seasonId, teamId);
  return openBids.find(({ bid, cycle }) => bid.fpid === fpid && cycle.closesAt > now) ?? null;
}

// Remaining FAAB minus the maxes on auctions the team is currently winning
// (leaving out this player) - what the all-in match compares against.
async function availableFaab(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  cycleId: Id<"faAuctionCycles">,
  fpid: number,
): Promise<number> {
  const remaining = await remainingFaab(ctx, season, teamId);
  return remaining - maxTotal(await leadingBidsExcept(ctx, season._id, teamId, { cycleId, fpid }));
}

// The team's bid that holds its waiver, in ANY open run this season (weekly
// and daily alike) - a team has one waiver, on one winning auction at a
// time. A waiver is cleared the moment its bid stops leading, so this is
// always a winning bid; one left on a closed run's bid doesn't count.
// `except` leaves out the auction being asked about.
async function findHeldWaiver(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  except?: { cycleId: Id<"faAuctionCycles">; fpid: number },
): Promise<Doc<"faAuctionBids"> | null> {
  const openBids = await listOpenTeamBids(ctx, seasonId, teamId);
  const held = openBids.find(
    ({ bid }) =>
      bid.waiverAppliedAt !== undefined &&
      !(except && bid.cycleId === except.cycleId && bid.fpid === except.fpid),
  );
  return held?.bid ?? null;
}

export interface PlaceBidResult {
  // The bid leads after ranking.
  leading: boolean;
  // Its max equals the leader's, but the leader holds it (it reached that
  // max first, or holds it on waiver): the bidder isn't winning and is
  // offered Increase bid or Apply waiver (getTieStatus).
  matchedLeader: boolean;
  // Match and apply waiver only: the waiver went on and took the lead.
  waiverApplied: boolean;
}

const bidArgs = {
  seasonId: v.id("seasons"),
  teamId: v.id("seasonTeams"),
  fpid: v.number(),
  maxBid: v.number(),
  // This bid's drop list, first choice first: rostered players, any of
  // whom may be on the team's other bids' lists too. Absent keeps an
  // existing bid's list; a new bid without one relies on open spots.
  dropFpids: v.optional(v.array(v.number())),
  // The reconcile step: players added to the team's other open bids'
  // lists in the same call, so it all saves at once - accepted only when
  // every bid then gets a drop. The team's own managers only.
  addDrops: v.optional(v.array(v.object({ fpid: v.number(), fpids: v.array(v.number()) }))),
};

type BidArgs = {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
  maxBid: number;
} & BidDrops;

// The eBay-style proxy bidding engine - see the bidding rules doc's
// decision trees. Every check runs before the auction is ranked, and each
// is a hard rejection, not a warning: run open, $1 over the price, raise
// only, FAAB and a drop as if this bid wins, and waiver eligibility
// re-checked at bid time (not just "not currently rostered"). A bid is never refused only
// because it happened to take the lead. `allIn` is Match and apply waiver:
// the all-in match replaces the $1 rule, and the waiver goes on in the same
// transaction.
async function placeBidHandler(
  ctx: MutationCtx,
  args: BidArgs,
  allIn: boolean,
): Promise<PlaceBidResult> {
  const { season, ownTeam } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
  await assertTeamMayBid(ctx, args.seasonId, args.teamId);
  const userId = await getCurrentUserId(ctx);
  if (!userId) {
    throw new Error("You must be signed in.");
  }

  // A sanity check that the amount is a whole dollar figure at all; the
  // $1 rule below is the real per-context floor.
  if (!Number.isInteger(args.maxBid) || args.maxBid < 0) {
    throw new Error("Bid must be a whole dollar amount, $0 or more.");
  }

  const now = Date.now();
  // Resolves which of the season's potentially-several open cycles (the
  // weekly one, or the daily/manual cycle this fpid is locked to)
  // this bid actually belongs to - see cycleScope.ts's own comment. Null
  // covers both "no open cycle at all" and "not currently eligible",
  // which under this model are really the same question.
  const cycle = await resolveOpenCycleForFpid(ctx, season, args.fpid);
  if (!cycle) {
    throw new Error("This player isn't currently up for bid.");
  }
  if (cycle.closesAt <= now) {
    throw new Error("This auction cycle has already closed.");
  }

  const rules = await readBidRules(ctx, args.seasonId);

  const existingBid = await ctx.db
    .query("faAuctionBids")
    .withIndex("by_cycle_fpid_team", (q) =>
      q.eq("cycleId", cycle._id).eq("fpid", args.fpid).eq("teamId", args.teamId),
    )
    .unique();
  if (existingBid && args.maxBid <= existingBid.maxBid) {
    throw new Error(`Your bid must be higher than your current max ($${existingBid.maxBid}).`);
  }

  const state = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", args.fpid))
    .unique();
  const alreadyLeading = state?.leadingTeamId === args.teamId;

  if (allIn) {
    // The all-in match: the current winning bid, exactly, when that's every
    // dollar of the team's available FAAB - so it can tie and apply its
    // waiver instead of being refused by the $1 rule.
    if (!state) {
      throw new Error("There's no winning bid to match.");
    }
    if (alreadyLeading) {
      throw new Error("You're already leading this player.");
    }
    const available = await availableFaab(ctx, season, args.teamId, cycle._id, args.fpid);
    if (args.maxBid !== available) {
      throw new Error(
        `Match and apply waiver is only for a bid of exactly your available FAAB ($${available}).`,
      );
    }
    if (args.maxBid !== state.currentPrice) {
      throw new Error(
        `Match and apply waiver must match the current winning bid ($${state.currentPrice}) exactly.`,
      );
    }
    const teams = await loadWaiverPositions(ctx, args.seasonId);
    const myPosition = teams.get(args.teamId);
    if (myPosition === undefined) {
      throw new Error(
        "Your team has no waiver position yet. Ask your commissioner to set the waiver order.",
      );
    }
    if (await findHeldWaiver(ctx, args.seasonId, args.teamId)) {
      throw new Error("Your waiver is already on a winning bid.");
    }
    // A leader holding the tie on a better waiver spot can't be beaten by
    // this waiver, so the match would only be a bid at the current price -
    // which the $1 rule refuses. (A leader on waiver holds a tie, so its
    // max is the price: there's no hidden max above it here.)
    const leaderPosition =
      state.leadingTeamId !== undefined ? teams.get(state.leadingTeamId) : undefined;
    if (state.leaderOnWaiver && leaderPosition !== undefined && leaderPosition < myPosition) {
      throw new Error(
        `The leader's waiver #${leaderPosition} is ahead of yours (#${myPosition}). Only a raise takes the lead.`,
      );
    }
  } else if (!alreadyLeading) {
    // The $1 rule: anyone but the leader must clear the visible price by
    // minIncrement; the leader may raise its own max freely. On a player
    // whose price is $0, a $0 bid is accepted so it can tie (and then apply
    // a waiver).
    const requiredMin = !state
      ? rules.startingBid
      : state.currentPrice === 0
        ? 0
        : state.currentPrice + rules.minIncrement;
    if (args.maxBid < requiredMin) {
      throw new Error(`Your bid must be at least $${requiredMin}.`);
    }
  }

  const drops = await assertBidFits(
    ctx,
    season,
    args.teamId,
    ownTeam,
    cycle,
    args.fpid,
    args.maxBid,
    { dropFpids: args.dropFpids, addDrops: args.addDrops },
    now,
  );

  // maxPlacedAt moves on every raise: first bid wins compares when each
  // team placed its current max, so raising later to match the leader
  // doesn't take the tie.
  let bidId: Id<"faAuctionBids">;
  if (existingBid) {
    bidId = existingBid._id;
    await ctx.db.patch(bidId, {
      maxBid: args.maxBid,
      updatedAt: now,
      maxPlacedAt: now,
      ...(args.dropFpids !== undefined ? { dropFpids: drops.thisList } : {}),
    });
  } else {
    bidId = await ctx.db.insert("faAuctionBids", {
      cycleId: cycle._id,
      seasonId: args.seasonId,
      fpid: args.fpid,
      teamId: args.teamId,
      bidderUserId: userId,
      maxBid: args.maxBid,
      createdAt: now,
      updatedAt: now,
      maxPlacedAt: now,
      dropFpids: drops.thisList,
    });
  }
  for (const addition of drops.additions) {
    await ctx.db.patch(addition.bidId, { dropFpids: addition.dropFpids });
  }

  let ranked = await recomputeAuctionState(ctx, cycle, args.fpid, rules, now);
  const previousLeaderId = ranked.previousLeaderId;
  let waiverApplied = false;
  if (allIn) {
    // The waiver only helps on an equal max: if the leader's hidden max is
    // higher, the bid stands and simply isn't winning.
    const status = await computeTieStatus(ctx, cycle, args.fpid, args.teamId);
    if (status && !status.leading && status.canApplyWaiver) {
      await ctx.db.patch(bidId, { waiverAppliedAt: now });
      ranked = await recomputeAuctionState(ctx, cycle, args.fpid, rules, now);
      waiverApplied = true;
    }
  }
  await revalidateLeaders(ctx, season, { ...ranked, previousLeaderId }, now);
  // New lists can fix this team's flagged bids even when it doesn't lead.
  if (args.dropFpids !== undefined || drops.additions.length > 0) {
    await revalidateTeamsDrops(ctx, season, [args.teamId], now);
  }
  await alertOutbidLeader(ctx, cycle, args.fpid, previousLeaderId, ranked);

  if (!alreadyLeading) {
    await extendCloseForChallenger(ctx, season, cycle, rules.antiSnipeMinutes, now);
  }

  const leader = ranked.sorted[0]!;
  const leading = leader.teamId === args.teamId;
  return {
    leading,
    matchedLeader: !leading && leader.maxBid === args.maxBid,
    waiverApplied,
  };
}

export const placeBid = mutation({
  args: bidArgs,
  handler: async (ctx, args): Promise<PlaceBidResult> => await placeBidHandler(ctx, args, false),
});

// Match and apply waiver #N - the all-in match as one action (the bid
// sheet's confirm step comes first). Counts as a new bid.
export const matchAndApplyWaiver = mutation({
  args: bidArgs,
  handler: async (ctx, args): Promise<PlaceBidResult> => await placeBidHandler(ctx, args, true),
});

export interface AllInOption {
  // The current winning bid, which is also exactly the team's available
  // FAAB.
  price: number;
  myWaiverPosition: number;
  leaderTeamName: string;
  leaderWaiverPosition: number | null;
  // The leader could answer the applied waiver with its own spot.
  leaderCanAnswerWithWaiver: boolean;
}

// Whether the bid sheet offers Match and apply waiver #N on this player:
// the team isn't leading, the current winning bid equals its available FAAB
// exactly, it has a waiver spot, and its waiver isn't already on a winning
// bid in any open run. Null otherwise.
export const getAllInOption = query({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams"), fpid: v.number() },
  handler: async (ctx, args): Promise<AllInOption | null> => {
    const { season } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
    const cycle = await resolveOpenCycleForFpid(ctx, season, args.fpid);
    if (!cycle || cycle.closesAt <= Date.now()) return null;
    const state = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", args.fpid))
      .unique();
    // A $0 player is the other exception: a plain $0 bid already ties.
    if (!state?.leadingTeamId || state.leadingTeamId === args.teamId || state.currentPrice === 0) {
      return null;
    }
    const existing = await ctx.db
      .query("faAuctionBids")
      .withIndex("by_cycle_fpid_team", (q) =>
        q.eq("cycleId", cycle._id).eq("fpid", args.fpid).eq("teamId", args.teamId),
      )
      .unique();
    if (existing && existing.maxBid >= state.currentPrice) return null;
    const available = await availableFaab(ctx, season, args.teamId, cycle._id, args.fpid);
    if (available !== state.currentPrice) return null;

    const positions = await loadWaiverPositions(ctx, args.seasonId);
    const myPosition = positions.get(args.teamId);
    if (myPosition === undefined || (await findHeldWaiver(ctx, args.seasonId, args.teamId))) {
      return null;
    }
    const leaderPosition = positions.get(state.leadingTeamId) ?? null;
    // A leader holding it on a better spot can't be beaten by a waiver.
    if (state.leaderOnWaiver && leaderPosition !== null && leaderPosition < myPosition) {
      return null;
    }
    const leader = await ctx.db.get(state.leadingTeamId);
    return {
      price: state.currentPrice,
      myWaiverPosition: myPosition,
      leaderTeamName: leader?.name ?? "Another team",
      leaderWaiverPosition: leaderPosition,
      leaderCanAnswerWithWaiver: leaderPosition !== null && leaderPosition < myPosition,
    };
  },
});

// Puts the team's waiver spot on an auction where it matched the leader's
// max but isn't winning - it then leads at the same price. Allowed when the
// leader has no waiver applied, or when the team's spot is ahead of the
// leader's applied one. A team has one waiver, on one winning auction at a
// time across every open run: it can't be moved (that would be the same as
// lowering a max), and it frees up only when the team is outbid there - for
// any open run. Counts as a new
// bid, so it re-runs the FAAB check and extends the close like a
// challenger's bid. The confirm step lives in the bid sheet.
export const applyWaiver = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { season, ownTeam } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
    await assertTeamMayBid(ctx, args.seasonId, args.teamId);
    const now = Date.now();
    const found = await findOpenBid(ctx, args.seasonId, args.teamId, args.fpid, now);
    if (!found) {
      throw new Error("You don't have an open bid on this player.");
    }
    const { bid, cycle } = found;

    const status = await computeTieStatus(ctx, cycle, args.fpid, args.teamId);
    if (!status || status.leading) {
      throw new Error(
        status?.leading
          ? "You're already leading this player."
          : "You can apply your waiver only when your bid matches the leader's max.",
      );
    }
    if (status.blockedReason === "noPosition") {
      throw new Error("Your team has no waiver position yet. Ask your commissioner to set the waiver order.");
    }
    if (status.blockedReason === "usedElsewhere") {
      throw new Error(
        `Your waiver is already on ${status.waiverHeldOn?.playerName ?? "another player"}, where you're winning. Waivers can't be moved.`,
      );
    }
    if (status.blockedReason === "spotBehind") {
      throw new Error(
        `${status.rivalTeamName}'s waiver #${status.rivalWaiverPosition} is ahead of yours (#${status.myWaiverPosition}). Only a raise takes the lead.`,
      );
    }

    await assertBidFits(ctx, season, args.teamId, ownTeam, cycle, args.fpid, bid.maxBid, {}, now);
    await ctx.db.patch(bid._id, { waiverAppliedAt: now, updatedAt: now });
    const rules = await readBidRules(ctx, args.seasonId);
    const ranked = await recomputeAuctionState(ctx, cycle, args.fpid, rules, now);
    await revalidateLeaders(ctx, season, ranked, now);
    await alertOutbidLeader(ctx, cycle, args.fpid, ranked.previousLeaderId, ranked);
    await extendCloseForChallenger(ctx, season, cycle, rules.antiSnipeMinutes, now);
  },
});

// Takes back a $0 bid while its run is open - any bid over $0 is locked in
// and can only be raised. Re-ranks the player's auction (the next bid in
// line may take the lead, and needs a drop for it), frees the drop it was
// holding, and never extends the close.
export const cancelBid = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
    const now = Date.now();
    const found = await findOpenBid(ctx, args.seasonId, args.teamId, args.fpid, now);
    if (!found) {
      throw new Error("You don't have an open bid on this player.");
    }
    if (found.bid.maxBid > 0) {
      throw new Error("Bids over $0 are locked in. You can only raise them.");
    }

    await ctx.db.delete(found.bid._id);
    // A flagged $0 bid taken back: its invalid-bid alert reads as cleared.
    await scheduleInvalidBidCleared(ctx, found.bid, "removed");
    const ranked = await recomputeAuctionState(
      ctx,
      found.cycle,
      args.fpid,
      await readBidRules(ctx, args.seasonId),
      now,
    );
    await revalidateLeaders(ctx, season, ranked, now);
  },
});

export interface TieStatus {
  cycleId: Id<"faAuctionCycles">;
  fpid: number;
  // The tied max, which is also the price.
  price: number;
  leading: boolean;
  // The leader holds the tie with an applied waiver.
  onWaiver: boolean;
  // The other side of the tie: the leader when you're not winning, the
  // team that matched you when you lead.
  rivalTeamName: string;
  rivalWaiverPosition: number | null;
  rivalOnWaiver: boolean;
  myWaiverPosition: number | null;
  myWaiverApplied: boolean;
  // Your waiver is on another winning auction, in any open run.
  waiverHeldOn: { fpid: number; playerName: string } | null;
  // Not winning: Apply waiver #N would take the lead.
  canApplyWaiver: boolean;
  blockedReason: "noPosition" | "usedElsewhere" | "spotBehind" | null;
  // The rival could answer your applied waiver with theirs (their spot is
  // ahead of yours).
  rivalCanAnswerWithWaiver: boolean;
}

// The tie view for one team's bid: null unless its max equals the top max
// and someone else bid that max too. Only ever reveals what a tie already
// shows - the price is the tied max - never anyone's max above it.
async function computeTieStatus(
  ctx: QueryCtx,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
  teamId: Id<"seasonTeams">,
  positions?: WaiverPositions,
): Promise<TieStatus | null> {
  const waiverPositions = positions ?? (await loadWaiverPositions(ctx, cycle.seasonId));
  const ranked = rankBids(await listBidsForPlayer(ctx, cycle._id, fpid), waiverPositions);
  const [leader, second] = ranked.sorted;
  const mine = ranked.sorted.find((bid) => bid.teamId === teamId);
  if (!ranked.tie || !leader || !second || !mine || mine.maxBid !== leader.maxBid) return null;

  const leading = leader.teamId === teamId;
  const rival = leading ? second : leader;
  const rivalTeam = await ctx.db.get(rival.teamId);
  const myPosition = waiverPositions.get(teamId) ?? null;
  const rivalPosition = waiverPositions.get(rival.teamId) ?? null;

  let waiverHeldOn: TieStatus["waiverHeldOn"] = null;
  const held = await findHeldWaiver(ctx, cycle.seasonId, teamId, { cycleId: cycle._id, fpid });
  if (held) {
    const player = await ctx.db
      .query("players")
      .withIndex("by_fpid", (q) => q.eq("fpid", held.fpid))
      .first();
    waiverHeldOn = { fpid: held.fpid, playerName: player?.name ?? `Player #${held.fpid}` };
  }

  const leaderOnWaiver = leader.waiverAppliedAt !== undefined;
  const ahead = (a: number | null, b: number | null) => a !== null && (b === null || a < b);
  let blockedReason: TieStatus["blockedReason"] = null;
  if (!leading) {
    if (myPosition === null) blockedReason = "noPosition";
    else if (waiverHeldOn) blockedReason = "usedElsewhere";
    else if (leaderOnWaiver && !ahead(myPosition, rivalPosition)) blockedReason = "spotBehind";
  }

  return {
    cycleId: cycle._id,
    fpid,
    price: leader.maxBid,
    leading,
    onWaiver: ranked.onWaiver,
    rivalTeamName: rivalTeam?.name ?? "Another team",
    rivalWaiverPosition: rivalPosition,
    rivalOnWaiver: rival.waiverAppliedAt !== undefined,
    myWaiverPosition: myPosition,
    myWaiverApplied: mine.waiverAppliedAt !== undefined,
    waiverHeldOn,
    canApplyWaiver: !leading && blockedReason === null,
    blockedReason,
    rivalCanAnswerWithWaiver: ahead(rivalPosition, myPosition),
  };
}

// The tie view for one of your bids - what the bid sheet shows after a bid
// matches the leader, and what the old leader sees once a waiver is applied
// against it.
export const getTieStatus = query({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams"), fpid: v.number() },
  handler: async (ctx, args): Promise<TieStatus | null> => {
    await requireTeamAccess(ctx, args.seasonId, args.teamId);
    const found = await findOpenBid(ctx, args.seasonId, args.teamId, args.fpid, Date.now());
    if (!found) return null;
    return await computeTieStatus(ctx, found.cycle, args.fpid, args.teamId);
  },
});

export interface BidSheetPlayer {
  fpid: number;
  name: string;
  position: string | null;
  // In an IR/taxi spot: can be listed, but dropping them doesn't open an
  // active spot, so they don't count as a drop.
  reserve: boolean;
}

export interface BidSheetOtherBid {
  fpid: number;
  playerName: string;
  leading: boolean;
  // Flagged short a drop (invalid) right now.
  shortDrop: boolean;
  dropFpids: number[];
}

// Everything the bid sheet (story 101) shows for one team bidding on one
// player. `ownTeam` false is the commissioner bidding for another team:
// that team's max bids and drop lists stay secret, so myMax, committed,
// winningBids, dropFpids and otherBids are null for them, and minBid
// leaves out its own max.
export interface BidSheet {
  ownTeam: boolean;
  cycleId: Id<"faAuctionCycles">;
  cycleType: CycleType;
  closesAt: number;
  // Null while nobody has bid on the player.
  currentPrice: number | null;
  leadingTeamName: string | null;
  // This team leads (public: everyone sees the current winner).
  leading: boolean;
  bidCount: number;
  // The lowest max this team can place now: the $1 rule for a challenger,
  // more than its own max for a raise.
  minBid: number;
  hasBid: boolean;
  myMax: number | null;
  // The ledger's remaining FAAB (the same figure every team sees on the
  // dashboard), and the maxes on the team's other winning bids, which
  // count against it.
  faabRemaining: number;
  committed: number | null;
  // Bids the team is winning, this player left out.
  winningBids: number | null;
  shortDrop: boolean | null;
  openSpots: number;
  roster: BidSheetPlayer[];
  // This bid's own drop list (empty for a new bid).
  dropFpids: number[] | null;
  // The team's other open bids with their lists - the reconcile step's
  // source.
  otherBids: BidSheetOtherBid[] | null;
}

// The bid sheet's data for a team bidding on a player in an open run.
// Null when the player isn't up for bid (or its run already closed).
export const getBidSheet = query({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams"), fpid: v.number() },
  handler: async (ctx, args): Promise<BidSheet | null> => {
    const { season, ownTeam } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
    const now = Date.now();
    const cycle = await resolveOpenCycleForFpid(ctx, season, args.fpid);
    if (!cycle || cycle.closesAt <= now) return null;

    const [rules, state, openBids, roster, faabRemaining] = await Promise.all([
      readBidRules(ctx, args.seasonId),
      ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", args.fpid))
        .unique(),
      listOpenTeamBids(ctx, args.seasonId, args.teamId),
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
        .collect(),
      remainingFaab(ctx, season, args.teamId),
    ]);
    const [context, leadingAll, leader] = await Promise.all([
      loadDropContext(
        ctx,
        season,
        args.teamId,
        now,
        openBids.map((row) => row.bid),
      ),
      listLeadingTeamBids(ctx, args.seasonId, args.teamId, openBids),
      state?.leadingTeamId ? ctx.db.get(state.leadingTeamId) : Promise.resolve(null),
    ]);
    const isThis = (bid: Doc<"faAuctionBids">) => bid.cycleId === cycle._id && bid.fpid === args.fpid;
    const existing = openBids.find(({ bid }) => isThis(bid))?.bid ?? null;
    const otherLeading = leadingAll.filter(({ bid }) => !isThis(bid));
    const leading = state?.leadingTeamId === args.teamId;

    // placeBid's own floor: the $1 rule for anyone but the leader, and more
    // than the team's own max for a raise (own team only - another team's
    // max stays secret, so the server's answer is the final word there).
    let minBid = leading
      ? (state?.currentPrice ?? 0)
      : !state
        ? rules.startingBid
        : state.currentPrice === 0
          ? 0
          : state.currentPrice + rules.minIncrement;
    if (existing && ownTeam) minBid = Math.max(minBid, existing.maxBid + 1);
    else if (existing && leading) minBid = Math.max(minBid, (state?.currentPrice ?? 0) + 1);

    const otherOpen = openBids.filter(({ bid }) => !isThis(bid));
    const [rosterPlayers, names] = await Promise.all([
      Promise.all(
        roster.map((row) =>
          ctx.db
            .query("players")
            .withIndex("by_fpid", (q) => q.eq("fpid", row.fpid))
            .first(),
        ),
      ),
      ownTeam ? playerNames(ctx, otherOpen.map(({ bid }) => bid.fpid)) : Promise.resolve(null),
    ]);
    const leadingIds = new Set(leadingAll.map(({ bid }) => bid._id));

    return {
      ownTeam,
      cycleId: cycle._id,
      cycleType: cycle.type ?? "weekly",
      closesAt: cycle.closesAt,
      currentPrice: state ? state.currentPrice : null,
      leadingTeamName: leader?.name ?? null,
      leading,
      bidCount: state?.bidCount ?? 0,
      minBid,
      hasBid: existing !== null,
      myMax: ownTeam && existing ? existing.maxBid : null,
      faabRemaining,
      committed: ownTeam ? maxTotal(otherLeading) : null,
      winningBids: ownTeam ? otherLeading.length : null,
      shortDrop: ownTeam ? existing !== null && existing.shortDropAt !== undefined : null,
      openSpots: context.openSpots,
      roster: roster.map((row, index) => ({
        fpid: row.fpid,
        name: rosterPlayers[index]?.name ?? `Player #${row.fpid}`,
        position: rosterPlayers[index]?.position ?? null,
        reserve: row.reserve ?? false,
      })),
      dropFpids: ownTeam ? (existing ? bidDropList(existing, context) : []) : null,
      otherBids:
        ownTeam && names
          ? otherOpen.map(({ bid }) => ({
              fpid: bid.fpid,
              playerName: names.get(bid.fpid)!,
              leading: leadingIds.has(bid._id),
              shortDrop: bid.shortDropAt !== undefined,
              dropFpids: bidDropList(bid, context),
            }))
          : null,
    };
  },
});

export interface AuctionBoardRow {
  fpid: number;
  cycleId: Id<"faAuctionCycles">;
  cycleType: CycleType;
  closesAt: number;
  currentPrice: number;
  leadingTeamName: string | null;
  bidCount: number;
  // The leader holds it on an applied waiver - shown to every team.
  onWaiver: boolean;
  // The leader is short a drop for it (its bid stays in place, flagged) -
  // never which players are on its list.
  leaderShortDrop: boolean;
}

// The public board across every currently-open cycle - currentPrice/
// leadingTeamName only, never any team's real max (see faAuctionBids' own
// comment). Players with no bids yet simply have no row here; the Players
// tab merges this against its own waiver-eligible player list and falls
// back to the season's startingBid for anything absent.
export const getAuctionBoardState = query({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<{ openCycles: Doc<"faAuctionCycles">[]; rows: AuctionBoardRow[] }> => {
    await requireSeasonParticipant(ctx, args.seasonId);
    const openCycles = await listOpenCyclesForSeason(ctx, args.seasonId);
    if (openCycles.length === 0) return { openCycles: [], rows: [] };

    const stateRowsByCycle = await Promise.all(
      openCycles.map((cycle) =>
        ctx.db
          .query("faAuctionState")
          .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
          .collect(),
      ),
    );

    const allStateRows = stateRowsByCycle.flat();
    const teamIds = [
      ...new Set(
        allStateRows
          .map((s) => s.leadingTeamId)
          .filter((id): id is Id<"seasonTeams"> => id !== undefined),
      ),
    ];
    const teams = await Promise.all(teamIds.map((id) => ctx.db.get(id)));
    const teamNameById = new Map(
      teams
        .filter((t): t is Doc<"seasonTeams"> => t !== null)
        .map((t) => [t._id, t.name]),
    );

    const rows: AuctionBoardRow[] = openCycles.flatMap((cycle, index) =>
      stateRowsByCycle[index]!.map((s) => ({
        fpid: s.fpid,
        cycleId: cycle._id,
        cycleType: cycle.type ?? "weekly",
        closesAt: cycle.closesAt,
        currentPrice: s.currentPrice,
        leadingTeamName:
          s.leadingTeamId !== undefined ? teamNameById.get(s.leadingTeamId) ?? null : null,
        bidCount: s.bidCount,
        onWaiver: s.leaderOnWaiver ?? false,
        leaderShortDrop: s.leaderShortDrop ?? false,
      })),
    );

    return { openCycles, rows };
  },
});

export interface MyBidRow {
  fpid: number;
  cycleId: Id<"faAuctionCycles">;
  cycleType: CycleType;
  closesAt: number;
  teamId: Id<"seasonTeams">;
  teamName: string;
  maxBid: number;
}

// The signed-in user's own outstanding max bids, across every currently-open
// cycle - private to them (never another team's bid). Powers infinifaab's
// Players tab "Your max" line and the Bids tab's grouping across
// potentially-several concurrently-open cycles. Uses displayTeamIds (this
// user's own actual team), NOT teamIds (every team the commissioner can
// administratively bid as) - see requireSeasonParticipant's own comment for
// why conflating the two made every team's bid read as the commissioner's
// own.
export const getMyBids = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<MyBidRow[]> => {
    const { displayTeamIds: teamIds } = await requireSeasonParticipant(ctx, args.seasonId);
    const openCycles = await listOpenCyclesForSeason(ctx, args.seasonId);
    if (openCycles.length === 0) return [];

    const rows: MyBidRow[] = [];
    for (const teamId of teamIds) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      for (const cycle of openCycles) {
        const bids = await ctx.db
          .query("faAuctionBids")
          .withIndex("by_cycle_team", (q) =>
            q.eq("cycleId", cycle._id).eq("teamId", teamId),
          )
          .collect();
        for (const bid of bids) {
          rows.push({
            fpid: bid.fpid,
            cycleId: cycle._id,
            cycleType: cycle.type ?? "weekly",
            closesAt: cycle.closesAt,
            teamId,
            teamName: team.name,
            maxBid: bid.maxBid,
          });
        }
      }
    }
    return rows;
  },
});

export interface AuctionDashboardRow {
  teamId: Id<"seasonTeams">;
  teamName: string;
  faabRemaining: number;
  // Paid for wins this season (lib/faabLedger.ts computeSpentFaab).
  faabSpent: number;
  activeWinningBids: number;
  // The team's spot in InfiniFaab's waiver order (1 = first), or null
  // before the commissioner sets one.
  waiverPosition: number | null;
}

// infinifaab's Dashboard tab: team name, FAAB remaining and spent, how
// many players this team is currently leading on across every
// currently-open cycle, and its waiver spot - all things the league can
// already see. Sorted FAAB-remaining descending.
//
// faabRemaining is deliberately the ledger's remaining FAAB ONLY (lib/
// faabLedger.ts - it moves when a run closes, the commissioner adjusts, or
// the platform syncs), NOT further reduced by the team's own
// currently-committed open-cycle max bids (placeBid's internal FAAB-cap
// check does subtract those, but only when computing a team's own ceiling
// for its own next bid - never exposed to any other team). Originally this
// query subtracted committed bids here too, which leaked exactly what
// placeBid's privacy rule exists to prevent: seeing a team's FAAB drop from
// $100 to $70 after they place their only active bid tells you their max
// is $30. This dashboard must never show anything that moves as bids come
// in; a closed run's win prices are public on the Results tab already.
export const getAuctionDashboard = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<AuctionDashboardRow[]> => {
    const { season } = await requireSeasonParticipant(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();

    const openCycles = await listOpenCyclesForSeason(ctx, args.seasonId);

    const winningCountByTeam = new Map<Id<"seasonTeams">, number>();
    for (const cycle of openCycles) {
      const stateRows = await ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
        .collect();
      for (const state of stateRows) {
        if (state.leadingTeamId === undefined) continue;
        winningCountByTeam.set(
          state.leadingTeamId,
          (winningCountByTeam.get(state.leadingTeamId) ?? 0) + 1,
        );
      }
    }

    // The whole league's ledger in one read (lib/faabLedger.ts) - the same
    // number InfiniLeague's standings and FAAB suggestions show.
    const faabByTeam = await leagueFaab(
      ctx,
      season,
      teams,
      await readFaabMode(ctx, args.seasonId),
    );

    const rows: AuctionDashboardRow[] = teams.map((team) => ({
      teamId: team._id,
      teamName: team.name,
      faabRemaining: faabByTeam.get(team._id)?.remaining ?? 0,
      faabSpent: faabByTeam.get(team._id)?.spent ?? 0,
      activeWinningBids: winningCountByTeam.get(team._id) ?? 0,
      waiverPosition: team.auctionWaiverPosition ?? null,
    }));

    rows.sort((a, b) => b.faabRemaining - a.faabRemaining);
    return rows;
  },
});

// Extends PlayerDisplayInfo (+ rosteredByTeamName) so this satisfies
// @shared/PlayerCard's PlayerCardRow directly - the Bids tab renders the
// same PlayerCard the Players tab does.
export interface BidBoardRow extends PlayerDisplayInfo {
  fpid: number;
  cycleId: Id<"faAuctionCycles">;
  cycleType: CycleType;
  closesAt: number;
  rosteredByTeamName: null;
  currentPrice: number;
  leadingTeamName: string | null;
  bidCount: number;
  onWaiver: boolean;
  // The leader is short a drop (see AuctionBoardRow).
  leaderShortDrop: boolean;
  // Only populated for a player one of the caller's own teams has bid on -
  // never another team's max (same privacy rule as everywhere else in this
  // file). category is derived from these: "winning" if myMaxBid exists
  // and leadingTeamName is one of my teams, "outbid" if myMaxBid exists but
  // someone else leads, "other" if I haven't bid on this player at all.
  myMaxBid: number | null;
  myTeamId: Id<"seasonTeams"> | null;
  myTeamName: string | null;
  // My bid is tied at the top max (see TieStatus) - drives the not-winning
  // and on-waiver cards.
  myTie: TieStatus | null;
  category: "winning" | "outbid" | "other";
}

const CATEGORY_ORDER: Record<BidBoardRow["category"], number> = {
  winning: 0,
  outbid: 1,
  other: 2,
};

// Every player with at least one active bid across every currently-open
// cycle, across every team in the league - infinifaab's Bids tab. Grouped
// winning-mine-first, outbid-mine-second, everyone else's activity third;
// sorted within each group by current price descending, then by the same
// rest-of-season rank the Players tab uses (0/no-rank-data sentinel falls
// back to alphabetical - see players.ts's getWaiverEligiblePlayers for the
// identical fallback). Never exposes another team's real max - "other"
// rows only ever carry the same public currentPrice/leadingTeamName/
// bidCount getAuctionBoardState shows.
export const getBidsBoard = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<BidBoardRow[]> => {
    // displayTeamIds (this user's own actual team), NOT teamIds (every team
    // the commissioner can administratively bid as) - see
    // requireSeasonParticipant's own comment. Using the full admin list
    // here made every active bid read as "winning" for the commissioner,
    // since every team's leadingTeamId was trivially a member of that set.
    const { displayTeamIds: teamIds } = await requireSeasonParticipant(ctx, args.seasonId);
    const teamIdSet = new Set(teamIds);

    const openCycles = await listOpenCyclesForSeason(ctx, args.seasonId);
    if (openCycles.length === 0) return [];

    // (cycle, state) pairs, not a fpid-keyed flattening - a fpid can in
    // principle have a lingering state row in more than one currently-open
    // cycle at once (e.g. a stale weekly-cycle row from before it was
    // re-rostered-then-dropped into a daily run), so every
    // lookup below is keyed by `${cycleId}:${fpid}`, never fpid alone.
    const statePairsByCycle = await Promise.all(
      openCycles.map(async (cycle) => ({
        cycle,
        states: await ctx.db
          .query("faAuctionState")
          .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id))
          .collect(),
      })),
    );
    const statePairs = statePairsByCycle.flatMap(({ cycle, states }) =>
      states.map((state) => ({ cycle, state })),
    );
    if (statePairs.length === 0) return [];

    const key = (cycleId: Id<"faAuctionCycles">, fpid: number) => `${cycleId}:${fpid}`;

    const myBidByKey = new Map<
      string,
      { teamId: Id<"seasonTeams">; teamName: string; maxBid: number }
    >();
    for (const teamId of teamIds) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      for (const cycle of openCycles) {
        const bids = await ctx.db
          .query("faAuctionBids")
          .withIndex("by_cycle_team", (q) =>
            q.eq("cycleId", cycle._id).eq("teamId", teamId),
          )
          .collect();
        for (const bid of bids) {
          myBidByKey.set(key(cycle._id, bid.fpid), {
            teamId,
            teamName: team.name,
            maxBid: bid.maxBid,
          });
        }
      }
    }

    const leadingTeamIds = [
      ...new Set(
        statePairs
          .map(({ state }) => state.leadingTeamId)
          .filter((id): id is Id<"seasonTeams"> => id !== undefined),
      ),
    ];
    const leadingTeams = await Promise.all(leadingTeamIds.map((id) => ctx.db.get(id)));
    const teamNameById = new Map(
      leadingTeams
        .filter((t): t is Doc<"seasonTeams"> => t !== null)
        .map((t) => [t._id, t.name]),
    );

    const fpidSet = new Set(statePairs.map(({ state }) => state.fpid));
    const displayByFpid = await getPlayerDisplayInfoByFpid(ctx, args.seasonId, fpidSet);
    const hasRankData = [...displayByFpid.values()].some((d) => d.rosRank > 0);

    const positions = await loadWaiverPositions(ctx, args.seasonId);
    const tieByKey = new Map<string, TieStatus | null>();
    for (const { cycle, state } of statePairs) {
      const mine = myBidByKey.get(key(cycle._id, state.fpid));
      if (!mine) continue;
      tieByKey.set(
        key(cycle._id, state.fpid),
        await computeTieStatus(ctx, cycle, state.fpid, mine.teamId, positions),
      );
    }

    const rows: BidBoardRow[] = statePairs.map(({ cycle, state }) => {
      const display = displayByFpid.get(state.fpid);
      const mine = myBidByKey.get(key(cycle._id, state.fpid));
      const leadingTeamName =
        state.leadingTeamId !== undefined ? teamNameById.get(state.leadingTeamId) ?? null : null;
      const iAmLeading = state.leadingTeamId !== undefined && teamIdSet.has(state.leadingTeamId);
      const category: BidBoardRow["category"] = mine
        ? iAmLeading
          ? "winning"
          : "outbid"
        : "other";
      return {
        fpid: state.fpid,
        cycleId: cycle._id,
        cycleType: cycle.type ?? "weekly",
        closesAt: cycle.closesAt,
        // display should always be found - every fpid here came from a real
        // bid, which itself requires the player to already exist (see
        // eligibility.ts) - but this stays a safe fallback rather than a
        // non-null assertion.
        name: display?.name ?? `Player #${state.fpid}`,
        position: display?.position ?? POSITIONS[0],
        team: display?.team ?? null,
        rosRank: display?.rosRank ?? 0,
        positionRank: display?.positionRank ?? 0,
        rosPpg: display?.rosPpg ?? 0,
        actualPpg: display?.actualPpg ?? 0,
        rosteredByTeamName: null,
        ...(display?.injury ? { injury: display.injury } : {}),
        currentPrice: state.currentPrice,
        leadingTeamName,
        bidCount: state.bidCount,
        onWaiver: state.leaderOnWaiver ?? false,
        leaderShortDrop: state.leaderShortDrop ?? false,
        myMaxBid: mine?.maxBid ?? null,
        myTeamId: mine?.teamId ?? null,
        myTie: tieByKey.get(key(cycle._id, state.fpid)) ?? null,
        myTeamName: mine?.teamName ?? null,
        category,
      };
    });

    rows.sort((a, b) => {
      if (CATEGORY_ORDER[a.category] !== CATEGORY_ORDER[b.category]) {
        return CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category];
      }
      if (b.currentPrice !== a.currentPrice) return b.currentPrice - a.currentPrice;
      if (hasRankData) {
        const rankA = a.rosRank || Infinity;
        const rankB = b.rosRank || Infinity;
        if (rankA !== rankB) return rankA - rankB;
      }
      return a.name.localeCompare(b.name);
    });

    return rows;
  },
});
