import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import {
  requireDraftOwner,
  requireDraftNotStarted,
  requireDraftStarted,
  requireSeasonOwner,
  requireRealDraft,
} from "../../lib/access";
import { nextNominator } from "./nominationOrder";
import { recordSnakePick } from "./snakePick";
import { clearTeamAutopick } from "./autopick";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { getPreviousSeason } from "./history";
import { invalidateDraftValues } from "../../draftValues";
import { syncDraftStatus } from "./status";
import {
  requireDraftOwnerAndStart,
  revertFirstPickStartIfEmpty,
} from "./lifecycle";
import { assertPickOpen } from "./pickClock";
import { autoAdjustLiveBudgetForPick } from "./budgetAutoAdjust";
import { resolveDraftType } from "../../draftType";
import {
  countForfeitedByRound,
  countRealSlotsThroughRound,
  filledPositions,
  forfeitedPositions,
  forfeitedRoundsForTeam,
  resolveRoundConflict,
} from "./pickSlots";

export const listDraftPicks = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    return await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
  },
});

export const getActiveNomination = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    return await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
  },
});

// Read-only, no-ownership-check counterparts to listDraftPicks and
// getActiveNomination for the TV board (src/pages/DraftBoard/DraftBoard.tsx)
// - meant to be viewable by anyone with the link, not just the league's
// owner (see convex/leagues.ts's getSeasonPublic for the same reasoning).
export const listDraftPicksPublic = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const draft = await requireRealDraft(ctx, args.seasonId);
    return await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
  },
});

export const getActiveNominationPublic = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const draft = await requireRealDraft(ctx, args.seasonId);
    return await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
  },
});

export const nominate = mutation({
  args: {
    seasonId: v.id("seasons"),
    fpid: v.number(),
    nominatingTeamId: v.optional(v.id("seasonTeams")),
    openingBid: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // The first nomination starts an auction that hasn't started yet
    // (story 490).
    const { season, draft } = await requireDraftOwnerAndStart(
      ctx,
      args.seasonId,
    );

    const alreadyPicked = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_fpid", (q) =>
        q.eq("draftId", draft._id).eq("fpid", args.fpid),
      )
      .first();
    if (alreadyPicked) {
      throw new Error("This player has already been drafted.");
    }

    const activeNomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (activeNomination) {
      throw new Error(
        "Another player is already on the block - resolve or pass on it first.",
      );
    }

    const player = await ctx.db
      .query("players")
      .withIndex("by_fpid", (q) => q.eq("fpid", args.fpid))
      .first();
    if (!player) {
      throw new Error("Player not found.");
    }

    const nominationId = await ctx.db.insert("draftNominations", {
      draftId: draft._id,
      fpid: args.fpid,
      position: player.position,
      ...(args.nominatingTeamId
        ? { nominatingTeamId: args.nominatingTeamId }
        : {}),
      currentBid: Math.max(args.openingBid ?? 1, 1),
      createdAt: Date.now(),
    });

    // Advance "whose turn is it" for next time, when an order is
    // configured and the host hasn't cleared it to manual (null) - see
    // convex/infinidraft/draft/nominationOrder.ts. This only ever updates the
    // suggestion the nominate UI defaults to next; it never blocks who was
    // just allowed to nominate here (nominatingTeamId above is whatever the
    // frontend sent, which may already differ from the suggestion).
    if (draft.nominationOrder && draft.nominationOrderMode) {
      const turn = await ctx.db
        .query("draftNominationTurns")
        .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
        .first();
      if (turn && turn.currentTeamId !== null) {
        // A team with no open roster slots (bench included) has nothing
        // left to nominate for, so the rotation should skip straight past
        // it - see nextNominator's isTeamFull param.
        const allPicks = await ctx.db
          .query("draftPicks")
          .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
          .collect();
        const picksCountByTeam = new Map<string, number>();
        for (const pick of allPicks) {
          picksCountByTeam.set(
            pick.teamId,
            (picksCountByTeam.get(pick.teamId) ?? 0) + 1,
          );
        }
        const totalSlots = expandRosterSlots(season.rosterSlots).length;
        const next = nextNominator(
          draft.nominationOrder,
          draft.nominationOrderMode,
          turn.currentTeamId,
          turn.direction,
          (teamId) => (picksCountByTeam.get(teamId) ?? 0) >= totalSlots,
        );
        await ctx.db.patch(turn._id, {
          currentTeamId: next.teamId,
          direction: next.direction,
          updatedAt: Date.now(),
        });
      }
    }

    return nominationId;
  },
});

export const bumpNominationBid = mutation({
  args: { seasonId: v.id("seasons"), delta: v.number() },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination) {
      throw new Error("Nothing is currently on the block.");
    }
    const nextBid = Math.max(nomination.currentBid + args.delta, 1);
    await ctx.db.patch(nomination._id, { currentBid: nextBid });
    return nextBid;
  },
});

