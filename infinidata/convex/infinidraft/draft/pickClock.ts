import { v } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  requireDraftOwner,
  requireDraftStarted,
  requireRealDraft,
} from "../../lib/access";
import { resolveDraftType } from "../../draftType";
import { expandRosterSlots } from "../../lib/rosterSlots";
import {
  filledPositions,
  findNextOpenSlot,
  forfeitedPositions,
  loadSlotOverrides,
  slotKey,
  slotOwner,
} from "./pickSlots";
import {
  clearDraftAutopick,
  isTeamOnAutopick,
  putTeamOnAutopick,
} from "./autopick";
import {
  DEFAULT_PAUSE_END_MINUTE,
  DEFAULT_PAUSE_START_MINUTE,
  DEFAULT_PICK_SECONDS,
  PICK_GAP_MS,
  effectivePauseWindow,
  isInPickGap,
  isSlowDraft,
  nextPickClockTransition,
  pausePickClock as pauseClockState,
  resumePickClock as resumeClockState,
  retimePickClock,
  settlePickClock,
  startPickClock,
  validatePickClockSettings,
  type PickClockSettings,
  type PickClockState,
} from "./pickClockMath";

// Server-run pick clock for snake/linear drafts (story 458). The turn
// engine (pickSlots.ts's findNextOpenSlot, picks.ts's draftPick) decides
// who's on the clock; this file only adds time on top of it:
//
// - syncDraftClock runs at the end of every mutation that can move the
//   next open slot (it's called from status.ts's syncDraftStatus, which
//   every pick write already ends with). A new slot starts a fresh clock;
//   the same slot leaves the running clock alone.
// - Each clock has exactly one scheduled job, at its next transition
//   (expiry, or the start/end of the overnight pause). advancePickClock
//   ignores a job whose generation no longer matches, so a pick, undo or
//   pause can never be followed by a stale expiry.
// - Drafts mirrored live from Sleeper or Yahoo don't run this clock - the
//   platform's own clock is the real one there.
//
// When time runs out the team goes on autopick (story 459, autopick.ts) -
// see onPickClockExpired below. A team on autopick gets a short clock
// (AUTOPICK_TURN_MS) instead of the full one, so its turn still shows on
// the board, pauses with the draft, and ends in an autopick.

type ClockRow = Doc<"draftClocks">;

// How long a team on autopick stays on the clock before the autopick
// lands - after the few seconds' gap every pick gets, so the room sees
// whose turn it was.
export const AUTOPICK_TURN_MS = 3_000;

export const DEFAULT_PICK_CLOCK_SETTINGS: PickClockSettings = {
  enabled: false,
  pickSeconds: DEFAULT_PICK_SECONDS,
  overnightPause: false,
  pauseStartMinute: DEFAULT_PAUSE_START_MINUTE,
  pauseEndMinute: DEFAULT_PAUSE_END_MINUTE,
};

function enabledSettings(draft: Doc<"drafts">): PickClockSettings | null {
  return draft.pickClock?.enabled ? draft.pickClock : null;
}

async function loadClock(
  ctx: QueryCtx,
  draftId: Id<"drafts">,
): Promise<ClockRow | null> {
  return await ctx.db
    .query("draftClocks")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .unique();
}

interface ClockTarget {
  settings: PickClockSettings;
  turnKey: string;
  // Who picks in that slot (after trades); null only if the draft order
  // can't place it.
  teamId: Id<"seasonTeams"> | null;
}

// The slot a clock should be timing right now, or null when no clock
// should run at all: clock off, draft not live, an auction, a live-synced
// draft, no draft order, or every slot already filled.
async function resolveClockTarget(
  ctx: QueryCtx,
  draft: Doc<"drafts">,
): Promise<ClockTarget | null> {
  const settings = enabledSettings(draft);
  if (!settings) return null;
  if (draft.startedAt === undefined || draft.status !== "in_progress") {
    return null;
  }
  if (draft.sleeperSyncEnabled || draft.yahooSyncEnabled) return null;
  const draftOrder = draft.draftOrder;
  if (!draftOrder || draftOrder.length === 0) return null;
  const season = await ctx.db.get(draft.seasonId);
  if (!season) return null;
  const mode = resolveDraftType(season, draft);
  if (mode === "auction") return null;

  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
    .collect();
  const forfeited = await forfeitedPositions(
    ctx,
    draft._id,
    draftOrder,
    mode,
    draft.reversalRounds ?? [],
  );
  // Same resolution draftPick and getSnakeBoardPublic use, so the clock is
  // always timing the slot the board shows as on the clock.
  const next = findNextOpenSlot(
    draftOrder.length,
    filledPositions(picks),
    forfeited,
  );
  if (next.round > expandRosterSlots(season.rosterSlots).length) return null;
  const overrides = await loadSlotOverrides(ctx, draft._id);
  const teamId = slotOwner(
    draftOrder,
    mode,
    draft.reversalRounds ?? [],
    overrides,
    next.round,
    next.pickInRound,
  );
  return { settings, turnKey: slotKey(next.round, next.pickInRound), teamId };
}

