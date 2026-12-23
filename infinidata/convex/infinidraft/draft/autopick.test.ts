import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 459: when a team's pick clock runs out, autopick drafts for it
 * through the same write path as a manual pick, and the team stays on
 * autopick (short turns) until the host turns it off, enters a pick for
 * it, or undoes its autopick.
 */

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

interface Setup {
  t: T;
  owner: ReturnType<T["withIdentity"]>;
  seasonId: Id<"seasons">;
  draftId: Id<"drafts">;
  teams: Id<"seasonTeams">[];
}

const CLOCK = {
  enabled: true,
  pickSeconds: 90,
  overnightPause: false,
  pauseStartMinute: 22 * 60,
  pauseEndMinute: 8 * 60,
};

// Consensus order (PPR ADP): fpid 4 RB, 1 QB, 5 RB, 2 QB, 6 RB, 3 QB, then
// the deep RBs 7-12 so RBs never look like they're running out.
const ADP: Record<number, number> = {
  4: 1,
  1: 2,
  5: 3,
  2: 4,
  6: 5,
  3: 6,
  7: 7,
  8: 8,
  9: 9,
  10: 10,
  11: 11,
  12: 12,
};

// Three teams, three rounds (QB, RB, bench), snake order Team 1-2-3.
async function setup(): Promise<Setup> {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Autopick league",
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
        BENCH: 1,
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
      pickClock: CLOCK,
      createdAt: 0,
    });
    await ctx.db.insert("draftNominationTurns", {
      draftId,
      currentTeamId: teams[0]!,
      direction: 1,
      updatedAt: 0,
    });
    const players = [];
    for (let fpid = 1; fpid <= 12; fpid++) {
      const position = fpid <= 3 ? "QB" : "RB";
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position,
        team: "KC",
        updatedAt: 0,
      });
      players.push({
        fpid,
        name: `Player ${fpid}`,
        team: "KC",
        position,
        pointsStd: 0,
        pointsHalf: 0,
        pointsPpr: 0,
        stats: {},
        isRookie: false,
      } as const);
    }
    await ctx.db.insert("draftRoomPlayerSets", {
      week: "0",
      players,
      adp: Object.entries(ADP).map(([fpid, adp]) => ({
        fpid: Number(fpid),
        adpStd: adp,
        adpHalf: adp,
        adpPpr: adp,
      })),
      computedAt: 0,
    });
    return { userId, seasonId, draftId, teams };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  return { t, owner, ...ids };
}

// Moves fake time forward and runs the jobs that came due, then the
// autopick an expiry schedules right away (its own transaction).
async function advance(s: Setup, ms: number) {
  vi.advanceTimersByTime(ms);
  await s.t.finishInProgressScheduledFunctions();
  vi.advanceTimersByTime(1);
  await s.t.finishInProgressScheduledFunctions();
}

// Starts the draft through its set start time (story 490): set it a second
// out, then let the scheduled start run.
async function start(s: Setup) {
  await s.owner.mutation(api.infinidraft.draft.lifecycle.setDraftStartTime, {
    seasonId: s.seasonId,
    startAt: Date.now() + 1_000,
  });
  vi.advanceTimersByTime(1_000);
  await s.t.finishInProgressScheduledFunctions();
}

// Waits out the few seconds after the last pick, then picks.
async function pick(s: Setup, fpid: number, team: number) {
  await advance(s, 5_010);
  await s.owner.mutation(api.infinidraft.draft.picks.draftPick, {
    seasonId: s.seasonId,
    fpid,
    teamId: s.teams[team]!,
  });
}

const setAutopick = (s: Setup, team: number, enabled: boolean) =>
  s.owner.mutation(api.infinidraft.draft.autopick.setTeamAutopick, {
    seasonId: s.seasonId,
    teamId: s.teams[team]!,
    enabled,
  });

async function picksOf(s: Setup) {
  return await s.t.run(async (ctx) =>
    ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", s.draftId))
      .collect(),
  );
}

async function autopickTeams(s: Setup) {
  return (
    await s.owner.query(api.infinidraft.draft.autopick.listAutopickTeams, {
      seasonId: s.seasonId,
    })
  ).map((row) => row.teamId);
}

async function clockRow(s: Setup) {
  return await s.t.run(async (ctx) =>
    ctx.db
      .query("draftClocks")
      .withIndex("by_draft", (q) => q.eq("draftId", s.draftId))
      .unique(),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 7, 20, 23, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("when the clock runs out", () => {
  it("autopicks through the normal pick path and keeps the team on autopick", async () => {
    const s = await setup();
    await start(s);
    await advance(s, 90_010);

    const [first] = await picksOf(s);
    expect(first).toMatchObject({
      teamId: s.teams[0],
      round: 1,
      pickInRound: 1,
      overallPick: 1,
      isAutopick: true,
    });
    expect(await autopickTeams(s)).toEqual([s.teams[0]]);

    // The next team gets its normal clock.
    const clock = (await clockRow(s))!;
    expect(clock).toMatchObject({ turnKey: "1:2", pickMs: 90_000, autopick: false });
  });

  it("gives a team on autopick a short turn, then autopicks again", async () => {
    const s = await setup();
    await start(s);
    await advance(s, 90_010); // Team 1 autopicks at 1:1.
    await pick(s, 4, 1);
    await pick(s, 5, 2);
    await pick(s, 2, 2);
    await pick(s, 6, 1);
    // 2:3 is Team 1's again (snake), on autopick.
    expect(await clockRow(s)).toMatchObject({
      turnKey: "2:3",
      pickMs: 3_000,
      autopick: true,
    });
    await advance(s, 5_000 + 3_010);
    const picks = await picksOf(s);
    expect(picks).toHaveLength(6);
    expect(picks[5]).toMatchObject({ teamId: s.teams[0], isAutopick: true });
    // Team 1 needs an RB; the best left by ADP is 7.
    expect(picks.map((p) => p.fpid)).toEqual([1, 4, 5, 2, 6, 7]);
  });

  it("drafts the host's own team from its target list first", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.tags.setPlayerTag, {
      seasonId: s.seasonId,
      fpid: 9,
      tag: "target",
    });
    await start(s);
    await advance(s, 90_010);
    expect((await picksOf(s))[0]!.fpid).toBe(9);
  });

  it.each([
    ["Out", "O"],
    ["IR", "IR"],
    ["PUP", "PUP"],
    ["Suspended", "SUS"],
  ])("skips a player listed %s", async (status, statusShort) => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("injuryStatuses", { fpid: 1, status, statusShort });
    });
    await start(s);
    await advance(s, 90_010);
    // QB 1 can't play, so the best QB left is 2 (QBs are short with three
    // teams and three QBs ranked).
    expect((await picksOf(s))[0]!.fpid).toBe(2);
  });

  it("still drafts a Questionable player", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("injuryStatuses", { fpid: 1, status: "Questionable", statusShort: "Q" });
    });
    await start(s);
    await advance(s, 90_010);
    expect((await picksOf(s))[0]!.fpid).toBe(1);
  });
});