// Absolute-value counterpart to bumpNominationBid - lets the host type the
// final winning price directly (e.g. "$45") instead of clicking the +/-
// stepper up one dollar at a time from wherever the bid last sat.
export const setNominationBid = mutation({
  args: { seasonId: v.id("seasons"), amount: v.number() },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination) {
      throw new Error("Nothing is currently on the block.");
    }
    const amount = Math.max(Math.round(args.amount), 1);
    await ctx.db.patch(nomination._id, { currentBid: amount });
    return amount;
  },
});

export const passNomination = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination) {
      throw new Error("Nothing is currently on the block.");
    }
    await ctx.db.delete(nomination._id);
    // Passing on the nomination that started the auction, with nothing
    // drafted yet, puts it back to not started (story 490).
    await revertFirstPickStartIfEmpty(ctx, draft._id);
    await syncDraftStatus(ctx, draft._id);
    return null;
  },
});

// Cancels a mistaken nomination with no pick recorded, and - unlike
// passNomination, which leaves "whose turn" wherever nominate() already
// advanced it to - restores the turn pointer back to whoever made this
// nomination, so they're up again instead of the rotation having moved on.
// Doesn't attempt to restore snake mode's exact pre-nomination direction
// (not derivable from what's stored); resets to 1, same tradeoff
// setCurrentNominator's manual override already makes.
export const undoNomination = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination) {
      throw new Error("Nothing is currently on the block.");
    }
    await ctx.db.delete(nomination._id);

    if (nomination.nominatingTeamId) {
      const turn = await ctx.db
        .query("draftNominationTurns")
        .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
        .first();
      if (turn) {
        await ctx.db.patch(turn._id, {
          currentTeamId: nomination.nominatingTeamId,
          direction: 1,
          updatedAt: Date.now(),
        });
      }
    }
    // Taking back the nomination that started the auction puts it back to
    // not started (story 490).
    await revertFirstPickStartIfEmpty(ctx, draft._id);
    await syncDraftStatus(ctx, draft._id);
    return null;
  },
});

// Single write path for both "I won" and "someone else won" - the frontend
// just supplies which team the price is being logged against.
export const resolvePick = mutation({
  args: {
    seasonId: v.id("seasons"),
    fpid: v.number(),
    teamId: v.id("seasonTeams"),
    price: v.number(),
    planSlotKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);

    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination || nomination.fpid !== args.fpid) {
      throw new Error("This player isn't currently on the block.");
    }

    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .order("desc")
      .first();
    const sequence = (lastPick?.sequence ?? 0) + 1;

    const pickId = await ctx.db.insert("draftPicks", {
      draftId: draft._id,
      sequence,
      fpid: args.fpid,
      position: nomination.position,
      teamId: args.teamId,
      price: args.price,
      createdAt: Date.now(),
      ...(args.planSlotKey !== undefined
        ? { planSlotKey: args.planSlotKey }
        : {}),
    });
    await ctx.db.delete(nomination._id);
    await syncDraftStatus(ctx, draft._id);

    // Auto-adjust the live budget for whatever this pick's actual price
    // did to its plan slot's budgeted amount - see budgetAutoAdjust.ts.
    // No-ops entirely for a manual/no-slot pick, or for anyone but the
    // self team.
    if (args.planSlotKey !== undefined) {
      await autoAdjustLiveBudgetForPick(
        ctx,
        draft._id,
        args.seasonId,
        args.teamId,
        args.planSlotKey,
        args.price,
      );
    }

    return pickId;
  },
});

// Snake/linear counterpart to resolvePick - one direct action instead of
// nominate->bid->resolve, since there's no bidding to do (SNAKE_DRAFT.md
// §3.1/§5.2). Takes teamId directly rather than reading it off an active
// nomination (there isn't one) - trusts whatever team the host (the single
// signed-in operator entering results for every team, same model the
// auction flow already assumes) says is picking, same as resolvePick trusts
// args.teamId over independently re-deriving "whose turn" itself.
export const draftPick = mutation({
  args: {
    seasonId: v.id("seasons"),
    fpid: v.number(),
    teamId: v.id("seasonTeams"),
  },
  handler: async (ctx, args) => {
    const owned = await requireDraftOwner(ctx, args.seasonId);

    const draftType = resolveDraftType(owned.season, owned.draft);
    if (draftType === "auction") {
      throw new Error(
        "This is an auction draft - nominate a player and resolve the bid instead.",
      );
    }
    if (!owned.draft.draftOrder || owned.draft.draftOrder.length === 0) {
      throw new Error("Set the draft order before picking.");
    }
    // The first real pick starts a draft that hasn't started yet (story
    // 490).
    const { season, draft } = await requireDraftOwnerAndStart(
      ctx,
      args.seasonId,
    );
    await assertPickOpen(ctx, draft._id);

    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found in this draft.");
    }

    // A pick entered for a team on autopick means its manager is back
    // (story 459), so it comes off autopick.
    await clearTeamAutopick(ctx, draft._id, args.teamId);

    return await recordSnakePick(ctx, {
      season,
      draft,
      draftType,
      teamId: args.teamId,
      fpid: args.fpid,
      isAutopick: false,
    });
  },
});

