import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";

/**
 * Story 458: the server-run pick clock for snake/linear drafts - started
 * by the draft and by every pick, expired by one scheduled job, never
 * fired twice after a pick, undo or pause, and stopped for live-synced
 * drafts, completed drafts and drafts with the clock off.
 */

const HOUR = 60 * 60 * 1000;
// Eastern wall-clock time as UTC ms in January (EST, UTC-5).
const est = (d: number, h: number, mi = 0) => Date.UTC(2027, 0, d, h + 5, mi);

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

interface ClockSettings {
  enabled: boolean;
  pickSeconds: number;
  overnightPause: boolean;
  pauseStartMinute: number;
  pauseEndMinute: number;
}

const NORMAL: ClockSettings = {
  enabled: true,
  pickSeconds: 90,
  overnightPause: false,
  pauseStartMinute: 22 * 60,
  pauseEndMinute: 8 * 60,
};

interface Setup {
  t: T;
  owner: ReturnType<T["withIdentity"]>;
  seasonId: Id<"seasons">;
  draftId: Id<"drafts">;
  teams: Id<"seasonTeams">[];
}

// Three teams, two rounds (QB + RB), six players.
async function setup(
  clock: ClockSettings | null,
  draftExtras: Partial<Doc<"drafts">> = {},
): Promise<Setup> {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Clock league",
      createdAt: 0,
    });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 3,
      draftType: "snake",
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: {
        QB: 1,
        RB: 1,
        WR: 0,
        TE: 0,
        DST: 0,
        K: 0,
        FLEX: 0,
        SUPERFLEX: 0,
        BENCH: 0,
      },
      flexPositions: [],
      superflexPositions: [],
      createdAt: 0,
    });
    const teams: Id<"seasonTeams">[] = [];
    for (let i = 0; i < 3; i++) {
      teams.push(
        await ctx.db.insert("seasonTeams", {
          seasonId,
          name: `Team ${i + 1}`,
          isSelf: i === 0,
          order: i,
          createdAt: 0,
        }),
      );
    }
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "Draft",
      status: "pre_draft",
      draftOrder: teams,
      ...(clock ? { pickClock: clock } : {}),
      ...draftExtras,
      createdAt: 0,
    });
    await ctx.db.insert("draftNominationTurns", {
      draftId,
      currentTeamId: teams[0]!,
      direction: 1,
      updatedAt: 0,
    });
    for (let fpid = 1; fpid <= 6; fpid++) {
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position: fpid <= 3 ? "QB" : "RB",
        team: "KC",
        updatedAt: 0,
      });
    }
    return { userId, seasonId, draftId, teams };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  return { t, owner, ...ids };
}

async function clockRow(s: Setup) {
  return await s.t.run(async (ctx) =>
    ctx.db
      .query("draftClocks")
      .withIndex("by_draft", (q) => q.eq("draftId", s.draftId))
      .unique(),
  );
}

async function pendingJobs(s: Setup) {
  return await s.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) =>
        job.state.kind === "pending" &&
        job.name.includes("pickClock:advancePickClock"),
    ),
  );
}

// Moves fake time forward and runs whatever scheduled jobs came due.
async function advance(s: Setup, ms: number) {
  vi.advanceTimersByTime(ms);
  await s.t.finishInProgressScheduledFunctions();
}

