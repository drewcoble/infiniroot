import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  requireDraftOwner,
  requireRealDraft,
} from "../../lib/access";
import {
  countForfeitedByRound,
  countRealSlotsThroughRound,
  loadSlotOverrides,
  teamPickCountInRound,
  teamPositionsInRound,
} from "./pickSlots";
import { resolveDraftType } from "../../draftType";
import { restartDraftClock } from "./pickClock";
import { syncDraftStatus } from "./status";

// Snake/linear counterpart to nominationOrder.ts's setNominationOrder/
// getNominationConfig - same validation shape (teamIds must be exactly the
// draft's current teams, each once), but configures drafts.draftOrder
// instead of drafts.nominationOrder (SNAKE_DRAFT.md §3.1). Turn tracking
// itself is shared, not duplicated here - see nominationOrder.ts's
// getCurrentNominator/getCurrentNominatorPublic, which read
// draftNominationTurns generically enough to serve a snake/linear draft's
// "whose turn" too.
//
// Locked at the first real pick (requireOrderEditable), unlike setNominationOrder
// (requireDraftOwner, reconfigurable anytime): auction's nomination order is
// only ever a soft suggestion, but a real snake/linear draft's order is
// meant to be authoritative (see schema.ts's comment on draftOrder) -
// changing it mid-draft would retroactively make every already-recorded
// pick's round/pickInRound wrong.

export const getDraftOrderConfig = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    return {
      draftOrder: draft.draftOrder,
      reversalRounds: draft.reversalRounds,
    };
  },
});

// Read-only, no-ownership-check counterpart for the TV board, same
// reasoning as getNominationConfigPublic.
export const getDraftOrderConfigPublic = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const draft = await requireRealDraft(ctx, args.seasonId);
    return {
      draftOrder: draft.draftOrder,
      reversalRounds: draft.reversalRounds,
    };
  },
});

// Host-supplied set of "reversal" round boundaries (SNAKE_DRAFT.md §10,
// e.g. 3rd-round reversal: reversalRounds: [3]) - a listed round repeats the
// PREVIOUS round's direction instead of alternating, rather than the usual
// bounce-and-flip (see pickOrder.ts's rawStep/resolveTeamPositionInRound for
// the actual mechanics). Editable until the first real pick, same as
// setDraftOrder - changing this after picks exist would retroactively
// change which direction an already-recorded round "should" have gone. Round 1 can't be
// a reversal (there's no previous direction to repeat), so it's rejected
// same as a non-positive round.
export const setReversalRounds = mutation({
  args: {
    seasonId: v.id("seasons"),
    reversalRounds: v.array(v.number()),
  },
  handler: async (ctx, args) => {
    const { season, draft } = await requireOrderEditable(ctx, args.seasonId);
    if (
      args.reversalRounds.some((round) => !Number.isInteger(round) || round < 2)
    ) {
      throw new Error(
        "Reversal rounds must be whole numbers, round 2 or later.",
      );
    }
    const deduped = [...new Set(args.reversalRounds)].sort((a, b) => a - b);
    await ctx.db.patch(draft._id, { reversalRounds: deduped });
    // Reversal rounds feed resolveTeamPositionInRound exactly like
    // draftOrder does (they flip which round-boundaries bounce vs. repeat),
    // so an existing keeper's pickInRound/overallPick goes just as stale
    // here as it would from a draftOrder change - same reconciliation.
    await reconcileKeeperSlots(
      ctx,
      season,
      draft,
      draft.draftOrder ?? [],
      deduped,
    );
    if (draft.startedAt !== undefined) await restartDraftClock(ctx, draft._id);
    return null;
  },
});

