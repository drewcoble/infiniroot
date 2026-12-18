import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import { mutation, query } from "../../_generated/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import {
  computeRemainingFaab,
  listTeamLedger,
  readFaabMode,
  teamBudget,
  type FaabMode,
} from "../../lib/faabLedger";
import { revalidateTeamsDrops } from "../../lib/dropList";
import { nextRunForMovedPlayers, planNextRun } from "./cycles";
import { providerName } from "./waiverOrder";
import { listVisibleCorrections, type CorrectionRow } from "../../lib/auctionCorrections";
export type { CorrectionRow };

/**
 * Story 97: the commissioner's corrections to results, without editing the
 * database.
 *
 * - Void a win (voidAward): no one gets the player - never the runner-up,
 *   since handing a player down can break that team's other wins - and he
 *   goes into the next run (cycles.ts's planNextRun: the next day's run, or
 *   the weekly run on its own day), the same place a win that failed at
 *   close sends him - unless he's on a platform roster now, or another
 *   team won him in a later run (story 238). The win's FAAB ledger entry
 *   is reversed, so it costs nothing. A void doesn't move the waiver order
 *   back: a win on waiver sent the team to the bottom, and other wins may
 *   have moved the order since, so the review step says so and the
 *   commissioner can reorder it in Settings.
 * - Adjust a team's FAAB with a note (ledger.ts's adjustFaab, story 92),
 *   optionally from a run on the Results tab.
 *
 * Both go through a review step in the app before saving - for a void,
 * previewVoidAward shows exactly what will happen - and both are written
 * to faAuctionCorrections, each run's history of who corrected what and
 * when. Nothing here reads or returns a max bid or a drop list: a void
 * works from the result's price and the move it used, which are public
 * once the run closes.
 */

const MAX_NOTE_LENGTH = 200;

export function validateCorrectionNote(raw: string): string {
  const note = raw.trim();
  if (note.length === 0) {
    throw new Error("Add a note saying why.");
  }
  if (note.length > MAX_NOTE_LENGTH) {
    throw new Error(`Keep the note to ${MAX_NOTE_LENGTH} characters.`);
  }
  return note;
}

async function playerName(ctx: QueryCtx, fpid: number): Promise<string> {
  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
    .first();
  return player?.name ?? `Player #${fpid}`;
}

// The win being voided: the run, its result row and the award it wrote.
// Throws when there's no win to void.
async function loadWin(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  cycleId: Id<"faAuctionCycles">,
  fpid: number,
): Promise<{
  cycle: Doc<"faAuctionCycles">;
  state: Doc<"faAuctionState">;
  teamId: Id<"seasonTeams">;
  award: Doc<"faAuctionLedger"> | null;
  entries: Doc<"faAuctionLedger">[];
}> {
  const cycle = await ctx.db.get(cycleId);
  if (!cycle || cycle.seasonId !== seasonId) {
    throw new Error("Run not found.");
  }
  if (cycle.status !== "closed") {
    throw new Error("This run hasn't closed yet.");
  }
  const state = await ctx.db
    .query("faAuctionState")
    .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycleId).eq("fpid", fpid))
    .unique();
  if (state?.resolvedVoidedTeamId !== undefined) {
    throw new Error("This win has already been voided.");
  }
  const teamId = state?.resolvedWinnerTeamId;
  if (!state || teamId === undefined) {
    throw new Error("There's no win to void here.");
  }
  // The team's own ledger - one indexed read, bounded by one team's season.
  const entries = await listTeamLedger(ctx, seasonId, teamId);
  const award =
    entries.find(
      (entry) => entry.kind === "award" && entry.cycleId === cycleId && entry.fpid === fpid,
    ) ?? null;
  return { cycle, state, teamId, award, entries };
}

// How voiding this award touches the ledger (lib/faabLedger.ts):
// - "infinifaab": InfiniFaab's ledger is the record - the void gives the
//   price back.
// - "pendingOnPlatform": mirrored, and the platform hasn't charged it - the
//   award is marked voided and never reaches the platform.
// - "chargedOnPlatform": mirrored, and the platform already charged it -
//   the void counts until the commissioner refunds it there and a sync
//   shows it.
// - "none": a $0 win, or one from before the ledger existed.
export type VoidFaabEffect = "infinifaab" | "pendingOnPlatform" | "chargedOnPlatform" | "none";

