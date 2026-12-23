import { v } from "convex/values";
import { internalMutation, mutation } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { requireDraftNotStarted, requireDraftOwner } from "../../lib/access";
import { syncDraftStatus } from "./status";
import { clearDraftAutopick } from "./autopick";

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