// Recomputes pickInRound/overallPick for every existing round-based keeper
// after draftOrder, reversalRounds or pick ownership (trades, forfeits)
// changes. A keeper's `round` is chosen by the cost formula or by hand and
// never depends on team order, but pickInRound (which of its team's picks
// in that round it uses) and overallPick (a denormalization of it) do, so
// left untouched they'd point at the wrong slot the instant the order
// changes under them. `round` itself is left as it is.
export async function reconcileKeeperSlots(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  draftOrder: readonly Id<"seasonTeams">[],
  reversalRounds: readonly number[],
): Promise<void> {
  const draftType = resolveDraftType(season, draft);
  if (draftType === "auction" || draftOrder.length === 0) return;

  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
    .collect();
  const roundBasedKeepers = picks.filter(
    (p) => p.isKeeper && p.round !== undefined,
  );
  if (roundBasedKeepers.length === 0) return;

  const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
  const overrides = await loadSlotOverrides(ctx, draft._id);
  const teamCount = draftOrder.length;
  // A team may hold more than one pick in a round (a traded pick), so its
  // keepers in that round share out its picks there, earliest-added first.
  // A keeper already on one of its team's picks keeps it, and no pick ever
  // gets two keepers.
  const groups = new Map<string, typeof roundBasedKeepers>();
  for (const pick of [...roundBasedKeepers].sort((a, b) => a.sequence - b.sequence)) {
    const key = `${pick.teamId}:${pick.round}`;
    groups.set(key, [...(groups.get(key) ?? []), pick]);
  }
  const takenByRound = new Map<number, Set<number>>();
  const takenIn = (round: number) => {
    let set = takenByRound.get(round);
    if (!set) takenByRound.set(round, (set = new Set()));
    return set;
  };
  const ownedByGroup = new Map<string, number[]>();
  const assigned = new Map<string, number>();
  for (const [key, group] of groups) {
    const round = group[0]!.round!;
    const owned = teamPositionsInRound(
      draftOrder,
      draftType,
      reversalRounds,
      overrides,
      round,
      group[0]!.teamId,
    );
    ownedByGroup.set(key, owned);
    const taken = takenIn(round);
    for (const pick of group) {
      const current = pick.pickInRound;
      if (current !== undefined && owned.includes(current) && !taken.has(current)) {
        taken.add(current);
        assigned.set(pick._id, current);
      }
    }
  }
  for (const [key, group] of groups) {
    const round = group[0]!.round!;
    const owned = ownedByGroup.get(key)!;
    const taken = takenIn(round);
    for (const pick of group) {
      if (assigned.has(pick._id)) continue;
      const position = owned.find((pos) => !taken.has(pos));
      if (position === undefined) continue;
      taken.add(position);
      assigned.set(pick._id, position);
    }
  }
  // More keepers than picks shouldn't happen (trades and forfeits that
  // would cause it are refused - assertKeepersFitPicks). If it does, the
  // extra keeper keeps its round but no pick in it, rather than sharing one.
  for (const pick of roundBasedKeepers) {
    if (!assigned.has(pick._id) && pick.pickInRound !== undefined) {
      await ctx.db.patch(pick._id, { pickInRound: undefined, overallPick: undefined });
    }
  }
  for (const pick of roundBasedKeepers) {
    const position = assigned.get(pick._id);
    if (position === undefined) continue;
    const overallPick =
      countRealSlotsThroughRound(pick.round! - 1, teamCount, forfeitedByRound) + position;
    if (pick.pickInRound !== position || pick.overallPick !== overallPick) {
      await ctx.db.patch(pick._id, { pickInRound: position, overallPick });
    }
  }
}

// A trade, forfeit or restore can't leave a team with more keepers in a
// round than picks there (Drew, Dec 23: one keeper per pick a team holds).
// Run after the change; throwing undoes it.
export async function assertKeepersFitPicks(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  round: number,
): Promise<void> {
  const draftType = resolveDraftType(season, draft);
  if (draftType === "auction") return;
  const keepers = (
    await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect()
  ).filter((p) => p.isKeeper && p.round === round);
  if (keepers.length === 0) return;
  const overrides = await loadSlotOverrides(ctx, draft._id);
  const order = draft.draftOrder ?? [];
  for (const teamId of new Set(keepers.map((p) => p.teamId))) {
    const kept = keepers.filter((p) => p.teamId === teamId).length;
    // With no order, the same count adding a keeper uses.
    const picks =
      order.length === 0
        ? teamPickCountInRound(overrides, round, teamId)
        : teamPositionsInRound(order, draftType, draft.reversalRounds ?? [], overrides, round, teamId)
            .length;
    if (kept > picks) {
      const team = await ctx.db.get(teamId);
      throw new Error(
        `${team?.name ?? "A team"} has ${kept} keeper${kept === 1 ? "" : "s"} in round ${round} and would hold ${picks === 0 ? "no picks" : `only ${picks} pick${picks === 1 ? "" : "s"}`} there. Move or remove a keeper first.`,
      );
    }
  }
}