function voidFaabEffect(award: Doc<"faAuctionLedger"> | null): VoidFaabEffect {
  if (!award || award.amount === 0) return "none";
  if (award.platformStatus === "pending") return "pendingOnPlatform";
  if (award.platformStatus === "settled") return "chargedOnPlatform";
  return "infinifaab";
}

// The team's ledger as it would read after the void - so the review shows
// the same remaining number the ledger will.
function entriesAfterVoid(
  entries: Doc<"faAuctionLedger">[],
  award: Doc<"faAuctionLedger"> | null,
  effect: VoidFaabEffect,
): Array<Pick<Doc<"faAuctionLedger">, "kind" | "amount" | "platformStatus">> {
  if (!award || effect === "none") return entries;
  const after: Array<Pick<Doc<"faAuctionLedger">, "kind" | "amount" | "platformStatus">> =
    entries.map((entry) =>
      entry._id === award._id && effect === "pendingOnPlatform"
        ? { ...entry, platformStatus: "voided" as const }
        : entry,
    );
  after.push({
    kind: "awardVoid",
    amount: -award.amount,
    ...(effect === "chargedOnPlatform" ? { platformStatus: "pending" as const } : {}),
  });
  return after;
}

function remainingFrom(
  season: Doc<"seasons">,
  team: Doc<"seasonTeams">,
  mode: FaabMode,
  entries: Array<Pick<Doc<"faAuctionLedger">, "kind" | "amount" | "platformStatus">>,
): number {
  return computeRemainingFaab({
    mode,
    budget: teamBudget(season, team),
    platformSpent: team.faabSpent ?? 0,
    entries,
  });
}

// Where the voided player goes. "rostered": he's on a team on the platform
// now (the win's move was already made), so he isn't put into a run - the
// commissioner undoes the move there and the drop puts him in a daily run
// the usual way. "wonSince" (story 238): a later run closed with another
// win on him that the platform doesn't show yet - that team's win stands,
// so he isn't put into a run. "alreadyInRun": an open run already has him.
export type VoidNextRun =
  | { kind: "rostered"; teamName: string | null }
  | { kind: "wonSince"; teamName: string | null; runClosedAt: number }
  | { kind: "alreadyInRun"; cycleId: Id<"faAuctionCycles">; closesAt: number }
  | { kind: "nextRun"; type: "daily" | "weekly"; runDate: string; closesAt: number }
  | { kind: "none" };

async function findOpenRunFor(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  fpid: number,
): Promise<Doc<"faAuctionCycles"> | null> {
  const lock = await ctx.db
    .query("faAuctionFpidCycles")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .first();
  if (lock) {
    const cycle = await ctx.db.get(lock.cycleId);
    if (cycle && cycle.status === "open") return cycle;
  }
  // Bid on in an open run without a lock (the weekly run's own players).
  const openCycles = await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_status", (q) => q.eq("seasonId", seasonId).eq("status", "open"))
    .collect();
  for (const cycle of openCycles) {
    const state = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", fpid))
      .unique();
    if (state) return cycle;
  }
  return null;
}

// Story 238: a win on this player from a run that closed after the voided
// one, which the platform doesn't show added yet - so another team still
// holds a win on him. A later win whose add the move check (story 96) saw
// has landed: if he's off the roster now, he was dropped since and the
// usual drop handling applies. The newest such win, or null.
async function findLaterPendingWin(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  fpid: number,
  voided: { cycleId: Id<"faAuctionCycles">; closedAt: number },
): Promise<Doc<"faAuctionState"> | null> {
  const boards = await ctx.db
    .query("faAuctionState")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .collect();
  const later = boards
    .filter(
      (board) =>
        board.cycleId !== voided.cycleId &&
        board.resolvedWinnerTeamId !== undefined &&
        (board.resolvedAt ?? 0) > voided.closedAt,
    )
    .sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));
  if (later.length === 0) return null;
  const checks = await ctx.db
    .query("faAuctionMoveChecks")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .collect();
  return (
    later.find((board) => {
      const check = checks.find((row) => row.cycleId === board.cycleId);
      return check?.addedAt === undefined;
    }) ?? null
  );
}

