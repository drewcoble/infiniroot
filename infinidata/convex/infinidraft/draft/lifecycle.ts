import { v } from "convex/values";
import { internalMutation, mutation, query } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { requireDraftNotStarted, requireDraftOwner } from "../../lib/access";
import { syncDraftStatus } from "./status";
import { clearDraftAutopick } from "./autopick";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { listTouchedSlots } from "./pickSlots";

// Story 490: there's no Start Draft button. A draft starts at whichever
// comes first:
// - its set start time (setDraftStartTime schedules startScheduledDraft), or
// - the first non-keeper pick (nominate for an auction, draftPick for
//   snake/linear - both go through requireDraftOwnerAndStart).
// Live-synced Sleeper/Yahoo drafts also start when the platform does
// (startDraftForSyncInternal). Keepers never start a draft.
//
// startedAt locks the start time and turns on the pick clock and autopick;
// most league settings stay editable after it (story 491).

type StartedBy = NonNullable<Doc<"drafts">["startedBy"]>;

// A draft mirrored live from Sleeper or Yahoo starts only when the
// platform's draft does: the pollers refresh league settings from the
// platform right before that start (sleeper/draftSync.ts,
// yahoo/draftSync.ts), and an earlier start would skip that and lock
// stale settings.
function isLiveSynced(draft: Doc<"drafts">): boolean {
  return !!(draft.sleeperSyncEnabled || draft.yahooSyncEnabled);
}

async function cancelScheduledStartJob(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
): Promise<void> {
  if (draft.scheduledStartJobId === undefined) return;
  const job = await ctx.db.system.get(draft.scheduledStartJobId);
  if (job && job.state.kind === "pending") {
    await ctx.scheduler.cancel(draft.scheduledStartJobId);
  }
}

// Starts the draft now. A no-op for a draft that's already started. Keeps
// scheduledStartAt as the record of when it was planned, but cancels any
// pending scheduled-start job so it can't fire later.
export async function startDraftNow(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  startedBy: StartedBy,
): Promise<Doc<"drafts">> {
  if (draft.startedAt !== undefined) return draft;
  await cancelScheduledStartJob(ctx, draft);
  await ctx.db.patch(draft._id, {
    startedAt: Date.now(),
    startedBy,
    scheduledStartJobId: undefined,
  });
  await syncDraftStatus(ctx, draft._id);
  return (await ctx.db.get(draft._id))!;
}

// For the mutations that make the first real pick (auction nominate,
// snake/linear draftPick): owner check, then start the draft if it hasn't
// started yet. Returns the draft as it stands after starting.
export async function requireDraftOwnerAndStart(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<{ season: Doc<"seasons">; draft: Doc<"drafts"> }> {
  const { season, draft } = await requireDraftOwner(ctx, seasonId);
  if (draft.status === "complete") {
    throw new Error("This draft is already complete.");
  }
  if (draft.startedAt === undefined && isLiveSynced(draft)) {
    throw new Error(
      "This draft follows your league's live draft and starts when that one does.",
    );
  }
  return { season, draft: await startDraftNow(ctx, draft, "first_pick") };
}

// A draft that started on its first real pick goes back to not started
// when that pick (or nomination) is taken back and no real pick or
// nomination is left, so an undo of a mistaken first pick unlocks the
// settings again. Drafts started by their set time or by the platform stay
// started. If the set time is still ahead, the scheduled start is put
// back; if it has already passed, the draft would have started by then
// anyway, so it stays started as a scheduled start. Call before
// syncDraftStatus.
export async function revertFirstPickStartIfEmpty(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const draft = await ctx.db.get(draftId);
  if (
    !draft ||
    draft.startedAt === undefined ||
    draft.startedBy !== "first_pick"
  ) {
    return;
  }
  // isKeeper is optional (absent means a real pick), so this can't use
  // by_draft_keeper's eq(false). Runs only on an undo or removal.
  const realPick = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draftId))
    .filter((q) => q.neq(q.field("isKeeper"), true))
    .first();
  if (realPick) return;
  const nomination = await ctx.db
    .query("draftNominations")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .first();
  if (nomination) return;

  const now = Date.now();
  if (draft.scheduledStartAt !== undefined && draft.scheduledStartAt <= now) {
    await ctx.db.patch(draftId, {
      startedAt: draft.scheduledStartAt,
      startedBy: "scheduled",
    });
    return;
  }
  const jobId =
    draft.scheduledStartAt !== undefined
      ? await ctx.scheduler.runAt(
          draft.scheduledStartAt,
          internal.infinidraft.draft.lifecycle.startScheduledDraft,
          { draftId, startAt: draft.scheduledStartAt },
        )
      : undefined;
  await ctx.db.patch(draftId, {
    startedAt: undefined,
    startedBy: undefined,
    scheduledStartJobId: jobId,
  });
  // Nobody stays on autopick from a draft that hasn't started (story 459).
  await clearDraftAutopick(ctx, draftId);
}

