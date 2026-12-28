import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 473: the guided setup's own backend - the step to resume at, the
 * League Type choice, and last season's rosters for the keepers step.
 */

const newTest = () => convexTest(schema, modules);

const ROSTER = {
  QB: 1,
  RB: 1,
  WR: 0,
  TE: 0,
  DST: 0,
  K: 0,
  FLEX: 0,
  SUPERFLEX: 0,
  BENCH: 0,
};

async function setup() {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Setup league",
      createdAt: 0,
    });
    const base = {
      leagueId,
      teamCount: 3,
      salaryCap: 200,
      scoring: "PPR" as const,
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      createdAt: 0,
    };
    const previousSeasonId = await ctx.db.insert("seasons", {
      ...base,
      year: "2026",
    });
    const seasonId = await ctx.db.insert("seasons", {
      ...base,
      year: "2027",
      useKeepers: false,
    });
    const previousDraftId = await ctx.db.insert("drafts", {
      seasonId: previousSeasonId,
      kind: "real",
      name: "2026",
      status: "complete",
      createdAt: 0,
    });
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "pre_draft",
      createdAt: 0,
    });
    const team = (seasonId: Id<"seasons">, name: string, order: number, isSelf = false) =>
      ctx.db.insert("seasonTeams", { seasonId, name, isSelf, order, createdAt: 0 });
    // This season: you, "Tomb", "Moon River".
    const current = [
      await team(seasonId, "Champs", 0, true),
      await team(seasonId, "Tomb", 1),
      await team(seasonId, "Moon River", 2),
    ];
    // Last season: you under another name, "tomb " (same team, other
    // spelling), and a renamed team that falls back to list order.
    const previous = [
      await team(previousSeasonId, "Last Year Champs", 0, true),
      await team(previousSeasonId, "tomb ", 1),
      await team(previousSeasonId, "Old Name", 2),
    ];
    let sequence = 0;
    const pick = (teamId: Id<"seasonTeams">, fpid: number, price: number) =>
      ctx.db.insert("draftPicks", {
        draftId: previousDraftId,
        sequence: ++sequence,
        fpid,
        position: "RB",
        teamId,
        price,
        createdAt: 0,
      });
    await pick(previous[0]!, 1, 30);
    await pick(previous[1]!, 2, 12);
    await pick(previous[2]!, 3, 5);
    return { userId, seasonId, draftId, current };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  return { t, owner, ...ids };
}

describe("setup progress", () => {
  it("saves the step to resume at, and when setup was finished", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.setup.setDraftSetupStep, {
      seasonId: s.seasonId,
      step: "roster",
    });
    let season = await s.t.run(async (ctx) => ctx.db.get(s.seasonId));
    expect(season?.draftSetupStep).toBe("roster");
    expect(season?.draftSetupCompletedAt).toBeUndefined();

    await s.owner.mutation(api.infinidraft.draft.setup.setDraftSetupStep, {
      seasonId: s.seasonId,
      step: "review",
      completed: true,
    });
    season = await s.t.run(async (ctx) => ctx.db.get(s.seasonId));
    expect(season?.draftSetupCompletedAt).toBeDefined();
  });

  it("is owner only", async () => {
    const s = await setup();
    const stranger = await s.t.run(async (ctx) => ctx.db.insert("users", {}));
    await expect(
      s.t
        .withIdentity({ subject: `${stranger}|session` })
        .mutation(api.infinidraft.draft.setup.setDraftSetupStep, {
          seasonId: s.seasonId,
          step: "roster",
        }),
    ).rejects.toThrow();
  });
});

describe("league type", () => {
  it("stores the four choices as league type plus the keepers switch", async () => {
    const s = await setup();
    const cases = [
      ["keeper", "redraft", true],
      ["dynasty", "dynasty", false],
      ["guillotine", "guillotine", false],
      ["redraft", "redraft", false],
    ] as const;
    for (const [kind, leagueType, useKeepers] of cases) {
      await s.owner.mutation(api.infinidraft.draft.setup.setLeagueKind, {
        seasonId: s.seasonId,
        kind,
      });
      const season = await s.t.run(async (ctx) => ctx.db.get(s.seasonId));
      expect(season?.leagueType).toBe(leagueType);
      expect(season?.useKeepers).toBe(useKeepers);
    }
  });

  it("can still change after the draft starts (story 491)", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.draftId, { startedAt: 1, status: "in_progress" });
    });
    await s.owner.mutation(api.infinidraft.draft.setup.setLeagueKind, {
      seasonId: s.seasonId,
      kind: "keeper",
    });
    const season = await s.t.run(async (ctx) => ctx.db.get(s.seasonId));
    expect(season?.useKeepers).toBe(true);
  });
});