async function cancelScheduledJob(
  ctx: MutationCtx,
  jobId: Id<"_scheduled_functions"> | undefined,
) {
  if (!jobId) return;
  const job = await ctx.db.system.get(jobId);
  if (job && job.state.kind === "pending") {
    await ctx.scheduler.cancel(jobId);
  }
}

async function clearClock(ctx: MutationCtx, clock: ClockRow) {
  await cancelScheduledJob(ctx, clock.scheduledJobId);
  await ctx.db.delete(clock._id);
}

// For deleting a draft outright (league deletion).
export async function deleteDraftClock(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const clock = await loadClock(ctx, draftId);
  if (clock) await clearClock(ctx, clock);
  await clearDraftAutopick(ctx, draftId);
}

// Saves a new state, replacing the clock's one scheduled job with one at
// the new state's next transition (if any).
async function writeClock(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  existing: ClockRow | null,
  next: {
    turnKey: string;
    pickMs: number;
    state: PickClockState;
    autopick: boolean;
  },
  settings: PickClockSettings,
  now: number,
) {
  if (existing) await cancelScheduledJob(ctx, existing.scheduledJobId);
  const generation = (existing?.generation ?? 0) + 1;
  const transitionAt = nextPickClockTransition(
    next.state,
    effectivePauseWindow(settings),
  );
  const scheduledJobId =
    transitionAt === null
      ? undefined
      : await ctx.scheduler.runAt(
          transitionAt,
          internal.infinidraft.draft.pickClock.advancePickClock,
          { draftId, generation },
        );
  const fields = {
    turnKey: next.turnKey,
    pickMs: next.pickMs,
    generation,
    state: next.state,
    autopick: next.autopick,
    updatedAt: now,
  };
  if (existing) {
    // undefined clears the field when nothing is due (paused or expired).
    await ctx.db.patch(existing._id, {
      ...fields,
      nextTransitionAt: transitionAt ?? undefined,
      scheduledJobId,
    });
  } else {
    await ctx.db.insert("draftClocks", {
      draftId,
      ...fields,
      ...(transitionAt !== null ? { nextTransitionAt: transitionAt } : {}),
      ...(scheduledJobId ? { scheduledJobId } : {}),
    });
  }
}

// "round:pickInRound" in draft order, for telling a pick (forward) from an
// undo or correction (back).
function slotOrder(turnKey: string): number {
  const [round, pickInRound] = turnKey.split(":").map(Number);
  return (round ?? 0) * 10_000 + (pickInRound ?? 0);
}

async function startTurn(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  existing: ClockRow | null,
  target: ClockTarget,
  now: number,
  // Override for when the clock starts (refreshAutopickTurn keeps a gap
  // already under way).
  startOverride?: number,
) {
  const autopick = target.teamId
    ? await isTeamOnAutopick(ctx, draftId, target.teamId)
    : false;
  const pickMs = autopick ? AUTOPICK_TURN_MS : target.settings.pickSeconds * 1000;
  // After a pick (the on-the-clock slot moved forward), the next team's
  // clock starts PICK_GAP_MS later so the "just drafted" flash has its
  // moment. The draft starting, an undo or a correction starts right away.
  const afterPick =
    existing !== null && slotOrder(target.turnKey) > slotOrder(existing.turnKey);
  const startAt = startOverride ?? (afterPick ? now + PICK_GAP_MS : now);
  // A commissioner pause is a break for the whole draft, not just one pick:
  // if the host enters a pick while it's on, the next team starts paused
  // with its full time.
  const state: PickClockState =
    existing?.state.status === "paused" &&
    existing.state.reason === "commissioner"
      ? { status: "paused", reason: "commissioner", remainingMs: pickMs }
      : startPickClock(startAt, pickMs, effectivePauseWindow(target.settings));
  await writeClock(
    ctx,
    draftId,
    existing,
    { turnKey: target.turnKey, pickMs, state, autopick },
    target.settings,
    now,
  );
}

// Brings the clock in line with the draft. Cheap to call after anything
// that might have changed whose turn it is: when the on-the-clock slot is
// unchanged it only reads.
export async function syncDraftClock(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const draft = await ctx.db.get(draftId);
  const existing = await loadClock(ctx, draftId);
  const target = draft ? await resolveClockTarget(ctx, draft) : null;
  if (!target) {
    if (existing) await clearClock(ctx, existing);
    return;
  }
  if (existing && existing.turnKey === target.turnKey) return;
  await startTurn(ctx, draftId, existing, target, Date.now());
}