// Consecutive-seasons-kept count for a keeper about to be added: 1 for a
// first-time keeper (or when this league has no prior season yet), or
// (prior season's value + 1) when the immediately-prior season already had
// this same fpid tagged as a keeper, regardless of which team held it either
// season (a trade doesn't break the streak). Only checks one season back,
// since a gap season (not kept at all) breaks the streak rather than
// pausing it. Just the starting suggestion - always user-editable afterward
// via setKeeperStreak below.
async function computeKeeperStreak(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  fpid: number,
): Promise<number> {
  const previousSeason = await getPreviousSeason(ctx, season);
  if (!previousSeason) return 1;
  const previousDraft = await ctx.db
    .query("drafts")
    .withIndex("by_season_kind", (q) =>
      q.eq("seasonId", previousSeason._id).eq("kind", "real"),
    )
    .first();
  if (!previousDraft) return 1;
  const parentPick = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_fpid", (q) =>
      q.eq("draftId", previousDraft._id).eq("fpid", fpid),
    )
    .first();
  if (!parentPick?.isKeeper) return 1;
  return (parentPick.keeperStreak ?? 1) + 1;
}

// Pre-draft equivalent of resolvePick - assigns a player straight to a team
// with no nomination to consume, so this can run any time before (or
// independent of) the live auction/draft. Tagged isKeeper: true so the value
// engine (convex/draftValues.ts) and UI can tell it apart from a real
// result. An auction league's keeper costs a dollar price (`args.price`); a
// snake/linear league's costs a draft-slot round instead (`args.round`,
// SNAKE_DRAFT.md §8) - exactly one of the two applies, chosen by
// resolveDraftType, mirroring how draftPick already branches on format.
// A keeper's price is whole dollars, zero or more: a decimal (from an
// older price box or a decimal rule) rounds to the nearest dollar, and
// anything that isn't a number, or is below zero, is refused.
function normalizeKeeperPrice(price: number): number {
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("A keeper's price must be a whole dollar amount, $0 or more.");
  }
  return Math.round(price);
}

// A keeper round outside the draft (a cost worked out from a deeper roster
// last season, or an "if undrafted" round past the last one) lands on the
// nearest real round instead of failing.
function clampKeeperRound(round: number, season: Doc<"seasons">): number {
  if (!Number.isFinite(round)) throw new Error("A keeper's round must be a number.");
  const maxRound = Math.max(expandRosterSlots(season.rosterSlots).length, 1);
  return Math.min(Math.max(Math.round(round), 1), maxRound);
}

// Story 473: keepers can be set before the draft order is (a platform
// league often only shares it when its lobby opens). With no order a
// keeper takes its round only; its pick within the round is filled in when
// the order is set (draftOrder.ts's reconcileKeeperSlots). Without an order
// only this team's own keepers and its own forfeited slots can collide, so
// the round conflict is resolved among those, walking the league's
// configured direction like resolveRoundConflict.
async function teamTakenRoundsWithoutOrder(
  ctx: MutationCtx,
  draftId: Doc<"drafts">["_id"],
  teamId: Doc<"seasonTeams">["_id"],
  excludePickId?: Doc<"draftPicks">["_id"],
): Promise<Set<number>> {
  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draftId))
    .collect();
  const taken = new Set(
    picks
      .filter((p) => p._id !== excludePickId && p.teamId === teamId && p.round !== undefined)
      .map((p) => p.round!),
  );
  for (const r of await forfeitedRoundsForTeam(ctx, draftId, teamId)) taken.add(r);
  return taken;
}

async function keeperRoundWithoutOrder(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draftId: Doc<"drafts">["_id"],
  teamId: Doc<"seasonTeams">["_id"],
  requestedRound: number,
  excludePickId?: Doc<"draftPicks">["_id"],
): Promise<number> {
  requestedRound = clampKeeperRound(requestedRound, season);
  const taken = await teamTakenRoundsWithoutOrder(ctx, draftId, teamId, excludePickId);
  const maxRound = expandRosterSlots(season.rosterSlots).length;
  const step = (season.keeperRules?.roundConflictResolution ?? "earlier") === "earlier" ? -1 : 1;
  for (let r = requestedRound; r >= 1 && r <= maxRound; r += step) {
    if (!taken.has(r)) return r;
  }
  throw new Error(
    "This team has no open round near the requested one - remove or move another keeper first.",
  );
}

