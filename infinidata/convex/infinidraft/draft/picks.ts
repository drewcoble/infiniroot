import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import {
  requireDraftOwner,
  requireDraftStarted,
  requireSeasonOwner,
  requireRealDraft,
} from "../../lib/access";
import { nextNominator } from "./nominationOrder";
import { recordSnakePick } from "./snakePick";
import { assertNotCarried } from "./carried";
import { clearTeamAutopick } from "./autopick";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { getPreviousSeason } from "./history";
import { invalidateDraftValues } from "../../draftValues";
import { syncDraftStatus } from "./status";
import {
  assertTeamCanAfford,
  assertTeamHasOpenSpot,
  auctionWinWarnings,
} from "./settingsChecks";
import {
  requireDraftOwnerAndStart,
  revertFirstPickStartIfEmpty,
} from "./lifecycle";
import { assertPickOpen } from "./pickClock";
import { autoAdjustLiveBudgetForPick, undoPlanAdjustment } from "./budgetAutoAdjust";
import { resolveDraftType } from "../../draftType";
import {
  countForfeitedByRound,
  countRealSlotsThroughRound,
  filledPositions,
  loadSlotOverrides,
  slotKey,
  teamPickCountInRound,
  teamPositionsInRound,
} from "./pickSlots";

// While the commissioner has the draft ended (story 492), its picks stay
// as the report card has them: Reopen first to change any.
function assertNotEnded(draft: { endedAt?: number }, what = "change picks"): void {
  if (draft.endedAt !== undefined) {
    throw new Error(`The draft has ended. Reopen it to ${what}.`);
  }
}