// Starts the clock over for whoever is on it now, even when the slot on the
// clock hasn't changed: after the draft order changes post-start (story
// 473), the same slot can belong to a different team, which gets a full
// clock rather than the previous team's leftover time.
export async function restartDraftClock(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const existing = await loadClock(ctx, draftId);
  if (existing) await clearClock(ctx, existing);
  await syncDraftClock(ctx, draftId);
}

// No pick during the few seconds after the previous one, before the next
// team's clock starts (Drew's call - easy to drop if picks should be open
// right away). Only applies while a pick clock is on. Called by draftPick.
export async function assertPickOpen(
  ctx: QueryCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const clock = await loadClock(ctx, draftId);
  if (clock && isInPickGap(clock.state, Date.now())) {
    throw new Error("The next pick opens in a few seconds.");
  }
}

// Runs once per expired turn, inside the same transaction that marks the
// clock expired: the team goes on autopick (if it wasn't already), and the
// autopick itself is scheduled as its own transaction (story 459). Kept
// separate so nothing the autopick does can undo the expiry: if it ever
// failed, the clock would still read "Time's up" and the host could pick.
// The pick moves the turn on, which starts the next team's clock.
async function onPickClockExpired(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  turnKey: string,
  teamId: Id<"seasonTeams"> | null,
): Promise<void> {
  if (teamId) await putTeamOnAutopick(ctx, draftId, teamId, "missed");
  await scheduleAutopick(ctx, draftId, turnKey);
}

async function scheduleAutopick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  turnKey: string,
): Promise<void> {
  await ctx.scheduler.runAfter(
    0,
    internal.infinidraft.draft.autopick.autopickExpiredTurn,
    { draftId, turnKey },
  );
}

// After a team's autopick is turned on or off: if that team is on the
// clock, restart its turn with the clock that now fits it (short for
// autopick, full otherwise). If its time had already run out, turning
// autopick on picks right away.
export async function refreshAutopickTurn(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const draft = await ctx.db.get(draftId);
  const clock = await loadClock(ctx, draftId);
  const target = draft ? await resolveClockTarget(ctx, draft) : null;
  if (!clock || !target) return;
  if (target.turnKey !== clock.turnKey) {
    await syncDraftClock(ctx, draftId);
    return;
  }
  const autopick = target.teamId
    ? await isTeamOnAutopick(ctx, draftId, target.teamId)
    : false;
  if ((clock.autopick ?? false) === autopick) return;
  if (clock.state.status === "expired" && autopick) {
    await scheduleAutopick(ctx, draftId, clock.turnKey);
    return;
  }
  // Still in the few seconds after the last pick: keep that gap, so the
  // "just drafted" moment isn't cut short and picks don't open early.
  const now = Date.now();
  const startAt =
    clock.state.status === "running" && clock.state.runningSince > now
      ? clock.state.runningSince
      : now;
  await startTurn(ctx, draftId, clock, target, now, startAt);
}

export const advancePickClock = internalMutation({
  args: { draftId: v.id("drafts"), generation: v.number() },
  handler: async (ctx, args) => {
    const clock = await loadClock(ctx, args.draftId);
    if (!clock || clock.generation !== args.generation) return null;
    const draft = await ctx.db.get(args.draftId);
    const target = draft ? await resolveClockTarget(ctx, draft) : null;
    if (!draft || !target) {
      await clearClock(ctx, clock);
      return null;
    }
    // Self-healing: if some write moved the turn without syncing the clock,
    // time the new turn instead of expiring the old one.
    if (target.turnKey !== clock.turnKey) {
      await startTurn(ctx, args.draftId, clock, target, Date.now());
      return null;
    }
    // A job never runs early in practice; the max just guarantees the
    // transition it was scheduled for is applied even under clock skew.
    const now = Math.max(Date.now(), clock.nextTransitionAt ?? 0);
    const state = settlePickClock(
      clock.state,
      now,
      effectivePauseWindow(target.settings),
    );
    const justExpired =
      state.status === "expired" && clock.state.status !== "expired";
    await writeClock(
      ctx,
      args.draftId,
      clock,
      {
        turnKey: clock.turnKey,
        pickMs: clock.pickMs,
        state,
        autopick: clock.autopick ?? false,
      },
      target.settings,
      Date.now(),
    );
    if (justExpired) {
      await onPickClockExpired(ctx, args.draftId, clock.turnKey, target.teamId);
    }
    return null;
  },
});

// The commissioner's manual pause and resume, any time mid-draft.
export const pausePickClock = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const clock = await loadClock(ctx, draft._id);
    const settings = enabledSettings(draft);
    if (!clock || !settings) throw new Error("The pick clock isn't running.");
    const now = Date.now();
    const state = pauseClockState(
      clock.state,
      now,
      effectivePauseWindow(settings),
    );
    await writeClock(
      ctx,
      draft._id,
      clock,
      {
        turnKey: clock.turnKey,
        pickMs: clock.pickMs,
        state,
        autopick: clock.autopick ?? false,
      },
      settings,
      now,
    );
    return null;
  },
});