async function planVoidNextRun(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  fpid: number,
  voided: { cycleId: Id<"faAuctionCycles">; closedAt: number },
  now: number,
): Promise<VoidNextRun> {
  const rostered = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .first();
  if (rostered) {
    const team = await ctx.db.get(rostered.teamId);
    return { kind: "rostered", teamName: team?.name ?? null };
  }
  const wonSince = await findLaterPendingWin(ctx, seasonId, fpid, voided);
  if (wonSince?.resolvedWinnerTeamId !== undefined) {
    const team = await ctx.db.get(wonSince.resolvedWinnerTeamId);
    return {
      kind: "wonSince",
      teamName: team?.name ?? null,
      runClosedAt: wonSince.resolvedAt ?? 0,
    };
  }
  const open = await findOpenRunFor(ctx, seasonId, fpid);
  if (open) return { kind: "alreadyInRun", cycleId: open._id, closesAt: open.closesAt };
  const plan = await planNextRun(ctx, seasonId, now);
  if (!plan) return { kind: "none" };
  return { kind: "nextRun", type: plan.type, runDate: plan.runDate, closesAt: plan.runAt };
}

export interface VoidAwardPreview {
  playerName: string;
  teamId: Id<"seasonTeams">;
  teamName: string;
  price: number;
  provider: string | null;
  faabEffect: VoidFaabEffect;
  remainingBefore: number;
  remainingAfter: number;
  // The move the win used, public once the run closed.
  dropPlayerName: string | null;
  usedOpenSpot: boolean;
  // Whether the platform already shows the win's add (story 96's move
  // check) - the commissioner undoes it there. Null with no move check.
  addedOnPlatform: boolean | null;
  // The win sent the team to the bottom of the waiver order; voiding
  // doesn't move it back.
  wonOnWaiver: boolean;
  nextRun: VoidNextRun;
}

// Commissioner-only: what voiding a win will do, for the review step. Null
// when there's no win to void there.
export const previewVoidAward = query({
  args: {
    seasonId: v.id("seasons"),
    cycleId: v.id("faAuctionCycles"),
    fpid: v.number(),
  },
  handler: async (ctx, args): Promise<VoidAwardPreview | null> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    // Null rather than an error once there's no win to void (say it was
    // just voided), so an open review doesn't break the page.
    let win: Awaited<ReturnType<typeof loadWin>>;
    try {
      win = await loadWin(ctx, args.seasonId, args.cycleId, args.fpid);
    } catch {
      return null;
    }
    const { cycle, state, teamId, award, entries } = win;
    const team = await ctx.db.get(teamId);
    if (!team) throw new Error("Team not found.");
    const mode = await readFaabMode(ctx, args.seasonId);
    const effect = voidFaabEffect(award);
    const check = await findMoveCheck(ctx, args.seasonId, args.cycleId, args.fpid);

    return {
      playerName: await playerName(ctx, args.fpid),
      teamId,
      teamName: team.name,
      price: state.resolvedPrice ?? 0,
      provider: providerName(season),
      faabEffect: effect,
      remainingBefore: remainingFrom(season, team, mode, entries),
      remainingAfter: remainingFrom(season, team, mode, entriesAfterVoid(entries, award, effect)),
      dropPlayerName:
        state.resolvedDropFpid !== undefined
          ? await playerName(ctx, state.resolvedDropFpid)
          : null,
      usedOpenSpot: state.resolvedOpenSpot ?? false,
      addedOnPlatform: check ? check.addedAt !== undefined : null,
      wonOnWaiver: state.resolvedOnWaiver ?? false,
      nextRun: await planVoidNextRun(
        ctx,
        args.seasonId,
        args.fpid,
        { cycleId: cycle._id, closedAt: state.resolvedAt ?? cycle.closesAt },
        Date.now(),
      ),
    };
  },
});

async function findMoveCheck(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  cycleId: Id<"faAuctionCycles">,
  fpid: number,
): Promise<Doc<"faAuctionMoveChecks"> | null> {
  const checks = await ctx.db
    .query("faAuctionMoveChecks")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .collect();
  return checks.find((check) => check.cycleId === cycleId) ?? null;
}

async function requireUserId(ctx: MutationCtx): Promise<Id<"users">> {
  const userId = await getCurrentUserId(ctx);
  if (!userId) throw new Error("You must be signed in.");
  return userId;
}