// Shared by setDraftOrder and randomizeDraftOrder below - both end up
// wanting the exact same "persist the order, seed/reset the turn pointer,
// reconcile existing keepers" steps, just from a different source for
// teamIds (host-supplied vs. shuffled). Starts the turn pointer at the
// order's first team only the very first time an order is set for this
// draft (re-randomizing after an edit shouldn't reset whose turn it is,
// mirroring setNominationOrder).
async function applyDraftOrder(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  teamIds: Id<"seasonTeams">[],
): Promise<void> {
  await ctx.db.patch(draft._id, { draftOrder: teamIds });
  await reconcileKeeperSlots(
    ctx,
    season,
    draft,
    teamIds,
    draft.reversalRounds ?? [],
  );

  const uniqueGiven = new Set(teamIds);
  const existingTurn = await ctx.db
    .query("draftNominationTurns")
    .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
    .first();
  if (!existingTurn) {
    await ctx.db.insert("draftNominationTurns", {
      draftId: draft._id,
      currentTeamId: teamIds[0]!,
      direction: 1,
      updatedAt: Date.now(),
    });
  } else if (draft.startedAt !== undefined) {
    // Only reachable before the first real pick (requireOrderEditable):
    // the turn belongs to the new order's first team.
    await ctx.db.patch(existingTurn._id, {
      currentTeamId: teamIds[0]!,
      direction: 1,
      updatedAt: Date.now(),
    });
  } else if (
    existingTurn.currentTeamId !== null &&
    !uniqueGiven.has(existingTurn.currentTeamId)
  ) {
    // The team whose turn it was is no longer in the (re-saved) order -
    // clear to manual rather than silently pointing at a stale team.
    await ctx.db.patch(existingTurn._id, {
      currentTeamId: null,
      direction: 1,
      updatedAt: Date.now(),
    });
  }
}

function validateTeamIds(
  teams: Doc<"seasonTeams">[],
  teamIds: Id<"seasonTeams">[],
): void {
  const teamIdSet = new Set(teams.map((t) => t._id));
  const uniqueGiven = new Set(teamIds);
  if (
    teams.length === 0 ||
    teamIds.length !== teams.length ||
    uniqueGiven.size !== teams.length ||
    teamIds.some((id) => !teamIdSet.has(id))
  ) {
    throw new Error(
      "Draft order must include every team in this draft exactly once.",
    );
  }
}

// The draft order can still be set or fixed after the start (a set time
// passed before anyone set it, story 473) until the first real pick:
// keepers are re-placed and the clock restarts for the new first team.
// After a real pick it stays as it is (story 491's hard stops).
async function requireOrderEditable(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<{ season: Doc<"seasons">; draft: Doc<"drafts"> }> {
  const result = await requireDraftOwner(ctx, seasonId);
  const { draft } = result;
  if (draft.startedAt === undefined) return result;
  const realPick = (
    await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect()
  ).some((p) => p.isKeeper !== true);
  if (realPick) {
    throw new Error("The first pick has been made, so the draft order can't change now.");
  }
  return result;
}

// Explicit host-supplied order (e.g. "away from the board" manual entry, or
// confirming a synced provider draft slot order - SNAKE_DRAFT.md §6).
export const setDraftOrder = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamIds: v.array(v.id("seasonTeams")),
  },
  handler: async (ctx, args) => {
    const { season, draft } = await requireOrderEditable(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    validateTeamIds(teams, args.teamIds);
    await applyDraftOrder(ctx, season, draft, args.teamIds);
    // A draft that started before its order was set (or fixed) gets a
    // fresh clock for whoever picks first now.
    if (draft.startedAt !== undefined) await restartDraftClock(ctx, draft._id);
    return null;
  },
});

// Shuffles this season's current teams into a fresh draft order - the
// "randomize draft order" action flagged as a likely-needed Setup
// interaction in SNAKE_DRAFT.md §3.1/§14. Fisher-Yates, using Math.random -
// not cryptographically significant, just needs to look fair to a
// commissioner running a live draft.
export const randomizeDraftOrder = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<Id<"seasonTeams">[]> => {
    const { season, draft } = await requireOrderEditable(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    if (teams.length === 0) {
      throw new Error(
        "Add at least one team before randomizing the draft order.",
      );
    }

    const shuffled = teams.map((t) => t._id);
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }

    await applyDraftOrder(ctx, season, draft, shuffled);
    if (draft.startedAt !== undefined) await restartDraftClock(ctx, draft._id);
    return shuffled;
  },
});

// Back to unset - the draft order equivalent of clearNominationOrder.
export const clearDraftOrder = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireOrderEditable(ctx, args.seasonId);
    await ctx.db.patch(draft._id, { draftOrder: undefined });
    // Keepers keep their round; their pick within it waits for the next
    // order (reconcileKeeperSlots), rather than pointing at a stale slot.
    const keepers = (
      await ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
        .collect()
    ).filter((p) => p.isKeeper && p.round !== undefined);
    for (const keeper of keepers) {
      if (keeper.pickInRound !== undefined || keeper.overallPick !== undefined) {
        await ctx.db.patch(keeper._id, { pickInRound: undefined, overallPick: undefined });
      }
    }
    const existingTurn = await ctx.db
      .query("draftNominationTurns")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (existingTurn) {
      await ctx.db.delete(existingTurn._id);
    }
    if (draft.startedAt !== undefined) await syncDraftStatus(ctx, draft._id);
    return null;
  },
});