const pick = (s: Setup, fpid: number, team: number) =>
  s.owner.mutation(api.infinidraft.draft.picks.draftPick, {
    seasonId: s.seasonId,
    fpid,
    teamId: s.teams[team]!,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(est(15, 19, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("normal clock", () => {
  it("starts when the draft starts and expires on the server", async () => {
    const s = await setup(NORMAL);
    expect(await clockRow(s)).toBeNull();
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    const clock = (await clockRow(s))!;
    // convex-test ticks fake time by a millisecond per call, so take the
    // start from the row and only check it's "now".
    const start = (clock.state as { runningSince: number }).runningSince;
    expect(Math.abs(start - Date.now())).toBeLessThanOrEqual(2);
    expect(clock).toMatchObject({
      turnKey: "1:1",
      pickMs: 90_000,
      state: { status: "running", runningSince: start, endsAt: start + 90_000 },
      nextTransitionAt: start + 90_000,
    });
    expect(await pendingJobs(s)).toHaveLength(1);

    await advance(s, 89_000);
    expect((await clockRow(s))!.state.status).toBe("running");
    await advance(s, 1_010);
    expect((await clockRow(s))!.state).toEqual({
      status: "expired",
      expiredAt: start + 90_000,
    });
    expect(await pendingJobs(s)).toHaveLength(0);
  });

  it("restarts for the next slot on a pick, and the old timer never fires", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    const first = (await clockRow(s))!;
    await advance(s, 60_000);
    await pick(s, 1, 0);
    const second = (await clockRow(s))!;
    expect(second.turnKey).toBe("1:2");
    expect(second.generation).toBe(first.generation + 1);
    // The next clock starts 5 seconds after the pick (the "just drafted"
    // gap) with the full 90 seconds.
    const running = second.state as { runningSince: number; endsAt: number };
    expect(Math.abs(running.runningSince - (Date.now() + 5_000))).toBeLessThanOrEqual(2);
    expect(running.endsAt - running.runningSince).toBe(90_000);
    expect(await pendingJobs(s)).toHaveLength(1);

    // A job left over from the first turn (say it was already running when
    // the pick landed) sees its generation is stale and does nothing.
    await s.t.mutation(internal.infinidraft.draft.pickClock.advancePickClock, {
      draftId: s.draftId,
      generation: first.generation,
    });
    expect(await clockRow(s)).toEqual(second);

    // Past where the first clock would have expired: nothing happens.
    await advance(s, 31_000);
    expect((await clockRow(s))!.state.status).toBe("running");
    await advance(s, 64_010);
    expect((await clockRow(s))!.state.status).toBe("expired");
  });

  it("holds the next pick until its clock starts, 5 seconds later", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await pick(s, 1, 0);
    await expect(pick(s, 2, 1)).rejects.toThrow(/opens in a few seconds/);
    await advance(s, 5_010);
    await pick(s, 2, 1);
    expect((await clockRow(s))!.turnKey).toBe("1:3");
  });

  it("doesn't hold picks when the clock is off", async () => {
    const s = await setup(null);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await pick(s, 1, 0);
    await pick(s, 2, 1);
  });

  it("gives the restored slot a fresh clock after an undo", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await pick(s, 1, 0);
    await advance(s, 80_000);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    const clock = (await clockRow(s))!;
    expect(clock.turnKey).toBe("1:1");
    expect(clock.state).toMatchObject({ endsAt: Date.now() + 90_000 });
    expect(await pendingJobs(s)).toHaveLength(1);
    await advance(s, 20_000);
    expect((await clockRow(s))!.state.status).toBe("running");
  });

  it("starts the next pick fresh after time ran out", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await advance(s, 90_000);
    expect((await clockRow(s))!.state.status).toBe("expired");
    await pick(s, 1, 0);
    expect((await clockRow(s))!).toMatchObject({
      turnKey: "1:2",
      state: { status: "running" },
    });
  });

  it("stops when the last pick completes the draft", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    // Snake: 1, 2, 3, then 3, 2, 1.
    const order = [0, 1, 2, 2, 1, 0];
    for (let i = 0; i < 6; i++) {
      await pick(s, i + 1, order[i]!);
      await advance(s, 5_010);
    }
    expect(await clockRow(s)).toBeNull();
    expect(await pendingJobs(s)).toHaveLength(0);
  });

  it("stops when the draft goes back to pre-draft", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.reopenPreDraft, {
      seasonId: s.seasonId,
    });
    expect(await clockRow(s)).toBeNull();
    expect(await pendingJobs(s)).toHaveLength(0);
  });
});

describe("clock off", () => {
  it("never creates a clock or a scheduled job", async () => {
    for (const settings of [null, { ...NORMAL, enabled: false }]) {
      const s = await setup(settings);
      await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
        seasonId: s.seasonId,
      });
      await pick(s, 1, 0);
      expect(await clockRow(s)).toBeNull();
      expect(await pendingJobs(s)).toHaveLength(0);
    }
  });

  it("doesn't run for a draft mirrored live from Sleeper", async () => {
    const s = await setup(NORMAL, { sleeperSyncEnabled: true });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    expect(await clockRow(s)).toBeNull();
    expect(await pendingJobs(s)).toHaveLength(0);
  });

  it("starts when the commissioner turns live sync off mid-draft", async () => {
    const s = await setup(NORMAL, { sleeperSyncEnabled: true });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await s.owner.mutation(api.sleeper.draftSync.disableLiveSync, {
      seasonId: s.seasonId,
    });
    expect((await clockRow(s))!).toMatchObject({
      turnKey: "1:1",
      state: { status: "running" },
    });
  });

  it("clears itself if live sync was switched on while it ran", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.draftId, { yahooSyncEnabled: true });
    });
    await advance(s, 90_000);
    expect(await clockRow(s)).toBeNull();
  });
});