describe("keeper candidates", () => {
  it("matches last season's teams by your own team, then name, then order", async () => {
    const s = await setup();
    const result = await s.owner.query(
      api.infinidraft.draft.setup.getKeeperCandidates,
      { seasonId: s.seasonId },
    );
    expect(result.previousYear).toBe("2026");
    const byTeam = new Map(
      result.teams.map((team) => [team.teamId, team.candidates.map((c) => c.fpid)]),
    );
    expect(byTeam.get(s.current[0]!)).toEqual([1]);
    expect(byTeam.get(s.current[1]!)).toEqual([2]);
    expect(byTeam.get(s.current[2]!)).toEqual([3]);
    const first = result.teams.find((team) => team.teamId === s.current[0])!;
    expect(first.candidates[0]).toMatchObject({ priorPrice: 30, wasKeeper: false });
  });

  it("is empty for a league with no previous season", async () => {
    const s = await setup();
    const loneSeasonId = await s.t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", {
        ownerId: s.userId,
        name: "New league",
        createdAt: 0,
      });
      const seasonId = await ctx.db.insert("seasons", {
        leagueId,
        year: "2027",
        teamCount: 2,
        salaryCap: 200,
        scoring: "PPR",
        rosterSlots: ROSTER,
        flexPositions: [],
        superflexPositions: [],
        createdAt: 0,
      });
      await ctx.db.insert("drafts", {
        seasonId,
        kind: "real",
        name: "Draft",
        status: "pre_draft",
        createdAt: 0,
      });
      return seasonId;
    });
    const result = await s.owner.query(
      api.infinidraft.draft.setup.getKeeperCandidates,
      { seasonId: loneSeasonId },
    );
    expect(result).toEqual({ previousYear: null, teams: [] });
  });
});

describe("Yahoo settings resync", () => {
  it("keeps a dynasty league dynasty, since Yahoo only says guillotine or not", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.seasonId, { leagueType: "dynasty" }));
    const resync = (leagueType: "redraft" | "guillotine") =>
      s.t.mutation(internal.infinidraft.yahoo.draftSync.applyYahooSettingsResync, {
        draftId: s.draftId,
        seasonId: s.seasonId,
        rosterSlots: ROSTER,
        flexPositions: [],
        superflexPositions: [],
        scoring: "PPR",
        teScoring: "NONE",
        sixPointPassTds: false,
        leagueType,
      });
    await resync("redraft");
    let season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.leagueType).toBe("dynasty");
    await resync("guillotine");
    season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.leagueType).toBe("guillotine");
    await resync("redraft");
    season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.leagueType).toBe("redraft");
  });
});

describe("keeper rule builder", () => {
  it("rounds a decimal keeper price and refuses a negative or missing one", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.seasonId, { useKeepers: true });
      await ctx.db.insert("players", {
        fpid: 10,
        name: "Player 10",
        position: "RB",
        team: "KC",
        updatedAt: 0,
      });
    });
    for (const price of [-1, Number.NaN]) {
      await expect(
        s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
          seasonId: s.seasonId,
          teamId: s.current[0]!,
          fpid: 10,
          price,
        }),
      ).rejects.toThrow(/whole dollar/);
    }
    const pickId = await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.current[0]!,
      fpid: 10,
      price: 2.5,
    });
    expect((await s.t.run((ctx) => ctx.db.get(pickId)))?.price).toBe(3);
  });

  it("saves per-keeper multipliers and a max price", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.keeperRules.setKeeperRules, {
      seasonId: s.seasonId,
      keeperRules: {
        costMode: "dollar",
        defaultFormula: { multiplier: 1, flatAdd: 0, minimumCost: 10 },
        tiers: [],
        maxKeepersPerTeam: 3,
        keeperOrderMultipliers: [1, 1.5, 2],
        maxCost: 60,
      },
    });
    const season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.keeperRules?.keeperOrderMultipliers).toEqual([1, 1.5, 2]);
    expect(season?.keeperRules?.maxCost).toBe(60);
    expect(season?.keeperRules?.trackConsecutiveYears).toBe(false);
  });
});

