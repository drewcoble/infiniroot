import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { sleeperOrderMismatch } from "../../sleeper/draftSync";

/**
 * Story 455: the snake/linear test pass. A whole draft runs end to end
 * through the public mutations - draft order, turns, 3rd-round reversal,
 * keepers by round, traded and forfeited picks, the TV board's view and the
 * Report Card - and the auction-only calls refuse a snake draft.
 */

// 3 roster spots per team: 3 rounds.
const ROSTER = { QB: 1, RB: 1, WR: 0, TE: 0, DST: 0, K: 0, FLEX: 0, SUPERFLEX: 0, BENCH: 1 };
const SCORING = { scoring: "PPR" as const, teScoring: "NONE" as const, sixPointPassTds: false };

async function setup(draftType: "snake" | "linear") {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", { ownerId: userId, name: "Snake", createdAt: 0 });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 3,
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      draftType,
      useKeepers: true,
      createdAt: 0,
    });
    const team = (name: string, order: number) =>
      ctx.db.insert("seasonTeams", { seasonId, name, isSelf: order === 0, order, createdAt: 0 });
    const a = await team("Alpha", 0);
    const b = await team("Bravo", 1);
    const c = await team("Charlie", 2);
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "pre_draft",
      createdAt: 0,
    });
    // Twelve players, best first, so each pick is easy to follow.
    const players: number[] = [];
    for (let i = 0; i < 12; i++) {
      const fpid = 100 + i;
      const position = i % 2 === 0 ? ("QB" as const) : ("RB" as const);
      const points = 300 - i * 10;
      players.push(fpid);
      await ctx.db.insert("players", { fpid, name: `Player ${fpid}`, position, team: "KC", updatedAt: 0 });
      await ctx.db.insert("projections", {
        fpid,
        season: "2027",
        week: "0",
        position,
        name: `Player ${fpid}`,
        team: "KC",
        pointsStd: points,
        pointsHalf: points,
        pointsPpr: points,
        stats: {},
        fetchedAt: 0,
      });
    }
    return { userId, seasonId, draftId, a, b, c, players };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  const board = () => owner.query(api.infinidraft.draft.pickSlots.getSnakeBoardPublic, { seasonId: ids.seasonId });
  // Picks for whoever is up, best player left first.
  const pickNext = async (fpid: number) => {
    const current = await board();
    const teamId = (current?.onClockTeamId ?? current?.upNextTeamId)!;
    await owner.mutation(api.infinidraft.draft.picks.draftPick, { seasonId: ids.seasonId, fpid, teamId });
    return teamId;
  };
  const picks = () =>
    t.run((ctx) =>
      ctx.db.query("draftPicks").withIndex("by_draft_sequence", (q) => q.eq("draftId", ids.draftId)).collect(),
    );
  return { t, owner, ...ids, board, pickNext, picks };
}