// Sets or clears the draft's start time (setup and Options). Only before
// the draft starts. A new time replaces the old scheduled start; null
// cancels it, leaving the first real pick as the only start.
export const setDraftStartTime = mutation({
  args: {
    seasonId: v.id("seasons"),
    startAt: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftNotStarted(ctx, args.seasonId);
    if (args.startAt !== null && isLiveSynced(draft)) {
      throw new Error(
        "This draft follows your league's live draft and starts when that one does.",
      );
    }
    if (args.startAt !== null && args.startAt <= Date.now()) {
      throw new Error("Pick a start time in the future.");
    }
    await cancelScheduledStartJob(ctx, draft);
    if (args.startAt === null) {
      await ctx.db.patch(draft._id, {
        scheduledStartAt: undefined,
        scheduledStartJobId: undefined,
      });
      return null;
    }
    const jobId = await ctx.scheduler.runAt(
      args.startAt,
      internal.infinidraft.draft.lifecycle.startScheduledDraft,
      { draftId: draft._id, startAt: args.startAt },
    );
    await ctx.db.patch(draft._id, {
      scheduledStartAt: args.startAt,
      scheduledStartJobId: jobId,
    });
    return null;
  },
});

// The scheduled job behind setDraftStartTime. Only starts the draft if it
// still hasn't started and its start time is still the one this job was
// scheduled for (a changed time cancels the old job, but this guard makes
// a stale job harmless either way).
export const startScheduledDraft = internalMutation({
  args: { draftId: v.id("drafts"), startAt: v.number() },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get(args.draftId);
    if (
      !draft ||
      draft.startedAt !== undefined ||
      draft.status === "complete" ||
      draft.scheduledStartAt !== args.startAt ||
      isLiveSynced(draft)
    ) {
      return null;
    }
    await startDraftNow(ctx, draft, "scheduled");
    return null;
  },
});

// System-triggered start for live-synced drafts - no requireDraftOwner
// check, since this is only ever called by convex/sleeper/draftSync.ts's
// and convex/infinidraft/yahoo/draftSync.ts's scheduled pollers (which
// already verified ownership once, at link time), never directly by a
// client. Flips the draft into "started" when the platform's draft begins.
// A no-op if the draft is already started (the poller may call this more
// than once near the start window).
export const startDraftForSyncInternal = internalMutation({
  args: { draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get(args.draftId);
    if (!draft) return null;
    await startDraftNow(ctx, draft, "platform");
    return null;
  },
});

