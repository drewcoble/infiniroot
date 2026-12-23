import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 490: no Start Draft button. A draft starts at its set start time
 * or on its first non-keeper pick, whichever comes first. Keepers never
 * start it, live-synced drafts still start from the platform, and the
 * pick clock and autopick key off the start.
 */

const HOUR = 60 * 60 * 1000;

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

interface Setup {
  t: T;
  owner: ReturnType<T["withIdentity"]>;
  seasonId: Id<"seasons">;
  draftId: Id<"drafts">;
  teams: Id<"seasonTeams">[];
}

// Three teams, two rounds (QB + RB), six players, pick clock on.
async function setup(draftType: "snake" | "auction" = "snake"): Promise<Setup> {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Start league",
      createdAt: 0,
    });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 3,
      draftType,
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
      pickClock: {
        enabled: true,
        pickSeconds: 90,
        overnightPause: false,
        pauseStartMinute: 22 * 60,
        pauseEndMinute: 8 * 60,
      },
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

async function draftRow(s: Setup) {
  return (await s.t.run(async (ctx) => ctx.db.get(s.draftId)))!;
}

async function clockRow(s: Setup) {
  return await s.t.run(async (ctx) =>
    ctx.db
      .query("draftClocks")
      .withIndex("by_draft", (q) => q.eq("draftId", s.draftId))
      .unique(),
  );
}

async function pendingStartJobs(s: Setup) {
  return await s.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) =>
        job.state.kind === "pending" &&
        job.name.includes("lifecycle:startScheduledDraft"),
    ),
  );
}

async function advance(s: Setup, ms: number) {
  vi.advanceTimersByTime(ms);
  await s.t.finishInProgressScheduledFunctions();
}

const setStart = (s: Setup, startAt: number | null) =>
  s.owner.mutation(api.infinidraft.draft.lifecycle.setDraftStartTime, {
    seasonId: s.seasonId,
    startAt,
  });

const pick = (s: Setup, fpid: number, team: number) =>
  s.owner.mutation(api.infinidraft.draft.picks.draftPick, {
    seasonId: s.seasonId,
    fpid,
    teamId: s.teams[team]!,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 7, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("set start time", () => {
  it("starts the draft on its own at that time, and the clock with it", async () => {
    const s = await setup();
    const startAt = Date.now() + 2 * HOUR;
    await setStart(s, startAt);
    expect(await pendingStartJobs(s)).toHaveLength(1);

    await advance(s, 2 * HOUR - 1_000);
    expect((await draftRow(s)).startedAt).toBeUndefined();
    expect(await clockRow(s)).toBeNull();

    await advance(s, 1_000);
    const draft = await draftRow(s);
    expect(draft.startedAt).toBe(startAt);
    expect(draft.startedBy).toBe("scheduled");
    expect(draft.status).toBe("in_progress");
    expect(draft.scheduledStartAt).toBe(startAt);
    expect(draft.scheduledStartJobId).toBeUndefined();
    expect((await clockRow(s))!.turnKey).toBe("1:1");
  });

  it("reschedules when the time changes, and the old time does nothing", async () => {
    const s = await setup();
    await setStart(s, Date.now() + HOUR);
    const later = Date.now() + 3 * HOUR;
    await setStart(s, later);
    expect(await pendingStartJobs(s)).toHaveLength(1);

    await advance(s, 2 * HOUR);
    expect((await draftRow(s)).startedAt).toBeUndefined();
    await advance(s, HOUR);
    expect((await draftRow(s)).startedAt).toBe(later);
  });

  it("cancels the start when the time is cleared", async () => {
    const s = await setup();
    await setStart(s, Date.now() + HOUR);
    await setStart(s, null);
    expect(await pendingStartJobs(s)).toHaveLength(0);
    expect((await draftRow(s)).scheduledStartAt).toBeUndefined();

    await advance(s, 2 * HOUR);
    expect((await draftRow(s)).startedAt).toBeUndefined();
    expect((await draftRow(s)).status).toBe("pre_draft");
  });

  it("refuses a time in the past, and any change once started", async () => {
    const s = await setup();
    await expect(setStart(s, Date.now() - 1)).rejects.toThrow(/future/);
    await pick(s, 1, 0);
    await expect(setStart(s, Date.now() + HOUR)).rejects.toThrow(
      /already started/,
    );
  });

  it("a first pick before the set time starts the draft and cancels the job", async () => {
    const s = await setup();
    const startAt = Date.now() + HOUR;
    await setStart(s, startAt);
    await pick(s, 1, 0);
    const draft = await draftRow(s);
    expect(draft.startedBy).toBe("first_pick");
    expect(await pendingStartJobs(s)).toHaveLength(0);

    // The old time passing changes nothing.
    await advance(s, HOUR);
    expect((await draftRow(s)).startedAt).toBe(draft.startedAt);
  });
});

describe("first real pick", () => {
  it("a snake pick starts a draft with no set time, and the clock moves on", async () => {
    const s = await setup();
    await pick(s, 1, 0);
    const draft = await draftRow(s);
    expect(draft.startedAt).toBeDefined();
    expect(draft.startedBy).toBe("first_pick");
    expect(draft.status).toBe("in_progress");
    expect((await clockRow(s))!.turnKey).toBe("1:2");
  });

  it("an auction nomination starts the draft", async () => {
    const s = await setup("auction");
    await s.owner.mutation(api.infinidraft.draft.picks.nominate, {
      seasonId: s.seasonId,
      fpid: 1,
      nominatingTeamId: s.teams[0]!,
    });
    const draft = await draftRow(s);
    expect(draft.startedBy).toBe("first_pick");
    expect(draft.status).toBe("in_progress");
  });

  it("keepers never start the draft", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.teams[0]!,
      fpid: 1,
      round: 1,
    });
    const draft = await draftRow(s);
    expect(draft.startedAt).toBeUndefined();
    expect(draft.status).toBe("pre_draft");
    expect(await clockRow(s)).toBeNull();
  });

  it("the TV board shows who's up first before the start, and nobody on the clock", async () => {
    const s = await setup();
    const board = await s.t.query(
      api.infinidraft.draft.pickSlots.getSnakeBoardPublic,
      { seasonId: s.seasonId },
    );
    expect(board!.draftStarted).toBe(false);
    expect(board!.onClockTeamId).toBeNull();
    expect(board!.upNextTeamId).toBe(s.teams[0]);
  });
});