describe("coming off autopick", () => {
  it("a pick entered for the team takes it off autopick", async () => {
    const s = await setup();
    await start(s);
    await advance(s, 90_010);
    await pick(s, 4, 1);
    await pick(s, 5, 2);
    await pick(s, 2, 2);
    await pick(s, 6, 1);
    // Team 1's short autopick turn; the host picks for it first.
    await pick(s, 3, 0);
    expect(await autopickTeams(s)).toEqual([]);
    const sixth = (await picksOf(s))[5]!;
    expect(sixth.fpid).toBe(3);
    expect(sixth.isAutopick).toBeUndefined();
    // Team 1 picks again at 3:1, now with its full clock.
    expect(await clockRow(s)).toMatchObject({
      turnKey: "3:1",
      pickMs: 90_000,
      autopick: false,
    });
  });

  it("undoing an autopick takes the team off and gives it a full clock", async () => {
    const s = await setup();
    await start(s);
    await advance(s, 90_010);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    expect(await autopickTeams(s)).toEqual([]);
    expect(await clockRow(s)).toMatchObject({
      turnKey: "1:1",
      pickMs: 90_000,
      autopick: false,
    });
  });

  it("the host can turn autopick on and off for the team on the clock", async () => {
    const s = await setup();
    await start(s);
    await setAutopick(s, 0, true);
    expect(await clockRow(s)).toMatchObject({ pickMs: 3_000, autopick: true });
    await setAutopick(s, 0, false);
    expect(await clockRow(s)).toMatchObject({ pickMs: 90_000, autopick: false });
    expect(await picksOf(s)).toHaveLength(0);

    await setAutopick(s, 0, true);
    await advance(s, 3_010);
    expect((await picksOf(s))[0]).toMatchObject({ teamId: s.teams[0], isAutopick: true });
  });

  it("turning autopick on in the gap after a pick keeps the gap", async () => {
    const s = await setup();
    await start(s);
    await pick(s, 4, 0);
    // Right after the pick: Team 2's clock starts 5 seconds out.
    const before = (await clockRow(s))!.state as { runningSince: number };
    await setAutopick(s, 1, true);
    const after = (await clockRow(s))!;
    expect(after).toMatchObject({ turnKey: "1:2", pickMs: 3_000, autopick: true });
    expect((after.state as { runningSince: number }).runningSince).toBe(
      before.runningSince,
    );
  });

  it("turning the pick clock off takes everyone off autopick", async () => {
    const s = await setup();
    await start(s);
    await setAutopick(s, 1, true);
    await s.owner.mutation(api.infinidraft.draft.pickClock.setPickClock, {
      seasonId: s.seasonId,
      ...CLOCK,
      enabled: false,
    });
    expect(await autopickTeams(s)).toEqual([]);
  });

  it("a failed autopick leaves the expiry in place", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const set = await ctx.db.query("draftRoomPlayerSets").first();
      await ctx.db.delete(set!._id);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await start(s);
    await advance(s, 90_010);
    expect(await picksOf(s)).toHaveLength(0);
    expect((await clockRow(s))!.state.status).toBe("expired");
    expect(await autopickTeams(s)).toEqual([s.teams[0]]);
    warn.mockRestore();
  });

  it("taking back the pick that started the draft takes everyone off autopick", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.picks.draftPick, {
      seasonId: s.seasonId,
      fpid: 1,
      teamId: s.teams[0]!,
    });
    await setAutopick(s, 1, true);
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, {
      seasonId: s.seasonId,
    });
    expect(await autopickTeams(s)).toEqual([]);
  });
});

describe("the board", () => {
  it("marks autopicks", async () => {
    const s = await setup();
    await start(s);
    await advance(s, 90_010);
    const board = await s.t.query(api.infinidraft.draft.pickSlots.getSnakeBoardPublic, {
      seasonId: s.seasonId,
    });
    expect(board!.rounds[0]!.cells[0]!.pick).toMatchObject({ isAutopick: true });
    const clock = await s.t.query(api.infinidraft.draft.pickClock.getPickClockPublic, {
      seasonId: s.seasonId,
    });
    expect(clock).toMatchObject({ autopick: false, turnKey: "1:2" });
  });
});