// Story 492: the commissioner ends the draft with spots still empty (the
// league's real draft is over, or the bench count here was off). Ending
// marks it complete, which stops the pick clock and autopick (both only
// run while status is "in_progress") and builds the report card from the
// picks made. A player on the auction block is taken off it, and the
// nominating team gets its turn back for a reopen. Reopen undoes it.
export const endDraft = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    if (draft.startedAt === undefined) {
      throw new Error("The draft hasn't started yet.");
    }
    if (draft.status === "complete") {
      throw new Error("This draft is already complete.");
    }
    // A draft mirrored live from Sleeper or Yahoo keeps getting the
    // platform's picks, which would land after the report card was built.
    if (isLiveSynced(draft)) {
      throw new Error(
        "This draft follows your league's live draft. Turn off live sync in league settings to end it here.",
      );
    }
    // isKeeper is optional (absent means a real pick), so this can't use
    // by_draft_keeper's eq(false).
    const realPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .filter((q) => q.neq(q.field("isKeeper"), true))
      .first();
    if (!realPick) {
      throw new Error("No picks have been made yet, so there's nothing to grade.");
    }
    const nomination = await ctx.db
      .query("draftNominations")
      .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
      .first();
    if (nomination) {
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
    }
    const lastPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .order("desc")
      .first();
    await ctx.db.patch(draft._id, {
      endedAt: Date.now(),
      endedAtSequence: lastPick?.sequence ?? 0,
    });
    await syncDraftStatus(ctx, draft._id);
    return null;
  },
});

// Puts an ended draft back in progress, as long as no pick was added after
// it ended. The report card built at the end (its frozen numbers and AI
// recap) is cleared, so ending again builds a fresh one from the picks
// then. A draft whose roster filled up stays complete.
export const reopenDraft = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    if (draft.endedAt === undefined) {
      throw new Error("This draft wasn't ended early, so there's nothing to reopen.");
    }
    const endedAtSequence = draft.endedAtSequence ?? 0;
    const laterPick = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) =>
        q.eq("draftId", draft._id).gt("sequence", endedAtSequence),
      )
      .first();
    if (laterPick) {
      throw new Error("A pick was added after the draft ended, so it can't reopen.");
    }
    await ctx.db.patch(draft._id, { endedAt: undefined, endedAtSequence: undefined });
    await syncDraftStatus(ctx, draft._id);
    // A roster that filled up meanwhile (say the bench shrank) keeps the
    // draft complete, and its report card stands.
    const after = await ctx.db.get(draft._id);
    if (after?.status === "complete") return null;
    const snapshots = await ctx.db
      .query("draftReportCardSnapshots")
      .withIndex("by_draft_week_scoring", (q) => q.eq("draftId", draft._id))
      .collect();
    for (const row of snapshots) await ctx.db.delete(row._id);
    const summaries = await ctx.db
      .query("draftReportSummaries")
      .withIndex("by_draft_week_scoring", (q) => q.eq("draftId", draft._id))
      .collect();
    for (const row of summaries) await ctx.db.delete(row._id);
    return null;
  },
});

// What the End draft confirm shows: spots filled out of the total, and how
// many teams still have an empty spot. Read while the confirm is open, and
// for an ended draft's Reopen row.
export const getEndDraftPreview = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { season, draft } = await requireDraftOwner(ctx, args.seasonId);
    const rosterSize = expandRosterSlots(season.rosterSlots).length;
    const picks = await ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
      .collect();
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    const forfeitedByTeam = new Map<string, number>();
    for (const row of await listTouchedSlots(ctx, draft._id)) {
      if (row.currentTeamId === null) {
        const key = row.originalTeamId as string;
        forfeitedByTeam.set(key, (forfeitedByTeam.get(key) ?? 0) + 1);
      }
    }
    const picksByTeam = new Map<string, number>();
    for (const pick of picks) {
      const key = pick.teamId as string;
      picksByTeam.set(key, (picksByTeam.get(key) ?? 0) + 1);
    }
    // Same total the "complete" check uses (rosterSlots x teamCount, less
    // forfeited slots).
    const forfeitedTotal = [...forfeitedByTeam.values()].reduce((sum, n) => sum + n, 0);
    const total = Math.max(0, rosterSize * season.teamCount - forfeitedTotal);
    let teamsWithEmptySpots = 0;
    for (const team of teams) {
      const needed = Math.max(0, rosterSize - (forfeitedByTeam.get(team._id) ?? 0));
      if ((picksByTeam.get(team._id) ?? 0) < needed) teamsWithEmptySpots++;
    }
    const filled = Math.min(picks.length, total);
    return { filled, total, empty: total - filled, teamsWithEmptySpots };
  },
});