// Commissioner-only: voids one win, after the review step. expectedTeamId
// is the team the review showed - if the result changed since, nothing is
// saved. Writes the ledger reversal, closes the win's move check (there's
// no move to make now), puts the player into the next run and records the
// correction.
export const voidAward = mutation({
  args: {
    seasonId: v.id("seasons"),
    cycleId: v.id("faAuctionCycles"),
    fpid: v.number(),
    expectedTeamId: v.id("seasonTeams"),
    note: v.string(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const userId = await requireUserId(ctx);
    const note = validateCorrectionNote(args.note);
    const { cycle, state, teamId, award } = await loadWin(
      ctx,
      args.seasonId,
      args.cycleId,
      args.fpid,
    );
    if (teamId !== args.expectedTeamId) {
      throw new Error("This result changed since you reviewed it. Review it again.");
    }
    const now = Date.now();

    // Reverse the award (lib/faabLedger.ts) - the ledger keeps both rows.
    const effect = voidFaabEffect(award);
    let ledgerEntryId: Id<"faAuctionLedger"> | undefined;
    if (award) {
      if (effect === "pendingOnPlatform") {
        await ctx.db.patch(award._id, { platformStatus: "voided" });
      }
      ledgerEntryId = await ctx.db.insert("faAuctionLedger", {
        seasonId: args.seasonId,
        teamId,
        kind: "awardVoid",
        // 0 - amount, so a $0 win's void isn't stored as -0.
        amount: 0 - award.amount,
        createdAt: now,
        fpid: args.fpid,
        cycleId: args.cycleId,
        ...(award.cycleType ? { cycleType: award.cycleType } : {}),
        ...(effect === "chargedOnPlatform" ? { platformStatus: "pending" as const } : {}),
        note,
        createdByUserId: userId,
        reversesEntryId: award._id,
      });
    }

    // The result: no winner now, never the runner-up.
    await ctx.db.patch(state._id, {
      resolvedWinnerTeamId: undefined,
      resolvedVoidedTeamId: teamId,
      resolvedVoidedAt: now,
    });

    // Story 96: no move to make on the platform any more.
    const check = await findMoveCheck(ctx, args.seasonId, args.cycleId, args.fpid);
    if (check && check.status !== "closed") {
      await ctx.db.patch(check._id, { status: "closed", doneAt: now, problems: [] });
    }

    // The player goes into the next run - unless he's on a platform roster
    // now, another team has won him since (story 238), or an open run
    // already has him.
    const next = await planVoidNextRun(
      ctx,
      args.seasonId,
      args.fpid,
      { cycleId: cycle._id, closedAt: state.resolvedAt ?? cycle.closesAt },
      now,
    );
    let moved: { cycleId: Id<"faAuctionCycles">; runDate: string } | null = null;
    if (next.kind === "nextRun") {
      moved = await nextRunForMovedPlayers(ctx, args.seasonId, now);
      if (moved) {
        await ctx.db.insert("faAuctionFpidCycles", {
          seasonId: args.seasonId,
          fpid: args.fpid,
          cycleId: moved.cycleId,
          carriedOver: true,
        });
      }
    }

    await ctx.db.insert("faAuctionCorrections", {
      seasonId: args.seasonId,
      cycleId: args.cycleId,
      kind: "voidAward",
      teamId,
      fpid: args.fpid,
      amount: state.resolvedPrice ?? 0,
      note,
      ...(ledgerEntryId ? { ledgerEntryId } : {}),
      ...(moved ? { movedToCycleId: moved.cycleId, movedToRunDate: moved.runDate } : {}),
      createdByUserId: userId,
      createdAt: now,
    });

    // An open spot or a drop the win held is the team's again: its bids in
    // open runs get their drops re-checked.
    await revalidateTeamsDrops(ctx, season, [teamId], now);
  },
});

// Every correction the viewer may see this season, oldest first - for the
// commissioner report (stories 94/95). The Results tab gets each run's
// from cycles.ts's listRunReports instead.
export const listCorrections = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<CorrectionRow[]> => {
    const viewer = await requireSeasonParticipant(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    return await listVisibleCorrections(ctx, args.seasonId, viewer, teams);
  },
});