// Drew (Dec 23): when a keeper lands in a round its team already has, ask
// instead of moving it quietly - a round earlier, a round later, or cancel.
// This finds the nearest open round on each side for that choice. With an
// order it checks the team's real slot in each round (traded and forfeited
// picks count as taken); without one, the team's own keepers and forfeits.
async function keeperRoundChoices(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  draftType: "linear" | "snake",
  teamId: Doc<"seasonTeams">["_id"],
  requestedRound: number,
  excludePickId?: Doc<"draftPicks">["_id"],
): Promise<{ round: number; open: boolean; earlier: number | null; later: number | null }> {
  const round = clampKeeperRound(requestedRound, season);
  const maxRound = expandRosterSlots(season.rosterSlots).length;
  let isOpen: (r: number) => boolean;
  if (!draft.draftOrder || draft.draftOrder.length === 0) {
    const taken = await teamTakenRoundsWithoutOrder(ctx, draft._id, teamId, excludePickId);
    isOpen = (r) => !taken.has(r);
  } else {
    const order = draft.draftOrder;
    const reversalRounds = draft.reversalRounds ?? [];
    const allPicks = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
    const filled = filledPositions(allPicks.filter((p) => p._id !== excludePickId));
    const forfeited = await forfeitedPositions(ctx, draft._id, order, draftType, reversalRounds);
    isOpen = (r) =>
      resolveRoundConflict(
        r,
        "earlier",
        maxRound,
        teamId,
        order,
        draftType,
        reversalRounds,
        filled,
        forfeited,
      )?.round === r;
  }
  let earlier: number | null = null;
  for (let r = round - 1; r >= 1; r--) {
    if (isOpen(r)) {
      earlier = r;
      break;
    }
  }
  let later: number | null = null;
  for (let r = round + 1; r <= maxRound; r++) {
    if (isOpen(r)) {
      later = r;
      break;
    }
  }
  return { round, open: isOpen(round), earlier, later };
}

// The error the client turns into that question (see
// infinidraft/src/components/KeeperRoundConflict.tsx).
async function assertKeeperRoundOpen(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  draftType: "linear" | "snake",
  teamId: Doc<"seasonTeams">["_id"],
  requestedRound: number,
  excludePickId?: Doc<"draftPicks">["_id"],
): Promise<void> {
  const choices = await keeperRoundChoices(
    ctx,
    season,
    draft,
    draftType,
    teamId,
    requestedRound,
    excludePickId,
  );
  if (choices.open) return;
  throw new ConvexError({
    code: "keeperRoundTaken",
    message: `This team already has a keeper in round ${choices.round}, or doesn't hold that pick.`,
    round: choices.round,
    earlier: choices.earlier,
    later: choices.later,
  });
}