describe("commissioner pause", () => {
  it("freezes the clock, cancels the timer and resumes with the time left", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await advance(s, 30_000);
    await s.owner.mutation(api.infinidraft.draft.pickClock.pausePickClock, {
      seasonId: s.seasonId,
    });
    expect((await clockRow(s))!.state).toEqual({
      status: "paused",
      reason: "commissioner",
      remainingMs: 60_000,
    });
    expect(await pendingJobs(s)).toHaveLength(0);

    await advance(s, 10 * 60_000);
    expect((await clockRow(s))!.state.status).toBe("paused");

    await s.owner.mutation(api.infinidraft.draft.pickClock.resumePickClock, {
      seasonId: s.seasonId,
    });
    const resumed = (await clockRow(s))!.state as {
      runningSince: number;
      endsAt: number;
    };
    expect(Math.abs(resumed.runningSince - Date.now())).toBeLessThanOrEqual(2);
    expect(resumed).toEqual({
      status: "running",
      runningSince: resumed.runningSince,
      endsAt: resumed.runningSince + 60_000,
    });
    await advance(s, 60_010);
    expect((await clockRow(s))!.state.status).toBe("expired");
  });

  it("keeps the draft paused when the host enters a pick during the pause", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await s.owner.mutation(api.infinidraft.draft.pickClock.pausePickClock, {
      seasonId: s.seasonId,
    });
    await pick(s, 1, 0);
    expect((await clockRow(s))!).toMatchObject({
      turnKey: "1:2",
      state: { status: "paused", reason: "commissioner", remainingMs: 90_000 },
    });
    expect(await pendingJobs(s)).toHaveLength(0);
  });

  it("can't pause a clock that isn't running", async () => {
    const s = await setup(null);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.pickClock.pausePickClock, {
        seasonId: s.seasonId,
      }),
    ).rejects.toThrow(/isn't running/);
  });
});