describe("snake draft end to end", () => {
  it("snakes the order each round, fills every slot, completes, and grades on the Report Card", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    const order: Id<"seasonTeams">[] = [];
    for (let i = 0; i < 9; i++) order.push(await s.pickNext(s.players[i]!));
    expect(order).toEqual([s.a, s.b, s.c, s.c, s.b, s.a, s.a, s.b, s.c]);

    const recorded = await s.picks();
    expect(recorded.map((p) => [p.round, p.pickInRound, p.overallPick])).toEqual([
      [1, 1, 1], [1, 2, 2], [1, 3, 3],
      [2, 1, 4], [2, 2, 5], [2, 3, 6],
      [3, 1, 7], [3, 2, 8], [3, 3, 9],
    ]);
    const draft = await s.t.run((ctx) => ctx.db.get(s.draftId));
    expect(draft?.status).toBe("complete");
    const view = await s.board();
    expect(view?.draftComplete).toBe(true);
    expect(view?.onClockTeamId).toBeNull();

    const report = await s.owner.query(api.infinidraft.draft.reportCard.getDraftReportCardPublic, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(report.status).toBe("ok");
    if (report.status === "ok") {
      expect(report.data.isAuction).toBe(false);
      expect(report.data.teams).toHaveLength(3);
      // No ADP here, so no pick can be called a steal or a reach (story
      // 530): no best or worst pick, rather than one picked from zeros.
      for (const team of report.data.teams) {
        expect(team.bestPick).toBeUndefined();
        expect(team.worstPick).toBeUndefined();
      }
      expect(report.data.leagueSteals).toEqual([]);
      expect(report.data.leagueReaches).toEqual([]);
      expect(report.data.hasCalloutData).toBe(false);
    }
  });

  it("upgrades a v10 report card snapshot's callouts in place, grades untouched (story 530)", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    for (let i = 0; i < 9; i++) await s.pickNext(s.players[i]!);
    const args = { seasonId: s.seasonId, week: "0", scoringConfig: SCORING };
    const live = await s.owner.query(api.infinidraft.draft.reportCard.getDraftReportCardPublic, args);
    if (live.status !== "ok") throw new Error("no report card");

    // A snapshot frozen by v10: one team's picks carry ADP callouts (a
    // vetoed -98, a +4 and a -75), its best pick is the vetoed reach, and
    // its grade is marked so a recompute would show.
    // (The AI text fields the query adds ride along harmlessly: the query
    // overwrites them from draftReportSummaries on every read.)
    const frozen = live.data;
    const team = frozen.teams[0]!;
    const [first, second, third] = team.picks;
    const vetoed = { ...first!, adpSurplus: -98, roundSurplus: 2 };
    const steal = { ...second!, adpSurplus: 4, roundSurplus: 1 };
    const reach = { ...third!, adpSurplus: -75, roundSurplus: -3 };
    const marked = {
      ...frozen,
      version: 10,
      teams: [
        { ...team, letter: "Z", picks: [vetoed, steal, reach], bestPick: vetoed },
        ...frozen.teams.slice(1),
      ],
    };
    const snapshotId = await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("draftReportCardSnapshots").collect()) await ctx.db.delete(row._id);
      return ctx.db.insert("draftReportCardSnapshots", {
        draftId: s.draftId,
        week: "0",
        scoring: "PPR",
        data: marked,
        generatedAt: 1,
      });
    });

    const check = (data: typeof live.data) => {
      const upgraded = data.teams[0]!;
      expect(upgraded.letter).toBe("Z");
      expect(upgraded.bestPick?.pickId).toBe(steal.pickId);
      expect(upgraded.worstPick?.pickId).toBe(reach.pickId);
      expect(data.leagueSteals.map((p) => p.pickId)).toEqual([steal.pickId]);
      expect(data.leagueReaches.map((p) => p.pickId)).toEqual([reach.pickId]);
      expect(data.hasCalloutData).toBe(true);
    };
    // Read without writing (the shareable page's path)...
    const read = await s.owner.query(api.infinidraft.draft.reportCard.getDraftReportCardPublic, args);
    if (read.status !== "ok") throw new Error("no report card");
    check(read.data);
    // ...and saved in place by the owner's page, generatedAt kept.
    await s.owner.mutation(api.infinidraft.draft.reportCard.ensureReportCardSnapshotted, args);
    const row = await s.t.run((ctx) => ctx.db.get(snapshotId));
    expect((row?.data as { version: number }).version).toBe(11);
    expect(row?.generatedAt).toBe(1);
    check(row?.data as typeof live.data);
  });

  it("repeats round 2's direction in round 3 with a 3rd-round reversal", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setReversalRounds, {
      seasonId: s.seasonId,
      reversalRounds: [3],
    });
    const order: Id<"seasonTeams">[] = [];
    for (let i = 0; i < 9; i++) order.push(await s.pickNext(s.players[i]!));
    expect(order).toEqual([s.a, s.b, s.c, s.c, s.b, s.a, s.c, s.b, s.a]);
  });

  it("keeps the same order every round in a linear draft", async () => {
    const s = await setup("linear");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.b, s.c, s.a],
    });
    const order: Id<"seasonTeams">[] = [];
    for (let i = 0; i < 9; i++) order.push(await s.pickNext(s.players[i]!));
    expect(order).toEqual([s.b, s.c, s.a, s.b, s.c, s.a, s.b, s.c, s.a]);
  });

  it("skips a keeper's round, a forfeited pick, and gives a traded pick to its new team", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    // Bravo keeps a player in round 2; Charlie's round-1 pick goes to Alpha;
    // Alpha's round-3 pick is forfeited.
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.b,
      fpid: s.players[11]!,
      round: 2,
    });
    await s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
      seasonId: s.seasonId,
      round: 1,
      originalTeamId: s.c,
      newTeamId: s.a,
    });
    await s.owner.mutation(api.infinidraft.draft.pickSlots.forfeitPickSlot, {
      seasonId: s.seasonId,
      round: 3,
      originalTeamId: s.a,
    });
    const order: Id<"seasonTeams">[] = [];
    // 9 slots less the keeper's and the forfeited one: 7 live picks.
    for (let i = 0; i < 7; i++) order.push(await s.pickNext(s.players[i]!));
    expect(order).toEqual([
      s.a, s.b, s.a, // round 1: Charlie's pick traded to Alpha
      s.c, s.a, // round 2: Bravo's slot is its keeper
      s.b, s.c, // round 3: Alpha's pick forfeited
    ]);
    const draft = await s.t.run((ctx) => ctx.db.get(s.draftId));
    expect(draft?.status).toBe("complete");
    const keeper = (await s.picks()).find((p) => p.isKeeper);
    expect([keeper?.round, keeper?.pickInRound]).toEqual([2, 2]);
  });
});

