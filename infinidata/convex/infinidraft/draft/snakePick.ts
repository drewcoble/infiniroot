import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { stepPickOrder } from "./pickOrder";
import { syncDraftStatus } from "./status";
import { assertNotCarried } from "./carried";
import {
  countForfeitedByRound,
  countRealSlotsThroughRound,
  filledPositions,
  findNextOpenSlot,
  forfeitedPositions,
} from "./pickSlots";

// Writes one live snake/linear pick into the next open slot and advances
// the turn - the one write path behind both a pick the host enters
// (picks.ts's draftPick) and an autopick (autopick.ts, story 459), so
// round, slot and turn math stay in one place. Callers check whose pick it
// is and whether picks are open; this checks the player.
export async function recordSnakePick(
  ctx: MutationCtx,
  args: {
    season: Doc<"seasons">;
    draft: Doc<"drafts">;
    draftType: "linear" | "snake";
    teamId: Id<"seasonTeams">;
    fpid: number;
    isAutopick: boolean;
  },
): Promise<Id<"draftPicks">> {
  const { season, draft, draftType } = args;
  if (!draft.draftOrder || draft.draftOrder.length === 0) {
    throw new Error("Set the draft order before picking.");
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
  await assertNotCarried(ctx, season, args.fpid);

  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", args.fpid))
    .first();
  if (!player) {
    throw new Error("Player not found.");
  }

  const allPicks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
    .collect();
  const lastPick = allPicks[allPicks.length - 1];
  const sequence = (lastPick?.sequence ?? 0) + 1;

  // A round-based keeper (SNAKE_DRAFT.md §8) can claim a round out of
  // natural draft order (a team's round-7 keeper exists before any
  // round-1 live pick happens), so round/pickInRound for *this* pick
  // can't be derived from a running pick count - findNextOpenSlot scans
  // for the first slot that's neither already filled (by a keeper or an
  // earlier live pick) nor forfeited, regardless of what order rounds
  // actually get filled in. overallPick is a denormalization of the
  // resolved (round, pickInRound) - see countRealSlotsThroughRound.
  const teamCount = draft.draftOrder.length;
  const reversalRounds = draft.reversalRounds ?? [];
  const forfeited = await forfeitedPositions(
    ctx,
    draft._id,
    draft.draftOrder,
    draftType,
    reversalRounds,
  );
  const filled = filledPositions(allPicks);
  const { round, pickInRound } = findNextOpenSlot(
    teamCount,
    filled,
    forfeited,
  );
  const forfeitedByRound = await countForfeitedByRound(ctx, draft._id);
  const overallPick =
    countRealSlotsThroughRound(round - 1, teamCount, forfeitedByRound) +
    pickInRound;

  const pickId = await ctx.db.insert("draftPicks", {
    draftId: draft._id,
    sequence,
    fpid: args.fpid,
    position: player.position,
    teamId: args.teamId,
    round,
    pickInRound,
    overallPick,
    ...(args.isAutopick ? { isAutopick: true } : {}),
    createdAt: Date.now(),
  });

  // Advance "whose turn" for next time - unlike nominate() (which always
  // steps from the existing suggestion, since that suggestion is barely
  // related to who actually won the bid), this steps from args.teamId
  // itself: in a snake/linear draft "on the clock" is meant to track who
  // actually just picked, so an out-of-order correction still leaves the
  // rotation pointed at the right next team instead of continuing from a
  // now-stale suggestion.
  const turn = await ctx.db
    .query("draftNominationTurns")
    .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
    .first();
  if (turn) {
    const picksCountByTeam = new Map<string, number>();
    for (const pick of allPicks) {
      picksCountByTeam.set(
        pick.teamId,
        (picksCountByTeam.get(pick.teamId) ?? 0) + 1,
      );
    }
    // This pick isn't in allPicks (fetched before the insert above) -
    // count it too, so a team that just filled its last roster slot is
    // correctly skipped starting with the very next step.
    picksCountByTeam.set(
      args.teamId,
      (picksCountByTeam.get(args.teamId) ?? 0) + 1,
    );
    const totalSlots = expandRosterSlots(season.rosterSlots).length;
    // A boundary is being crossed exactly when this pick was the last of
    // its round (pickInRound === teamCount for that round's real slot
    // count) - stepPickOrder only ever consults this flag when its own
    // bounce math independently detects a boundary, so passing it
    // unconditionally here is safe even when this pick wasn't actually
    // last-in-round (SNAKE_DRAFT.md §10).
    const isReversalBoundary = (draft.reversalRounds ?? []).includes(
      round + 1,
    );
    const next = stepPickOrder(
      draft.draftOrder,
      draftType,
      args.teamId,
      turn.direction,
      (teamId) => (picksCountByTeam.get(teamId) ?? 0) >= totalSlots,
      isReversalBoundary,
    );
    await ctx.db.patch(turn._id, {
      currentTeamId: next.teamId,
      direction: next.direction,
      updatedAt: Date.now(),
    });
  }

  await syncDraftStatus(ctx, draft._id);
  return pickId;
}