describe("snake keepers before the draft order", () => {
  it("keeps a player in a round with no order, then places them when the order is set", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.seasonId, {
        draftType: "snake",
        useKeepers: true,
        rosterSlots: { ...ROSTER, RB: 3 },
      });
      for (const fpid of [10, 11]) {
        await ctx.db.insert("players", {
          fpid,
          name: `Player ${fpid}`,
          position: "RB",
          team: "KC",
          updatedAt: 0,
        });
      }
    });
    const team = s.current[1]!;
    const first = await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: team,
      fpid: 10,
      round: 3,
    });
    // Same team, same round: moves one round earlier (the default).
    const second = await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: team,
      fpid: 11,
      round: 3,
    });
    let picks = await s.t.run(async (ctx) =>
      Promise.all([ctx.db.get(first), ctx.db.get(second)]),
    );
    expect(picks.map((p) => p?.round)).toEqual([3, 2]);
    expect(picks.map((p) => p?.pickInRound)).toEqual([undefined, undefined]);

    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: s.current,
    });
    picks = await s.t.run(async (ctx) =>
      Promise.all([ctx.db.get(first), ctx.db.get(second)]),
    );
    // Team 2 of 3 in a snake: round 3 pick 2, round 2 pick 2.
    expect(picks.map((p) => p?.pickInRound)).toEqual([2, 2]);
    expect(picks.map((p) => p?.overallPick)).toEqual([8, 5]);

    await s.owner.mutation(api.infinidraft.draft.draftOrder.clearDraftOrder, {
      seasonId: s.seasonId,
    });
    picks = await s.t.run(async (ctx) =>
      Promise.all([ctx.db.get(first), ctx.db.get(second)]),
    );
    expect(picks.map((p) => p?.round)).toEqual([3, 2]);
    expect(picks.map((p) => p?.pickInRound)).toEqual([undefined, undefined]);
  });
});