export const resumePickClock = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftStarted(ctx, args.seasonId);
    const clock = await loadClock(ctx, draft._id);
    const settings = enabledSettings(draft);
    if (!clock || !settings) throw new Error("The pick clock isn't running.");
    const now = Date.now();
    const state = resumeClockState(
      clock.state,
      now,
      effectivePauseWindow(settings),
    );
    await writeClock(
      ctx,
      draft._id,
      clock,
      {
        turnKey: clock.turnKey,
        pickMs: clock.pickMs,
        state,
        autopick: clock.autopick ?? false,
      },
      settings,
      now,
    );
    return null;
  },
});

const pickClockSettingsArgs = {
  enabled: v.boolean(),
  pickSeconds: v.number(),
  overnightPause: v.boolean(),
  pauseStartMinute: v.number(),
  pauseEndMinute: v.number(),
};

// Any time, before or during the draft (Drew: the commissioner can change
// settings after the draft starts). Mid-draft, a change applies to the pick
// on the clock right away - see retimePickClock for how its time left is
// worked out. Turning the clock off clears it; turning it on mid-draft
// starts a full clock for the team on the clock.
export const setPickClock = mutation({
  args: { seasonId: v.id("seasons"), ...pickClockSettingsArgs },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    const settings: PickClockSettings = {
      enabled: args.enabled,
      pickSeconds: args.pickSeconds,
      overnightPause: args.overnightPause,
      pauseStartMinute: args.pauseStartMinute,
      pauseEndMinute: args.pauseEndMinute,
    };
    const error = validatePickClockSettings(settings);
    if (error) throw new Error(error);
    const previous = enabledSettings(draft);
    await ctx.db.patch(draft._id, { pickClock: settings });
    // Autopick only runs on the clock, so turning the clock off takes every
    // team off autopick too - otherwise they'd come back on 3-second turns
    // whenever the clock did, with nothing showing it meanwhile.
    if (!settings.enabled) await clearDraftAutopick(ctx, draft._id);

    const clock = await loadClock(ctx, draft._id);
    if (clock && previous && settings.enabled) {
      const target = await resolveClockTarget(ctx, {
        ...draft,
        pickClock: settings,
      });
      if (target && target.turnKey === clock.turnKey) {
        const now = Date.now();
        // A team on autopick keeps its short turn; only a full clock
        // follows the new length.
        const pickMs = clock.autopick
          ? clock.pickMs
          : settings.pickSeconds * 1000;
        const state = retimePickClock(
          clock.state,
          now,
          clock.pickMs,
          pickMs,
          effectivePauseWindow(previous),
          effectivePauseWindow(settings),
        );
        await writeClock(
          ctx,
          draft._id,
          clock,
          {
            turnKey: clock.turnKey,
            pickMs,
            state,
            autopick: clock.autopick ?? false,
          },
          settings,
          now,
        );
        // Time ran out before its job got to it: the save just cancelled
        // that job, so run the expiry hook here instead.
        if (state.status === "expired" && clock.state.status !== "expired") {
          await onPickClockExpired(ctx, draft._id, clock.turnKey, target.teamId);
        }
        return null;
      }
    }
    await syncDraftClock(ctx, draft._id);
    return null;
  },
});

// Lets clients count down against the server's clock instead of the
// device's: the client measures the round trip and keeps the offset.
// A mutation, not a query, because queries are cached and mustn't read
// the wall clock.
export const getServerTime = mutation({
  args: {},
  handler: async () => Date.now(),
});

function liveClock(draft: Doc<"drafts">, clock: ClockRow | null) {
  const settings = enabledSettings(draft);
  if (!settings || !clock) return null;
  const window = effectivePauseWindow(settings);
  return {
    turnKey: clock.turnKey,
    pickMs: clock.pickMs,
    isSlowDraft: isSlowDraft(settings.pickSeconds),
    autopick: clock.autopick ?? false,
    overnightPause: window,
    state: clock.state,
  };
}

// Settings (for the settings panel) plus the live clock.
export const getPickClock = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    const clock = await loadClock(ctx, draft._id);
    return {
      settings: draft.pickClock ?? DEFAULT_PICK_CLOCK_SETTINGS,
      live: liveClock(draft, clock),
    };
  },
});

// The live clock only, for the public TV board (no owner check, same as
// getSnakeBoardPublic).
export const getPickClockPublic = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const draft = await requireRealDraft(ctx, args.seasonId);
    const clock = await loadClock(ctx, draft._id);
    return liveClock(draft, clock);
  },
});