describe("slow draft overnight pause", () => {
  it("runs, pauses at 10 PM ET, resumes at 8 AM and expires on time", async () => {
    vi.setSystemTime(est(15, 21, 30));
    const s = await setup({
      ...NORMAL,
      pickSeconds: 8 * 60 * 60,
      overnightPause: true,
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    expect((await clockRow(s))!.nextTransitionAt).toBe(est(15, 22, 0));

    await advance(s, 30 * 60_000);
    expect((await clockRow(s))!).toMatchObject({
      state: {
        status: "paused",
        reason: "overnight",
        remainingMs: 7.5 * HOUR,
        resumesAt: est(16, 8, 0),
      },
      nextTransitionAt: est(16, 8, 0),
    });
    expect(await pendingJobs(s)).toHaveLength(1);

    await advance(s, 10 * HOUR);
    expect((await clockRow(s))!.state).toEqual({
      status: "running",
      runningSince: est(16, 8, 0),
      endsAt: est(16, 15, 30),
    });

    await advance(s, 7.5 * HOUR);
    expect((await clockRow(s))!.state).toEqual({
      status: "expired",
      expiredAt: est(16, 15, 30),
    });
  });

  it("holds a pick that comes on the clock overnight until morning", async () => {
    vi.setSystemTime(est(15, 21, 0));
    const s = await setup({
      ...NORMAL,
      pickSeconds: 12 * 60 * 60,
      overnightPause: true,
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await advance(s, 2 * HOUR);
    await pick(s, 1, 0);
    expect((await clockRow(s))!).toMatchObject({
      turnKey: "1:2",
      state: {
        status: "paused",
        reason: "overnight",
        remainingMs: 12 * HOUR,
        resumesAt: est(16, 8, 0),
      },
    });
  });
});

describe("settings", () => {
  it("saves the clock pre-draft and shows the defaults when unset", async () => {
    const s = await setup(null);
    const before = await s.owner.query(
      api.infinidraft.draft.pickClock.getPickClock,
      { seasonId: s.seasonId },
    );
    expect(before).toEqual({
      settings: {
        enabled: false,
        pickSeconds: 90,
        overnightPause: false,
        pauseStartMinute: 22 * 60,
        pauseEndMinute: 8 * 60,
      },
      live: null,
    });
    await s.owner.mutation(api.infinidraft.draft.pickClock.setPickClock, {
      seasonId: s.seasonId,
      enabled: true,
      pickSeconds: 10 * 60 * 60,
      overnightPause: true,
      pauseStartMinute: 23 * 60,
      pauseEndMinute: 7 * 60,
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    const after = await s.owner.query(
      api.infinidraft.draft.pickClock.getPickClock,
      { seasonId: s.seasonId },
    );
    expect(after.live).toMatchObject({
      turnKey: "1:1",
      pickMs: 10 * HOUR,
      isSlowDraft: true,
      overnightPause: { startMinute: 23 * 60, endMinute: 7 * 60 },
      state: { status: "running" },
    });
    // The TV board's public read shows the same live clock.
    expect(
      await s.t.query(api.infinidraft.draft.pickClock.getPickClockPublic, {
        seasonId: s.seasonId,
      }),
    ).toEqual(after.live);
  });

  it("rejects bad settings", async () => {
    const s = await setup(null);
    const set = (overrides: Partial<ClockSettings>) =>
      s.owner.mutation(api.infinidraft.draft.pickClock.setPickClock, {
        seasonId: s.seasonId,
        ...NORMAL,
        ...overrides,
      });
    await expect(set({ pickSeconds: 25 * 60 * 60 })).rejects.toThrow(
      /between/,
    );
    await expect(
      set({ overnightPause: true, pauseStartMinute: 60, pauseEndMinute: 60 }),
    ).rejects.toThrow(/different/);
  });
});

describe("changing settings mid-draft", () => {
  const set = (s: Setup, settings: ClockSettings) =>
    s.owner.mutation(api.infinidraft.draft.pickClock.setPickClock, {
      seasonId: s.seasonId,
      ...settings,
    });

  it("counts time already used against a longer clock", async () => {
    const s = await setup({ ...NORMAL, pickSeconds: 120 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await advance(s, 30_000);
    await set(s, { ...NORMAL, pickSeconds: 300 });
    const clock = (await clockRow(s))!;
    expect(clock.pickMs).toBe(300_000);
    const state = clock.state as { runningSince: number; endsAt: number };
    // 30 s used of the new 5 minutes: 4:30 left.
    expect(Math.abs(state.endsAt - (Date.now() + 270_000))).toBeLessThanOrEqual(2);
    expect(await pendingJobs(s)).toHaveLength(1);
  });

  it("runs out right away when the used time is past a shorter clock", async () => {
    const s = await setup({ ...NORMAL, pickSeconds: 300 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await advance(s, 120_000);
    await set(s, { ...NORMAL, pickSeconds: 60 });
    await advance(s, 10);
    expect((await clockRow(s))!.state.status).toBe("expired");
  });

  it("still runs the expiry hook when a save lands after time ran out", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    // This fixture has no ranked players, so autopick has nothing to draft
    // and says so; the hook still puts the team on autopick.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Past the end, but the scheduled job hasn't run yet.
    vi.advanceTimersByTime(95_000);
    await set(s, { ...NORMAL, pickSeconds: 120 });
    expect((await clockRow(s))!.state.status).toBe("expired");
    const autopick = await s.t.run(async (ctx) =>
      ctx.db.query("draftAutopickTeams").collect(),
    );
    expect(autopick.map((row) => [row.teamId, row.reason])).toEqual([
      [s.teams[0], "missed"],
    ]);
    warn.mockRestore();
  });

  it("clears the clock when it's turned off and starts one when it's turned on", async () => {
    const s = await setup(NORMAL);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    await set(s, { ...NORMAL, enabled: false });
    expect(await clockRow(s)).toBeNull();
    expect(await pendingJobs(s)).toHaveLength(0);
    // And picks aren't held while it's off.
    await pick(s, 1, 0);
    await pick(s, 2, 1);

    await set(s, NORMAL);
    expect((await clockRow(s))!).toMatchObject({
      turnKey: "1:3",
      pickMs: 90_000,
      state: { status: "running" },
    });
  });

  it("applies new overnight pause hours to the pick on the clock", async () => {
    vi.setSystemTime(est(15, 21, 30));
    const slow = { ...NORMAL, pickSeconds: 8 * 60 * 60, overnightPause: true };
    const s = await setup(slow);
    await s.owner.mutation(api.infinidraft.draft.lifecycle.startDraft, {
      seasonId: s.seasonId,
    });
    // Moving the pause start to 9 PM puts the clock in the window now.
    await set(s, { ...slow, pauseStartMinute: 21 * 60 });
    expect((await clockRow(s))!.state).toMatchObject({
      status: "paused",
      reason: "overnight",
      resumesAt: est(16, 8, 0),
    });
    // Turning the pause off starts it running again.
    await set(s, { ...slow, overnightPause: false });
    expect((await clockRow(s))!.state.status).toBe("running");
  });
});