export const addKeeper = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    price: v.optional(v.number()),
    round: v.optional(v.number()),
    planSlotKey: v.optional(v.string()),
    // Refuse a round the team already has (with the nearest open rounds,
    // so the client can ask) instead of moving the keeper by the league's
    // conflict rule.
    askOnRoundConflict: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { season, draft } = await requireDraftNotStarted(ctx, args.seasonId);
    const draftType = resolveDraftType(season, draft);

    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found in this draft.");
    }

    const alreadyPicked = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_fpid", (q) =>
        q.eq("draftId", draft._id).eq("fpid", args.fpid),
      )
      .first();
    if (alreadyPicked) {
      throw new Error("This player has already been drafted.");
    }

    const player = await ctx.db
      .query("players")
      .withIndex("by_fpid", (q) => q.eq("fpid", args.fpid))
      .first();
    if (!player) {
      throw new Error("Player not found.");
    }

    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .order("desc")
      .first();
    const sequence = (lastPick?.sequence ?? 0) + 1;
    const keeperStreak = await computeKeeperStreak(ctx, season, args.fpid);

    const keeperRules = season.keeperRules;
    if (keeperRules?.maxConsecutiveYears !== undefined) {
      if (keeperStreak > keeperRules.maxConsecutiveYears) {
        throw new Error(
          `This player has already been kept ${keeperRules.maxConsecutiveYears} consecutive season(s) - the league max.`,
        );
      }
    }
    if (keeperRules?.maxKeepersPerTeam !== undefined) {
      const teamPicks = await ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
        .collect();
      const teamKeeperCount = teamPicks.filter(
        (p) => p.isKeeper && p.teamId === args.teamId,
      ).length;
      if (teamKeeperCount >= keeperRules.maxKeepersPerTeam) {
        throw new Error(
          `This team already has the maximum of ${keeperRules.maxKeepersPerTeam} keeper(s).`,
        );
      }
    }

    let round: number | undefined;
    let pickInRound: number | undefined;
    let overallPick: number | undefined;
    let price: number | undefined;

    if (draftType === "auction") {
      if (args.price === undefined) {
        throw new Error("A price is required for this keeper.");
      }
      price = normalizeKeeperPrice(args.price);
    } else {
      if (args.round === undefined) {
        throw new Error("A round is required for this keeper.");
      }
    }

    if (
      draftType !== "auction" &&
      args.askOnRoundConflict &&
      (!draft.draftOrder?.length || draft.draftOrder.includes(args.teamId))
    ) {
      await assertKeeperRoundOpen(ctx, season, draft, draftType, args.teamId, args.round!);
    }

    if (draftType !== "auction" && (!draft.draftOrder || draft.draftOrder.length === 0)) {
      round = await keeperRoundWithoutOrder(ctx, season, draft._id, args.teamId, args.round!);
    } else if (draftType !== "auction" && draft.draftOrder) {
      if (args.round === undefined) {
        throw new Error("A round is required for this keeper.");
      }
      if (!draft.draftOrder.includes(args.teamId)) {
        throw new Error("Team not found in the draft order.");
      }
      const reversalRounds = draft.reversalRounds ?? [];
      const allPicks = await ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
        .collect();
      const forfeited = await forfeitedPositions(
        ctx,
        draft._id,
        draft.draftOrder,
        draftType,
        reversalRounds,
      );
      // Another keeper on this same team may already occupy args.round
      // (two players can independently compute to the same round -
      // SNAKE_DRAFT.md §8) - resolveRoundConflict walks toward the
      // configured direction to find this team's nearest actually-open
      // round instead of just rejecting the request.
      const resolved = resolveRoundConflict(
        clampKeeperRound(args.round, season),
        season.keeperRules?.roundConflictResolution ?? "earlier",
        expandRosterSlots(season.rosterSlots).length,
        args.teamId,
        draft.draftOrder,
        draftType,
        reversalRounds,
        filledPositions(allPicks),
        forfeited,
      );
      if (resolved === null) {
        throw new Error(
          "This team has no open round near the requested one - remove or move another keeper first.",
        );
      }
      round = resolved.round;
      pickInRound = resolved.position;
      const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
      overallPick =
        countRealSlotsThroughRound(
          round - 1,
          draft.draftOrder.length,
          forfeitedByRound,
        ) + pickInRound;
    }

    const pickId = await ctx.db.insert("draftPicks", {
      draftId: draft._id,
      sequence,
      fpid: args.fpid,
      position: player.position,
      teamId: args.teamId,
      isKeeper: true,
      keeperStreak,
      createdAt: Date.now(),
      ...(price !== undefined ? { price } : {}),
      ...(round !== undefined ? { round } : {}),
      ...(pickInRound !== undefined ? { pickInRound } : {}),
      ...(overallPick !== undefined ? { overallPick } : {}),
      ...(args.planSlotKey !== undefined
        ? { planSlotKey: args.planSlotKey }
        : {}),
    });
    // Keepers shift getDraftValues' $ engine (excluded from the pool,
    // replacement demand reduced) - see convex/draftValues.ts.
    await invalidateDraftValues(ctx, draft._id);
    await syncDraftStatus(ctx, draft._id);
    return pickId;
  },
});

async function requireSeasonForPick(ctx: MutationCtx, pick: Doc<"draftPicks">) {
  const draft = await ctx.db.get(pick.draftId);
  if (!draft) {
    throw new Error("Draft not found.");
  }
  await requireSeasonOwner(ctx, draft.seasonId);
  return draft;
}