describe("auction-only calls on a snake draft", () => {
  it("refuses a nomination without starting the draft", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.nominate, { seasonId: s.seasonId, fpid: s.players[0]! }),
    ).rejects.toThrow("not nominated");
    const draft = await s.t.run((ctx) => ctx.db.get(s.draftId));
    expect(draft?.startedAt).toBeUndefined();
    const nominations = await s.t.run((ctx) => ctx.db.query("draftNominations").collect());
    expect(nominations).toHaveLength(0);
  });

  it("refuses bid and resolve calls once the draft is going", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    await s.pickNext(s.players[0]!);
    for (const call of [
      () => s.owner.mutation(api.infinidraft.draft.picks.bumpNominationBid, { seasonId: s.seasonId, delta: 1 }),
      () => s.owner.mutation(api.infinidraft.draft.picks.setNominationBid, { seasonId: s.seasonId, amount: 5 }),
      () => s.owner.mutation(api.infinidraft.draft.picks.passNomination, { seasonId: s.seasonId }),
      () => s.owner.mutation(api.infinidraft.draft.picks.undoNomination, { seasonId: s.seasonId }),
      () =>
        s.owner.mutation(api.infinidraft.draft.picks.resolvePick, {
          seasonId: s.seasonId,
          fpid: s.players[1]!,
          teamId: s.b,
          price: 5,
        }),
    ]) {
      await expect(call()).rejects.toThrow("not nominated");
    }
  });

  it("refuses a dollar price on a round-based keeper", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [s.a, s.b, s.c],
    });
    const pickId = await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.a,
      fpid: s.players[0]!,
      round: 2,
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.setKeeperPrice, { pickId, price: 10 }),
    ).rejects.toThrow("cost a round");
  });
});

describe("Sleeper live sync's order check", () => {
  const teams = [
    { _id: "a" as Id<"seasonTeams">, name: "Alpha", sleeperRosterId: "1" },
    { _id: "b" as Id<"seasonTeams">, name: "Bravo", sleeperRosterId: "2" },
    { _id: "c" as Id<"seasonTeams">, name: "Charlie", sleeperRosterId: "3" },
  ];
  const ids = (...names: string[]) => names as Id<"seasonTeams">[];
  const base = {
    mode: "snake" as const,
    teams,
    reversalRounds: [] as number[],
    sleeperReversalRound: 0,
  };

  it("passes a matching order", () => {
    expect(
      sleeperOrderMismatch({
        ...base,
        draftOrder: ids("b", "c", "a"),
        slotToRosterId: { "1": 2, "2": 3, "3": 1 },
        orderSet: true,
      }),
    ).toBeNull();
  });

  it("names Sleeper's order when ours differs", () => {
    expect(
      sleeperOrderMismatch({
        ...base,
        draftOrder: ids("a", "b", "c"),
        slotToRosterId: { "1": 2, "2": 3, "3": 1 },
        orderSet: true,
      }),
    ).toBe(
      "The draft order doesn't match Sleeper's. Set it to match before enabling live sync: 1. Bravo, 2. Charlie, 3. Alpha.",
    );
  });

  it("ignores Sleeper's default slots until an order is really set", () => {
    expect(
      sleeperOrderMismatch({
        ...base,
        draftOrder: ids("c", "b", "a"),
        slotToRosterId: { "1": 1, "2": 2, "3": 3 },
        orderSet: false,
      }),
    ).toBeNull();
    expect(
      sleeperOrderMismatch({ ...base, draftOrder: ids("a", "b", "c"), slotToRosterId: null, orderSet: false }),
    ).toBeNull();
  });

  it("catches a reversal round on one side only, in a snake draft", () => {
    const noOrder = { ...base, draftOrder: ids("a", "b", "c"), slotToRosterId: null, orderSet: false };
    expect(sleeperOrderMismatch({ ...noOrder, sleeperReversalRound: 3 })).toContain("reverses in round 3");
    expect(sleeperOrderMismatch({ ...noOrder, reversalRounds: [3] })).toContain("no reversal round");
    expect(sleeperOrderMismatch({ ...noOrder, reversalRounds: [3], sleeperReversalRound: 3 })).toBeNull();
    // A linear draft never reverses, so a leftover setting doesn't block sync.
    expect(sleeperOrderMismatch({ ...noOrder, mode: "linear", reversalRounds: [3] })).toBeNull();
  });
});