// The nomination and bidding mutations are auction-only. Nothing in the app
// calls them for a snake or linear draft, but this keeps a stray call from
// writing a price into one (story 455 closed this gap from AUCTION.md).
function assertAuction(season: Doc<"seasons">, draft: Doc<"drafts">): void {
  if (resolveDraftType(season, draft) !== "auction") {
    throw new Error(
      "This is a snake or linear draft - players are drafted in turn, not nominated.",
    );
  }
}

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
    const picks = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
    // planAdjustment holds the host's budget plan amounts (story 570),
    // which the board doesn't use and leaguemates shouldn't see.
    return picks.map((pick) => {
      const { planAdjustment: _hostPlan, ...rest } = pick;
      return rest;
    });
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
    // Checked before the start below, so a stray call can't start a snake
    // or linear draft.
    const owned = await requireDraftOwner(ctx, args.seasonId);
    assertAuction(owned.season, owned.draft);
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
    await assertNotCarried(ctx, season, args.fpid);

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
    const { season, draft } = await requireDraftStarted(ctx, args.seasonId);
    assertAuction(season, draft);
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
    const { season, draft } = await requireDraftStarted(ctx, args.seasonId);
    assertAuction(season, draft);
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
    const { season, draft } = await requireDraftStarted(ctx, args.seasonId);
    assertAuction(season, draft);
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
    const { season, draft } = await requireDraftStarted(ctx, args.seasonId);
    assertAuction(season, draft);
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
    // Story 569: set once the host has seen the over-budget or full-roster
    // warning and chosen to record the win anyway.
    overrideWarnings: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { season, draft } = await requireDraftStarted(ctx, args.seasonId);
    assertAuction(season, draft);
    // The price comes straight from the price box now (story 562), so it's
    // checked here too.
    if (!Number.isSafeInteger(args.price) || args.price < 1) {
      throw new Error("The price must be a whole dollar amount of $1 or more.");
    }

    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (!nomination || nomination.fpid !== args.fpid) {
      throw new Error("This player isn't currently on the block.");
    }
    // A keeper added while the player was on the block (story 491 opened
    // keepers after the start) already holds this player.
    const alreadyDrafted = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_fpid", (q) =>
        q.eq("draftId", draft._id).eq("fpid", args.fpid),
      )
      .first();
    if (alreadyDrafted) {
      throw new Error("This player has already been drafted.");
    }

    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found in this draft.");
    }
    // A win over the team's max bid or onto a full roster waits for the
    // host to confirm it (story 569). The app reads the code and asks.
    if (!args.overrideWarnings) {
      const warnings = await auctionWinWarnings(ctx, season, draft, team, args.price);
      if (warnings.length > 0) {
        // The app shows `warnings` and asks. `message` is what a page
        // still running the app from before this check shows, as an error
        // it can't get past without the new app.
        throw new ConvexError({
          code: "auctionWinWarning",
          message: `${warnings.join(" ")} Reload the page to record it anyway.`,
          warnings,
        });
      }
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
      const planAdjustment = await autoAdjustLiveBudgetForPick(
        ctx,
        draft._id,
        args.seasonId,
        args.teamId,
        args.planSlotKey,
        args.price,
      );
      // Kept on the pick so removing it can put the plan back (story 570).
      if (planAdjustment) await ctx.db.patch(pickId, { planAdjustment });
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

// Where a team's snake/linear keepers can go. A team may keep as many
// players in a round as it has picks there (Drew, Dec 23): two when it
// traded for another team's pick, none when it traded or forfeited its own.
// Story 473: keepers can be set before the draft order is (a platform
// league often only shares it when its lobby opens). With no order a
// keeper takes its round only and its pick within the round is filled in
// when the order is set (draftOrder.ts's reconcileKeeperSlots); with one it
// takes the first of the team's picks in that round that's still open.
interface KeeperSlots {
  // Null when every pick the team has in `round` is used. position is the
  // pick within the round, undefined while there's no order.
  openIn(round: number): { position: number | undefined } | null;
  maxRound: number;
}

async function loadKeeperSlots(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  draftType: "linear" | "snake",
  teamId: Doc<"seasonTeams">["_id"],
  excludePickId?: Doc<"draftPicks">["_id"],
): Promise<KeeperSlots> {
  const picks = (
    await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect()
  ).filter((p) => p._id !== excludePickId);
  const overrides = await loadSlotOverrides(ctx, draft._id);
  const maxRound = Math.max(expandRosterSlots(season.rosterSlots).length, 1);
  const order = draft.draftOrder ?? [];
  if (order.length === 0) {
    return {
      maxRound,
      openIn: (round) => {
        const used = picks.filter((p) => p.teamId === teamId && p.round === round).length;
        return used < teamPickCountInRound(overrides, round, teamId)
          ? { position: undefined }
          : null;
      },
    };
  }
  const reversalRounds = draft.reversalRounds ?? [];
  const filled = filledPositions(picks);
  return {
    maxRound,
    openIn: (round) => {
      const position = teamPositionsInRound(
        order,
        draftType,
        reversalRounds,
        overrides,
        round,
        teamId,
      ).find((pos) => !filled.has(slotKey(round, pos)));
      return position === undefined ? null : { position };
    },
  };
}

// For a round worked out from a rule (not hand-picked): the requested
// round if the team has an open pick there, otherwise the nearest one in
// the league's configured direction.
function walkKeeperRound(
  slots: KeeperSlots,
  season: Doc<"seasons">,
  requestedRound: number,
): { round: number; position: number | undefined } {
  const start = clampKeeperRound(requestedRound, season);
  const step = (season.keeperRules?.roundConflictResolution ?? "earlier") === "earlier" ? -1 : 1;
  for (let r = start; r >= 1 && r <= slots.maxRound; r += step) {
    const open = slots.openIn(r);
    if (open) return { round: r, position: open.position };
  }
  throw new Error(
    "This team has no open round near the requested one - remove or move another keeper first.",
  );
}

// Drew (Dec 23): when every pick a team has in a round is already used,
// ask instead of moving the keeper quietly - a round earlier, a round
// later, or cancel. The client turns this error into that question (see
// infinidraft/src/components/KeeperRoundConflict.tsx), using the nearest
// open round on each side.
function assertKeeperRoundOpen(
  slots: KeeperSlots,
  season: Doc<"seasons">,
  requestedRound: number,
): void {
  const round = clampKeeperRound(requestedRound, season);
  if (slots.openIn(round)) return;
  let earlier: number | null = null;
  for (let r = round - 1; r >= 1; r--) {
    if (slots.openIn(r)) {
      earlier = r;
      break;
    }
  }
  let later: number | null = null;
  for (let r = round + 1; r <= slots.maxRound; r++) {
    if (slots.openIn(r)) {
      later = r;
      break;
    }
  }
  throw new ConvexError({
    code: "keeperRoundTaken",
    message: `This team has no open pick left in round ${round}.`,
    round,
    earlier,
    later,
  });
}

async function keeperOverallPick(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  round: number,
  position: number,
): Promise<number> {
  const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
  return (
    countRealSlotsThroughRound(round - 1, draft.draftOrder?.length ?? 0, forfeitedByRound) +
    position
  );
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
    // Keepers stay editable after the start (story 491), as long as the
    // keeper fits the team's roster and budget.
    const { season, draft } = await requireDraftOwner(ctx, args.seasonId);
    assertNotEnded(draft, "add a keeper");
    const draftType = resolveDraftType(season, draft);

    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found in this draft.");
    }
    const started = draft.startedAt !== undefined;
    if (started) await assertTeamHasOpenSpot(ctx, season, draft, args.teamId);

    const alreadyPicked = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_fpid", (q) =>
        q.eq("draftId", draft._id).eq("fpid", args.fpid),
      )
      .first();
    if (alreadyPicked) {
      throw new Error("This player has already been drafted.");
    }
    await assertNotCarried(ctx, season, args.fpid);
    if (started) {
      const onBlock = await ctx.db
        .query("draftNominations")
        .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
        .first();
      if (onBlock?.fpid === args.fpid) {
        throw new Error("This player is on the block right now, so they can't be kept.");
      }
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
      if (started) await assertTeamCanAfford(ctx, season, draft, args.teamId, price);
    } else {
      if (args.round === undefined) {
        throw new Error("A round is required for this keeper.");
      }
    }

    if (draftType !== "auction") {
      if (draft.draftOrder?.length && !draft.draftOrder.includes(args.teamId)) {
        throw new Error("Team not found in the draft order.");
      }
      const slots = await loadKeeperSlots(ctx, season, draft, draftType, args.teamId);
      if (args.askOnRoundConflict) assertKeeperRoundOpen(slots, season, args.round!);
      const placed = walkKeeperRound(slots, season, args.round!);
      round = placed.round;
      pickInRound = placed.position;
      if (pickInRound !== undefined) {
        overallPick = await keeperOverallPick(ctx, draft, round, pickInRound);
      }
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

// Story 491: a snake/linear keeper in a round the draft has already reached
// stays put - moving it out (or removing it) would open a slot behind the
// clock and send the draft back to it. Auction keepers have no round.
async function assertKeeperRoundNotPassed(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  round: number | undefined,
): Promise<void> {
  if (draft.startedAt === undefined || round === undefined) return;
  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
    .collect();
  const latestRound = picks
    .filter((p) => p.isKeeper !== true)
    .reduce((max, p) => Math.max(max, p.round ?? 0), 0);
  if (round <= latestRound) {
    throw new Error(
      `The draft has reached round ${latestRound}, so keepers in round ${round} stay where they are.`,
    );
  }
}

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
    assertNotEnded(draft);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    // Still allowed after the start (story 491): the roster spot reopens -
    // unless the draft has passed the keeper's round.
    await assertKeeperRoundNotPassed(ctx, draft, pick.round);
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
    await requireSeasonForPick(ctx, pick);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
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
    assertNotEnded(draft);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    const season = await ctx.db.get(draft.seasonId);
    // A snake or linear keeper costs a round, not dollars (setKeeperRound
    // below) - story 455 closed this gap from AUCTION.md.
    if (season && resolveDraftType(season, draft) !== "auction") {
      throw new Error("Keepers in a snake or linear draft cost a round - set the round instead.");
    }
    // After the start a higher price still has to fit the team's budget.
    if (draft.startedAt !== undefined && season) {
      await assertTeamCanAfford(ctx, season, draft, pick.teamId, price - (pick.price ?? 0));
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
    assertNotEnded(draft);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
    }
    const season = await ctx.db.get(draft.seasonId);
    if (!season) {
      throw new Error("Season not found.");
    }
    const draftType = resolveDraftType(season, draft);
    if (draftType === "auction") {
      throw new Error("This league's keepers use a dollar price, not a round.");
    }
    await assertKeeperRoundNotPassed(ctx, draft, pick.round);
    await assertKeeperRoundNotPassed(ctx, draft, args.round);
    if (draft.draftOrder?.length && !draft.draftOrder.includes(pick.teamId)) {
      throw new Error("Team not found in the draft order.");
    }
    // A hand-picked round doesn't move: if the team has no open pick
    // there, the client asks whether to go a round earlier or later.
    const slots = await loadKeeperSlots(ctx, season, draft, draftType, pick.teamId, pick._id);
    assertKeeperRoundOpen(slots, season, args.round);
    const round = clampKeeperRound(args.round, season);
    const position = slots.openIn(round)!.position;
    await ctx.db.patch(args.pickId, {
      round,
      pickInRound: position,
      overallPick:
        position === undefined ? undefined : await keeperOverallPick(ctx, draft, round, position),
    });
    // After the start, the moved keeper can change who's up next.
    if (draft.startedAt !== undefined) await syncDraftStatus(ctx, draft._id);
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
    assertNotEnded(draft);
    if (!pick.isKeeper) {
      throw new Error("This pick isn't a keeper.");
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
    // After the start the keeper has to fit its new team's roster and budget,
    // and can't leave a round the draft has passed.
    await assertKeeperRoundNotPassed(ctx, draft, pick.round);
    if (draft.startedAt !== undefined) {
      await assertTeamHasOpenSpot(ctx, season, draft, args.teamId);
      await assertTeamCanAfford(ctx, season, draft, args.teamId, pick.price ?? 0);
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
    if (targetRound !== undefined && draftType !== "auction") {
      if (draft.draftOrder?.length && !draft.draftOrder.includes(args.teamId)) {
        throw new Error("Team not found in the draft order.");
      }
      const slots = await loadKeeperSlots(ctx, season, draft, draftType, args.teamId, pick._id);
      if (args.askOnRoundConflict) assertKeeperRoundOpen(slots, season, targetRound);
      const placed = walkKeeperRound(slots, season, targetRound);
      roundPatch = {
        round: placed.round,
        pickInRound: placed.position,
        overallPick:
          placed.position === undefined
            ? undefined
            : await keeperOverallPick(ctx, draft, placed.round, placed.position),
      };
    }

    await ctx.db.patch(args.pickId, {
      teamId: args.teamId,
      planSlotKey: undefined,
      ...roundPatch,
    });
    if (draft.startedAt !== undefined) await syncDraftStatus(ctx, draft._id);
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
    assertNotEnded(draft);
    // Any pick, keeper or not, can be removed any time (story 491 unlocked
    // keepers after the start) - that's this mutation's whole purpose for
    // the Draft Room's roster-correction views - except a snake keeper in a
    // round the draft has passed, which would send the clock back to it.
    if (pick.isKeeper) await assertKeeperRoundNotPassed(ctx, draft, pick.round);
    await ctx.db.delete(args.pickId);
    // Puts back what the pick's price did to the budget plan (story 570).
    await undoPlanAdjustment(ctx, pick);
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
    assertNotEnded(draft);
    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .order("desc")
      .first();
    if (!lastPick) {
      throw new Error("No picks to undo.");
    }
    // Undo during the draft never takes back a keeper - keepers are
    // removed on purpose from the keeper views instead.
    if (lastPick.isKeeper && draft.startedAt !== undefined) {
      throw new Error("No picks to undo since the draft started.");
    }
    await ctx.db.delete(lastPick._id);
    await undoPlanAdjustment(ctx, lastPick);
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