// Deletes a keeper specifically - throws on a normal auction pick so this
// can't be used to silently undo a live result out of sequence the way
// undoLastPick intentionally can.
export const removeKeeper = mutation({
  args: { pickId: v.id("draftPicks") },
  handler: async (ctx, args) => {
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    if (draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    await ctx.db.delete(args.pickId);
    await invalidateDraftValues(ctx, pick.draftId);
    await syncDraftStatus(ctx, pick.draftId);
    return null;
  },
});

// Manual override for computeKeeperStreak's suggestion above - e.g.
// correcting the very first season's default of 1 to reflect real-world
// keeper history that predates this app. Whatever value is set here is
// exactly what next season's computeKeeperStreak chains off of (+1), so
// this is the single point of truth going forward. Doesn't touch
// draftValues - streak doesn't feed the $ value engine.
export const setKeeperStreak = mutation({
  args: { pickId: v.id("draftPicks"), streak: v.number() },
  handler: async (ctx, args) => {
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    if (draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    await ctx.db.patch(args.pickId, {
      keeperStreak: Math.max(Math.round(args.streak), 1),
    });
    return null;
  },
});

// Manual correction for a keeper's price after the fact - e.g. a typo while
// adding it, or a Recommended Keepers quick-add (KeepersTab.tsx) whose
// suggested cost needs adjusting. Feeds the same $ value engine addKeeper's
// price does (see convex/draftValues.ts's keptDollars), so this invalidates
// that cache the same way adding/removing a keeper does.
export const setKeeperPrice = mutation({
  args: { pickId: v.id("draftPicks"), price: v.number() },
  handler: async (ctx, args) => {
    const price = normalizeKeeperPrice(args.price);
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    if (draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    await ctx.db.patch(args.pickId, { price });
    await invalidateDraftValues(ctx, pick.draftId);
    return null;
  },
});

// Round-based counterpart to setKeeperPrice above - the manual correction
// path for a snake/linear keeper's round (SNAKE_DRAFT.md §8). Recomputes
// pickInRound/overallPick from the pick's own team, same as addKeeper -
// this pick's own (now-stale) slot is excluded from the collision check
// below via draftPicks.by_draft_fpid uniqueness (it's the only row that can
// ever occupy fpid's slot), so moving a keeper to a different round it
// still fits in is never blocked by itself.
export const setKeeperRound = mutation({
  args: { pickId: v.id("draftPicks"), round: v.number() },
  handler: async (ctx, args) => {
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    if (draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    const season = await ctx.db.get(draft.seasonId);
    if (!season) {
      throw new Error("Season not found.");
    }
    const draftType = resolveDraftType(season, draft);
    if (draftType === "auction") {
      throw new Error("This league's keepers use a dollar price, not a round.");
    }
    if (draft.draftOrder?.length && !draft.draftOrder.includes(pick.teamId)) {
      throw new Error("Team not found in the draft order.");
    }
    // A hand-picked round doesn't move: if the team already has it, the
    // client asks whether to go a round earlier or later instead.
    await assertKeeperRoundOpen(ctx, season, draft, draftType, pick.teamId, args.round, pick._id);
    const requested = clampKeeperRound(args.round, season);
    if (!draft.draftOrder || draft.draftOrder.length === 0) {
      await ctx.db.patch(args.pickId, {
        round: requested,
        pickInRound: undefined,
        overallPick: undefined,
      });
      return null;
    }
    const reversalRounds = draft.reversalRounds ?? [];
    const otherPicks = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
    const forfeited = await forfeitedPositions(
      ctx,
      draft._id,
      draft.draftOrder,
      draftType,
      reversalRounds,
    );
    const resolved = resolveRoundConflict(
      requested,
      season.keeperRules?.roundConflictResolution ?? "earlier",
      expandRosterSlots(season.rosterSlots).length,
      pick.teamId,
      draft.draftOrder,
      draftType,
      reversalRounds,
      filledPositions(otherPicks.filter((p) => p._id !== pick._id)),
      forfeited,
    );
    if (resolved === null || resolved.round !== requested) {
      throw new Error(`Round ${requested} isn't open for this team.`);
    }
    const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
    const overallPick =
      countRealSlotsThroughRound(
        resolved.round - 1,
        draft.draftOrder.length,
        forfeitedByRound,
      ) + resolved.position;
    await ctx.db.patch(args.pickId, {
      round: resolved.round,
      pickInRound: resolved.position,
      overallPick,
    });
    return null;
  },
});

// Manual correction for which team holds a keeper - e.g. Recommended
// Keepers' team-name guess (see convex/infinidraft/draft/history.ts's
// getPlayerPriceHistory) was wrong, or the host just fat-fingered the
// picker while adding it. Same maxKeepersPerTeam check addKeeper runs,
// against the destination team. Clears any budget-plan slot assignment
// rather than carrying it to the new team - planSlotKey occupancy is scoped
// per team's budget plan, so keeping it risks silently colliding with
// whatever the new team already has tagged for that slot.
export const setKeeperTeam = mutation({
  args: {
    pickId: v.id("draftPicks"),
    teamId: v.id("seasonTeams"),
    // A snake/linear keeper's round on its new team, when the client asked
    // (see askOnRoundConflict); otherwise it keeps its round.
    round: v.optional(v.number()),
    askOnRoundConflict: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    if (draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    if (args.teamId === pick.teamId) return null;

    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== draft.seasonId) {
      throw new Error("Team not found in this draft.");
    }

    const season = await ctx.db.get(draft.seasonId);
    if (!season) {
      throw new Error("Season not found.");
    }
    const teamPicks = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", pick.draftId))
      .collect();
    if (season.keeperRules?.maxKeepersPerTeam !== undefined) {
      const teamKeeperCount = teamPicks.filter(
        (p) => p.isKeeper && p.teamId === args.teamId,
      ).length;
      if (teamKeeperCount >= season.keeperRules.maxKeepersPerTeam) {
        throw new Error(
          `This team already has the maximum of ${season.keeperRules.maxKeepersPerTeam} keeper(s).`,
        );
      }
    }

    // A round-based keeper's slot is tied to its team's position in that
    // round (SNAKE_DRAFT.md §8) - moving it to a new team means recomputing
    // round/pickInRound/overallPick for the new team, resolving a round
    // conflict the same way addKeeper/setKeeperRound do if the new team
    // already has something in this keeper's round. An auction keeper
    // (round undefined) skips this entirely; price never depends on which
    // team holds it.
    let roundPatch:
      | { round: number; pickInRound: number | undefined; overallPick: number | undefined }
      | undefined;
    const draftType = resolveDraftType(season, draft);
    const targetRound =
      pick.round !== undefined && args.round !== undefined
        ? clampKeeperRound(args.round, season)
        : pick.round;
    if (
      targetRound !== undefined &&
      draftType !== "auction" &&
      args.askOnRoundConflict &&
      (!draft.draftOrder?.length || draft.draftOrder.includes(args.teamId))
    ) {
      await assertKeeperRoundOpen(ctx, season, draft, draftType, args.teamId, targetRound, pick._id);
    }
    if (
      targetRound !== undefined &&
      draftType !== "auction" &&
      (!draft.draftOrder || draft.draftOrder.length === 0)
    ) {
      // No order yet: resolve against the new team's own keepers and
      // forfeits; the slot fills in when the order is set.
      roundPatch = {
        round: await keeperRoundWithoutOrder(
          ctx,
          season,
          draft._id,
          args.teamId,
          targetRound,
          pick._id,
        ),
        pickInRound: undefined,
        overallPick: undefined,
      };
    } else if (targetRound !== undefined && draft.draftOrder && draftType !== "auction") {
      if (!draft.draftOrder.includes(args.teamId)) {
        throw new Error("Team not found in the draft order.");
      }
      const reversalRounds = draft.reversalRounds ?? [];
      const forfeited = await forfeitedPositions(
        ctx,
        draft._id,
        draft.draftOrder,
        draftType,
        reversalRounds,
      );
      const resolved = resolveRoundConflict(
        targetRound,
        season.keeperRules?.roundConflictResolution ?? "earlier",
        expandRosterSlots(season.rosterSlots).length,
        args.teamId,
        draft.draftOrder,
        draftType,
        reversalRounds,
        filledPositions(teamPicks.filter((p) => p._id !== pick._id)),
        forfeited,
      );
      if (resolved === null) {
        throw new Error(
          "This team has no open round near this keeper's round - remove or move another keeper first.",
        );
      }
      const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
      const overallPick =
        countRealSlotsThroughRound(
          resolved.round - 1,
          draft.draftOrder.length,
          forfeitedByRound,
        ) + resolved.position;
      roundPatch = {
        round: resolved.round,
        pickInRound: resolved.position,
        overallPick,
      };
    }

    await ctx.db.patch(args.pickId, {
      teamId: args.teamId,
      planSlotKey: undefined,
      ...roundPatch,
    });
    return null;
  },
});

// General-purpose removal for any single pick - keeper or live auction
// result, any team, regardless of sequence position. Unlike undoLastPick
// (LIFO-only) or removeKeeper (keeper-only), this is what the Draft Room's
// roster views (DraftTab's recent picks, MyTeamTab, LeagueTab's per-team
// breakdown) use to fix a mis-logged pick or drop a keeper without having to
// undo everything drafted after it.
export const removePick = mutation({
  args: { pickId: v.id("draftPicks") },
  handler: async (ctx, args) => {
    const pick = await ctx.db.get(args.pickId);
    if (!pick) {
      throw new Error("Pick not found.");
    }
    const draft = await requireSeasonForPick(ctx, pick);
    // Only keepers are locked once the draft starts - this is the one path
    // (besides removeKeeper) that can delete a keeper row, and without this
    // check it would silently bypass that lock. A real auction pick can
    // still be removed any time (that's this mutation's whole purpose for
    // the Draft Room's roster-correction views).
    if (pick.isKeeper && draft.startedAt !== undefined) {
      throw new Error(
        "This draft has already started, so keepers are locked.",
      );
    }
    await ctx.db.delete(args.pickId);
    // Taking back an autopick means the host wants to make that pick, so
    // the team comes off autopick instead of autopicking again (story 459).
    if (pick.isAutopick) {
      await clearTeamAutopick(ctx, pick.draftId, pick.teamId);
    }
    // Dropping a keeper (this can remove any pick, keeper or not - see
    // comment above) shifts getDraftValues' $ engine the same way
    // removeKeeper's dedicated path does.
    if (pick.isKeeper) {
      await invalidateDraftValues(ctx, pick.draftId);
    }
    // Removing the pick that started the draft puts it back to not started
    // (story 490).
    await revertFirstPickStartIfEmpty(ctx, pick.draftId);
    await syncDraftStatus(ctx, pick.draftId);
    return pick;
  },
});

// Undo is a plain delete of the highest-sequence pick - nothing stores a
// running budget balance anywhere, so deleting the row is the entire refund.
export const undoLastPick = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .order("desc")
      .first();
    if (!lastPick) {
      throw new Error("No picks to undo.");
    }
    // Keepers are locked once the draft starts (same lock as removePick's).
    if (lastPick.isKeeper && draft.startedAt !== undefined) {
      throw new Error("No picks to undo since the draft started.");
    }
    await ctx.db.delete(lastPick._id);
    // Same as removePick: undoing an autopick takes the team off autopick.
    if (lastPick.isAutopick) {
      await clearTeamAutopick(ctx, draft._id, lastPick.teamId);
    }
    // A keeper can be the most-recent pick (sequence is shared with regular
    // picks) during setup, before the live auction starts - see removePick's
    // comment.
    if (lastPick.isKeeper) {
      await invalidateDraftValues(ctx, draft._id);
    }
    // Undoing the pick that started the draft puts it back to not started
    // (story 490).
    await revertFirstPickStartIfEmpty(ctx, draft._id);
    await syncDraftStatus(ctx, draft._id);
    return lastPick;
  },
});

// Live-sync counterpart to resolvePick/draftPick - batch-writes picks
// discovered by polling a linked live draft, from either provider (see
// convex/sleeper/draftSync.ts's applySleeperSyncTick and convex/infinidraft/
// yahoo/draftSync.ts's applyYahooSyncTick, the only two callers - both have
// already resolved each pick's fpid/teamId/round-or-price before calling
// here, the round/pickInRound math going through the same
// resolveTeamPositionInRound/countRealSlotsThroughRound helpers draftPick
// and addKeeper use so a synced pick's slot always agrees with the board).
// Nothing provider-specific in this function itself - only its callers
// differ. No nomination to consume and no auto-adjust-budget hook (that's
// specific to the self team's live in-app bidding flow via resolvePick) -
// just the same draftPicks row shape resolvePick/draftPick produce, applied
// in the provider's own pick_no/pick order so `sequence` matches real pick
// order even when one poll discovers several new picks at once. Silently
// no-ops (not a caller error) for an fpid already in draftPicks - a poll
// always returns the full pick list so far, and this is the same re-poll
// idempotency every hop of either sync loop depends on.
export const applySyncedDraftPicks = internalMutation({
  args: {
    draftId: v.id("drafts"),
    picks: v.array(
      v.object({
        fpid: v.number(),
        teamId: v.id("seasonTeams"),
        pickNo: v.number(),
        // Exactly one of these two is set per pick, mirroring draftPicks'
        // own price-vs-round split (see schema.ts) - auction picks carry
        // price, snake/linear picks carry round/pickInRound/overallPick.
        price: v.optional(v.number()),
        round: v.optional(v.number()),
        pickInRound: v.optional(v.number()),
        overallPick: v.optional(v.number()),
      }),
    ),
  },
  handler: async (ctx, args): Promise<{ applied: number; skipped: number }> => {
    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", args.draftId))
      .order("desc")
      .first();
    let sequence = lastPick?.sequence ?? 0;
    let applied = 0;
    let skipped = 0;

    for (const pick of [...args.picks].sort((a, b) => a.pickNo - b.pickNo)) {
      const existing = await ctx.db
        .query("draftPicks")
        .withIndex("by_draft_fpid", (q) =>
          q.eq("draftId", args.draftId).eq("fpid", pick.fpid),
        )
        .first();
      if (existing) continue;

      const player = await ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", pick.fpid))
        .first();
      if (!player) {
        // Shouldn't normally happen (Sleeper's own player pool backs fpid
        // resolution), but a mid-season player-pool gap shouldn't crash the
        // whole batch - skip it and let the caller surface the count.
        skipped += 1;
        continue;
      }

      sequence += 1;
      await ctx.db.insert("draftPicks", {
        draftId: args.draftId,
        sequence,
        fpid: pick.fpid,
        position: player.position,
        teamId: pick.teamId,
        ...(pick.price !== undefined ? { price: pick.price } : {}),
        ...(pick.round !== undefined
          ? {
              round: pick.round,
              pickInRound: pick.pickInRound,
              overallPick: pick.overallPick,
            }
          : {}),
        createdAt: Date.now(),
      });
      applied += 1;
    }

    if (applied > 0) {
      await syncDraftStatus(ctx, args.draftId);
    }
    return { applied, skipped };
  },
});