describe("snake keepers before the draft order: moves, forfeits, late order", () => {
  async function snakeSetup() {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.seasonId, {
        draftType: "snake",
        useKeepers: true,
        rosterSlots: { ...ROSTER, RB: 3 },
      });
      for (const fpid of [10, 11, 12]) {
        await ctx.db.insert("players", {
          fpid,
          name: `Player ${fpid}`,
          position: "RB",
          team: "KC",
          updatedAt: 0,
        });
      }
    });
    const add = (teamId: Id<"seasonTeams">, fpid: number, round: number) =>
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId,
        fpid,
        round,
      });
    return { ...s, add };
  }

  it("moving a keeper to another team resolves the round against that team", async () => {
    const s = await snakeSetup();
    await s.add(s.current[1]!, 10, 3);
    const moved = await s.add(s.current[2]!, 11, 3);
    await s.owner.mutation(api.infinidraft.draft.picks.setKeeperTeam, {
      pickId: moved,
      teamId: s.current[1]!,
    });
    const pick = await s.t.run((ctx) => ctx.db.get(moved));
    expect(pick?.round).toBe(2);
    expect(pick?.pickInRound).toBeUndefined();
  });

  it("skips a forfeited round with no order, and refuses a hand-picked taken round", async () => {
    const s = await snakeSetup();
    await s.t.run((ctx) =>
      ctx.db.insert("draftPickSlots", {
        draftId: s.draftId,
        round: 2,
        originalTeamId: s.current[1]!,
        currentTeamId: null,
        updatedAt: 0,
      }),
    );
    // A suggested round walks past the forfeited one.
    const walked = await s.add(s.current[1]!, 10, 2);
    expect((await s.t.run((ctx) => ctx.db.get(walked)))?.round).toBe(1);
    // A round past the last one lands on the last round.
    const deep = await s.add(s.current[1]!, 11, 20);
    expect((await s.t.run((ctx) => ctx.db.get(deep)))?.round).toBe(4);
    // Choosing a taken round by hand says so instead of moving.
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.setKeeperRound, {
        pickId: deep,
        round: 2,
      }),
    ).rejects.toThrow(/round 2/);
  });

  it("asks instead of moving when a keeper lands in a round its team has", async () => {
    const s = await snakeSetup();
    const errorData = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (err) {
        return (err as { data?: unknown }).data;
      }
      throw new Error("expected the call to be refused");
    };
    const team = s.current[1]!;
    await s.add(team, 10, 3);
    // No order yet: the nearest open rounds on each side.
    expect(
      await errorData(
        s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
          seasonId: s.seasonId,
          teamId: team,
          fpid: 11,
          round: 3,
          askOnRoundConflict: true,
        }),
      ),
    ).toMatchObject({ code: "keeperRoundTaken", round: 3, earlier: 2, later: 4 });
    // Choosing the later round adds it there.
    const later = await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: team,
      fpid: 11,
      round: 4,
      askOnRoundConflict: true,
    });
    expect((await s.t.run((ctx) => ctx.db.get(later)))?.round).toBe(4);

    // With an order, a forfeited pick counts as taken too.
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: s.current,
    });
    await s.t.run((ctx) =>
      ctx.db.insert("draftPickSlots", {
        draftId: s.draftId,
        round: 2,
        originalTeamId: team,
        currentTeamId: null,
        updatedAt: 0,
      }),
    );
    expect(
      await errorData(
        s.owner.mutation(api.infinidraft.draft.picks.setKeeperRound, {
          pickId: later,
          round: 3,
        }),
      ),
    ).toMatchObject({ code: "keeperRoundTaken", round: 3, earlier: 1, later: 4 });
    await s.owner.mutation(api.infinidraft.draft.picks.setKeeperRound, {
      pickId: later,
      round: 1,
    });
    expect((await s.t.run((ctx) => ctx.db.get(later)))).toMatchObject({
      round: 1,
      pickInRound: 2,
      overallPick: 2,
    });

    // Moving a keeper to another team asks too, then takes the chosen round.
    const other = await s.add(s.current[2]!, 12, 3);
    expect(
      await errorData(
        s.owner.mutation(api.infinidraft.draft.picks.setKeeperTeam, {
          pickId: other,
          teamId: team,
          askOnRoundConflict: true,
        }),
      ),
    ).toMatchObject({ code: "keeperRoundTaken", round: 3, earlier: null, later: 4 });
    await s.owner.mutation(api.infinidraft.draft.picks.setKeeperTeam, {
      pickId: other,
      teamId: team,
      round: 4,
      askOnRoundConflict: true,
    });
    expect((await s.t.run((ctx) => ctx.db.get(other)))).toMatchObject({
      teamId: team,
      round: 4,
    });
  });

  it("lets a team keep one player per pick it holds in a round", async () => {
    const s = await snakeSetup();
    const [t0, t1] = [s.current[0]!, s.current[1]!];
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: s.current,
    });
    await s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
      seasonId: s.seasonId,
      round: 3,
      originalTeamId: t0,
      newTeamId: t1,
    });
    const keep = (fpid: number) =>
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: t1,
        fpid,
        round: 3,
        askOnRoundConflict: true,
      });
    const a = await keep(10);
    const b = await keep(11);
    const positions = async () =>
      (await s.t.run((ctx) => Promise.all([ctx.db.get(a), ctx.db.get(b)]))).map((p) => [
        p?.round,
        p?.pickInRound,
      ]);
    // Round 3 runs forward: team 1's traded-in pick is 1st, its own is 2nd.
    expect(await positions()).toEqual([
      [3, 1],
      [3, 2],
    ]);
    // Both picks are used now, so a third asks.
    await expect(keep(12)).rejects.toThrow(/no open pick left in round 3/);

    // A new order moves both keepers onto the team's picks in that order.
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [...s.current].reverse(),
    });
    // (A keeper already on one of them stays put.)
    expect((await positions()).map(([, pos]) => pos).sort()).toEqual([2, 3]);
  });

  it("refuses a trade or restore that leaves more keepers than picks", async () => {
    const s = await snakeSetup();
    const [t0, t1] = [s.current[0]!, s.current[1]!];
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: s.current,
    });
    await s.add(t0, 10, 3);
    // Trading away the pick its keeper uses is refused...
    await expect(
      s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
        seasonId: s.seasonId,
        round: 3,
        originalTeamId: t0,
        newTeamId: t1,
      }),
    ).rejects.toThrow(/round 3 and would hold no picks/);
    // ...and so is taking back a traded pick that a second keeper uses.
    await s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
      seasonId: s.seasonId,
      round: 2,
      originalTeamId: t0,
      newTeamId: t1,
    });
    await s.add(t1, 11, 2);
    await s.add(t1, 12, 2);
    await expect(
      s.owner.mutation(api.infinidraft.draft.pickSlots.restorePickSlot, {
        seasonId: s.seasonId,
        round: 2,
        originalTeamId: t0,
      }),
    ).rejects.toThrow(/only 1 pick/);
    const slots = await s.t.run((ctx) =>
      ctx.db
        .query("draftPickSlots")
        .withIndex("by_draft_round", (q) => q.eq("draftId", s.draftId))
        .collect(),
    );
    expect(slots.map((row) => [row.round, row.currentTeamId])).toEqual([[2, t1]]);

    // Same with no order set.
    await s.owner.mutation(api.infinidraft.draft.draftOrder.clearDraftOrder, {
      seasonId: s.seasonId,
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.pickSlots.restorePickSlot, {
        seasonId: s.seasonId,
        round: 2,
        originalTeamId: t0,
      }),
    ).rejects.toThrow(/only 1 pick/);
    // A team in a pick trade can't be deleted until the trade is undone.
    await s.t.run((ctx) =>
      ctx.db.insert("draftPickSlots", {
        draftId: s.draftId,
        round: 4,
        originalTeamId: s.current[2]!,
        currentTeamId: t1,
        updatedAt: 0,
      }),
    );
    await expect(
      s.owner.mutation(api.infinidraft.draft.teams.removeSeasonTeam, {
        teamId: s.current[2]!,
      }),
    ).rejects.toThrow(/traded draft picks/);
  });

  it("lets the order be set or fixed after the start until a real pick", async () => {
    const s = await snakeSetup();
    await s.add(s.current[1]!, 10, 3);
    await s.t.run((ctx) => ctx.db.patch(s.draftId, { startedAt: Date.now() }));
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: s.current,
    });
    const draft = await s.t.run((ctx) => ctx.db.get(s.draftId));
    expect(draft?.draftOrder).toEqual(s.current);
    // It can still be fixed until the first real pick, and the turn moves
    // to the new first team...
    await s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
      seasonId: s.seasonId,
      teamIds: [...s.current].reverse(),
    });
    const turn = await s.t.run((ctx) =>
      ctx.db
        .query("draftNominationTurns")
        .withIndex("by_draft", (q) => q.eq("draftId", s.draftId))
        .first(),
    );
    expect(turn?.currentTeamId).toBe(s.current[2]);
    // ...then it locks like any other setting after the start.
    await s.t.run((ctx) =>
      ctx.db.insert("draftPicks", {
        draftId: s.draftId,
        sequence: 99,
        fpid: 11,
        position: "RB",
        teamId: s.current[2]!,
        round: 1,
        pickInRound: 1,
        overallPick: 1,
        createdAt: 0,
      }),
    );
    await expect(
      s.owner.mutation(api.infinidraft.draft.draftOrder.setDraftOrder, {
        seasonId: s.seasonId,
        teamIds: s.current,
      }),
    ).rejects.toThrow(/first pick has been made/);
  });
});

describe("snake strategy (story 495)", () => {
  it("saves the owner's preset and reads it back", async () => {
    const s = await setup();
    expect(
      await s.owner.query(api.infinidraft.draft.setup.getSnakeStrategy, { seasonId: s.seasonId }),
    ).toBeNull();
    await s.owner.mutation(api.infinidraft.draft.setup.setSnakeStrategy, {
      seasonId: s.seasonId,
      strategy: "zeroRb",
    });
    expect(
      await s.owner.query(api.infinidraft.draft.setup.getSnakeStrategy, { seasonId: s.seasonId }),
    ).toBe("zeroRb");
  });

  it("is owner only", async () => {
    const s = await setup();
    const stranger = await s.t.run(async (ctx) => ctx.db.insert("users", {}));
    await expect(
      s.t
        .withIdentity({ subject: `${stranger}|session` })
        .mutation(api.infinidraft.draft.setup.setSnakeStrategy, {
          seasonId: s.seasonId,
          strategy: "balanced",
        }),
    ).rejects.toThrow();
  });
});