describe("taking back the first pick", () => {
  it("undoing the only real pick puts the draft back to not started", async () => {
    const s = await setup();
    await pick(s, 1, 0);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    const draft = await draftRow(s);
    expect(draft.startedAt).toBeUndefined();
    expect(draft.startedBy).toBeUndefined();
    expect(draft.status).toBe("pre_draft");
    expect(await clockRow(s)).toBeNull();
  });

  it("puts back a set time that's still ahead", async () => {
    const s = await setup();
    const startAt = Date.now() + HOUR;
    await setStart(s, startAt);
    await pick(s, 1, 0);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    expect(await pendingStartJobs(s)).toHaveLength(1);
    await advance(s, HOUR);
    expect((await draftRow(s)).startedBy).toBe("scheduled");
  });

  it("stays started while another real pick is left", async () => {
    const s = await setup();
    await pick(s, 1, 0);
    await advance(s, 5_010);
    await pick(s, 2, 1);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    expect((await draftRow(s)).status).toBe("in_progress");
  });

  it("a draft started by its set time stays started", async () => {
    const s = await setup();
    await setStart(s, Date.now() + HOUR);
    await advance(s, HOUR);
    await advance(s, 5_010);
    await pick(s, 1, 0);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    expect((await draftRow(s)).status).toBe("in_progress");
  });

  it("undoing the nomination that started an auction puts it back", async () => {
    const s = await setup("auction");
    await s.owner.mutation(api.infinidraft.draft.picks.nominate, {
      seasonId: s.seasonId,
      fpid: 1,
      nominatingTeamId: s.teams[0]!,
    });
    await s.owner.mutation(api.infinidraft.draft.picks.undoNomination, {
      seasonId: s.seasonId,
    });
    expect((await draftRow(s)).status).toBe("pre_draft");
  });
});

describe("live-synced drafts", () => {
  it("still start from the platform", async () => {
    const s = await setup();
    await s.t.mutation(
      internal.infinidraft.draft.lifecycle.startDraftForSyncInternal,
      { draftId: s.draftId },
    );
    const draft = await draftRow(s);
    expect(draft.startedBy).toBe("platform");
    expect(draft.status).toBe("in_progress");
  });

  it("never start from a set time or a manual pick while synced", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.draftId, { sleeperSyncEnabled: true });
    });
    await expect(setStart(s, Date.now() + HOUR)).rejects.toThrow(
      /live draft/,
    );
    await expect(pick(s, 1, 0)).rejects.toThrow(/live draft/);
    expect((await draftRow(s)).startedAt).toBeUndefined();
  });

  it("a set time from before sync was turned on does nothing", async () => {
    const s = await setup();
    await setStart(s, Date.now() + HOUR);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.draftId, { yahooSyncEnabled: true });
    });
    await advance(s, HOUR);
    expect((await draftRow(s)).startedAt).toBeUndefined();
  });
});

describe("edge cases from review", () => {
  it("undoing the first pick after the set time has passed keeps the draft started", async () => {
    const s = await setup();
    const startAt = Date.now() + HOUR;
    await setStart(s, startAt);
    await pick(s, 1, 0);
    vi.setSystemTime(startAt + 1_000);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    const draft = await draftRow(s);
    expect(draft.status).toBe("in_progress");
    expect(draft.startedBy).toBe("scheduled");
    expect(draft.startedAt).toBe(startAt);
  });

  it("passing on the nomination that started an auction puts it back", async () => {
    const s = await setup("auction");
    await s.owner.mutation(api.infinidraft.draft.picks.nominate, {
      seasonId: s.seasonId,
      fpid: 1,
      nominatingTeamId: s.teams[0]!,
    });
    await s.owner.mutation(api.infinidraft.draft.picks.passNomination, {
      seasonId: s.seasonId,
    });
    expect((await draftRow(s)).status).toBe("pre_draft");
  });

  it("undo can't remove a keeper once the draft has started", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.teams[0]!,
      fpid: 1,
      round: 1,
    });
    await setStart(s, Date.now() + HOUR);
    await advance(s, HOUR);
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
        seasonId: s.seasonId,
      }),
    ).rejects.toThrow(/since the draft started/);
  });
});
