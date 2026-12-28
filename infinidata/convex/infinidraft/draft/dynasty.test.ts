import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { sleeperLeagueType, type SleeperLeagueSettings } from "../../sleeper/league";
import { applyDynastyValues, fantasyCalcKey } from "../../lib/dynastyValues";
import { endOfSeasonRosters } from "./carried";

/**
 * Story 477: dynasty leagues - the type survives imports and new seasons,
 * taxi players are told apart from IR, rosters carry over and stay off the
 * draft board, and values come from FantasyCalc's dynasty numbers.
 */

const newTest = () => convexTest(schema, modules);

const ROSTER = {
  QB: 1,
  RB: 2,
  WR: 0,
  TE: 0,
  DST: 0,
  K: 0,
  FLEX: 0,
  SUPERFLEX: 0,
  BENCH: 0,
};

const PLAYERS = [
  { fpid: 101, position: "QB" as const, points: 300, name: "Vet Quarterback" },
  { fpid: 102, position: "QB" as const, points: 250, name: "Young Quarterback" },
  { fpid: 103, position: "QB" as const, points: 200, name: "Third Quarterback" },
  { fpid: 201, position: "RB" as const, points: 250, name: "Old Back" },
  { fpid: 202, position: "RB" as const, points: 220, name: "Rookie Back" },
  { fpid: 203, position: "RB" as const, points: 180, name: "Mid Back" },
  { fpid: 204, position: "RB" as const, points: 150, name: "Deep Back" },
  { fpid: 205, position: "RB" as const, points: 100, name: "Waiver Back" },
];

async function setup(leagueType: "redraft" | "dynasty" = "dynasty") {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Dynasty league",
      createdAt: 0,
    });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2026",
      teamCount: 2,
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      leagueType,
      taxiSlots: 2,
      createdAt: 0,
    });
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2026",
      status: "pre_draft",
      createdAt: 0,
    });
    const teamA = await ctx.db.insert("seasonTeams", {
      seasonId,
      name: "Alpha",
      isSelf: true,
      order: 0,
      createdAt: 0,
    });
    const teamB = await ctx.db.insert("seasonTeams", {
      seasonId,
      name: "Bravo",
      isSelf: false,
      order: 1,
      createdAt: 0,
    });
    for (const p of PLAYERS) {
      await ctx.db.insert("players", {
        fpid: p.fpid,
        name: p.name,
        position: p.position,
        team: "KC",
        updatedAt: 0,
      });
      await ctx.db.insert("projections", {
        fpid: p.fpid,
        season: "2026",
        week: "0",
        position: p.position,
        name: p.name,
        team: "KC",
        pointsStd: p.points,
        pointsHalf: p.points,
        pointsPpr: p.points,
        stats: {},
        fetchedAt: 0,
      });
    }
    // Alpha has a QB and a taxi rookie back; Bravo has an IR back.
    await ctx.db.insert("rosterPlayers", { seasonId, teamId: teamA, fpid: 101, syncedAt: 0 });
    await ctx.db.insert("rosterPlayers", {
      seasonId,
      teamId: teamA,
      fpid: 202,
      syncedAt: 0,
      reserve: true,
      taxi: true,
    });
    await ctx.db.insert("rosterPlayers", {
      seasonId,
      teamId: teamB,
      fpid: 201,
      syncedAt: 0,
      reserve: true,
    });
    return { userId, leagueId, seasonId, draftId, teamA, teamB };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  return { t, owner, ...ids };
}

const SCORING = { scoring: "PPR" as const, teScoring: "NONE" as const, sixPointPassTds: false };

describe("Sleeper's league type", () => {
  const withType = (type?: number) =>
    ({ settings: type === undefined ? {} : { type } }) as SleeperLeagueSettings;
  it("reads dynasty and guillotine, and everything else as redraft", () => {
    expect(sleeperLeagueType(withType(2))).toBe("dynasty");
    expect(sleeperLeagueType(withType(3))).toBe("guillotine");
    expect(sleeperLeagueType(withType(1))).toBe("redraft");
    expect(sleeperLeagueType(withType(0))).toBe("redraft");
    expect(sleeperLeagueType(withType())).toBe("redraft");
  });
});

describe("roster sync", () => {
  it("marks taxi players apart from IR, and updates the flag when one moves", async () => {
    const s = await setup();
    await s.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: s.seasonId,
      teamId: s.teamA,
      fpids: [101, 202, 203],
      reserveFpids: [202, 203],
      taxiFpids: [202],
    });
    let rows = await s.t.run((ctx) =>
      ctx.db.query("rosterPlayers").withIndex("by_team", (q) => q.eq("teamId", s.teamA)).collect(),
    );
    const flags = (fpid: number) => {
      const row = rows.find((r) => r.fpid === fpid);
      return { reserve: row?.reserve === true, taxi: row?.taxi === true };
    };
    expect(flags(101)).toEqual({ reserve: false, taxi: false });
    expect(flags(202)).toEqual({ reserve: true, taxi: true });
    expect(flags(203)).toEqual({ reserve: true, taxi: false });

    // The rookie comes up from the taxi squad.
    await s.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: s.seasonId,
      teamId: s.teamA,
      fpids: [101, 202, 203],
      reserveFpids: [203],
      taxiFpids: [],
    });
    rows = await s.t.run((ctx) =>
      ctx.db.query("rosterPlayers").withIndex("by_team", (q) => q.eq("teamId", s.teamA)).collect(),
    );
    expect(flags(202)).toEqual({ reserve: false, taxi: false });
  });

  it("sets dynasty and the taxi size from Sleeper, and never turns a league back to redraft", async () => {
    const s = await setup("redraft");
    await s.t.mutation(internal.rosterSync.updateSeasonWaiverSettings, {
      seasonId: s.seasonId,
      waiverType: "faab",
      leagueType: "dynasty",
      taxiSlots: 3,
    });
    let season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.leagueType).toBe("dynasty");
    expect(season?.taxiSlots).toBe(3);
    // A later sync that reads no type leaves dynasty alone.
    await s.t.mutation(internal.rosterSync.updateSeasonWaiverSettings, {
      seasonId: s.seasonId,
      waiverType: "faab",
    });
    season = await s.t.run((ctx) => ctx.db.get(s.seasonId));
    expect(season?.leagueType).toBe("dynasty");
  });
});

describe("carried rosters", () => {
  it("lists every team's carried players, named, with taxi and IR", async () => {
    const s = await setup();
    const carried = await s.owner.query(api.infinidraft.draft.carried.listCarriedPlayers, {
      seasonId: s.seasonId,
    });
    expect(carried.map((p) => [p.fpid, p.taxi, p.reserve, p.name]).sort()).toEqual([
      [101, false, false, "Vet Quarterback"],
      [201, false, true, "Old Back"],
      [202, true, false, "Rookie Back"],
    ]);
  });

  it("has none in a redraft league, whatever the in-season rosters hold", async () => {
    const s = await setup("redraft");
    expect(
      await s.owner.query(api.infinidraft.draft.carried.listCarriedPlayers, {
        seasonId: s.seasonId,
      }),
    ).toEqual([]);
    expect(
      await s.owner.query(api.infinidraft.draft.carried.listCarriedFpids, {
        seasonId: s.seasonId,
      }),
    ).toEqual([]);
  });

  it("keeps carried players off the board, and refuses to draft or keep them", async () => {
    const s = await setup();
    const { values } = await s.owner.query(api.draftValues.getDraftValues, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    const onBoard = new Set(values.map((row) => row.fpid));
    expect(onBoard.has(101)).toBe(false);
    expect(onBoard.has(201)).toBe(false);
    expect(onBoard.has(202)).toBe(false);
    expect(onBoard.has(102)).toBe(true);

    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.nominate, {
        seasonId: s.seasonId,
        fpid: 202,
      }),
    ).rejects.toThrow("dynasty roster");
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: s.teamB,
        fpid: 101,
        price: 10,
      }),
    ).rejects.toThrow("dynasty roster");
    // Anyone else can still go on the block.
    await s.owner.mutation(api.infinidraft.draft.picks.nominate, {
      seasonId: s.seasonId,
      fpid: 102,
    });
  });

  it("keeps a player drafted in this draft a pick, not carried, after a roster sync", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("draftPicks", {
        draftId: s.draftId,
        sequence: 1,
        fpid: 102,
        position: "QB",
        teamId: s.teamB,
        price: 20,
        createdAt: 0,
      });
      // The next sync brings the pick onto Bravo's roster.
      await ctx.db.insert("rosterPlayers", {
        seasonId: s.seasonId,
        teamId: s.teamB,
        fpid: 102,
        syncedAt: 0,
      });
    });
    const carried = await s.owner.query(api.infinidraft.draft.carried.listCarriedPlayers, {
      seasonId: s.seasonId,
    });
    expect(carried.some((p) => p.fpid === 102)).toBe(false);
    const { values } = await s.owner.query(api.draftValues.getDraftValues, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(values.some((row) => row.fpid === 102)).toBe(true);
  });

  it("lets a redraft league draft a player its in-season rosters hold", async () => {
    const s = await setup("redraft");
    const { values } = await s.owner.query(api.draftValues.getDraftValues, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(values.some((row) => row.fpid === 101)).toBe(true);
    await s.owner.mutation(api.infinidraft.draft.picks.nominate, {
      seasonId: s.seasonId,
      fpid: 101,
    });
  });

  it("clears the cached values when the league turns dynasty", async () => {
    const s = await setup("redraft");
    await s.t.run(async (ctx) => {
      await ctx.db.insert("draftValueSets", {
        draftId: s.draftId,
        week: "0",
        scoring: "PPR",
        teScoring: "NONE",
        sixPointPassTds: false,
        rows: [],
        computedAt: 0,
      });
    });
    await s.owner.mutation(api.infinidraft.draft.setup.setLeagueKind, {
      seasonId: s.seasonId,
      kind: "dynasty",
    });
    const cached = await s.t.run((ctx) => ctx.db.query("draftValueSets").collect());
    expect(cached).toHaveLength(0);
    // ...and rebuilds them right after, without the carried players.
    await s.t.finishAllScheduledFunctions(() => {});
    const rebuilt = await s.t.run((ctx) => ctx.db.query("draftValueSets").collect());
    expect(rebuilt).toHaveLength(1);
    expect(rebuilt[0]!.rows.some((row) => row.fpid === 101)).toBe(false);
  });
});

describe("a dynasty league's next season", () => {
  it("keeps the type, the taxi size and every roster", async () => {
    const s = await setup();
    const nextId = await s.owner.mutation(api.infinidraft.draft.history.createNextSeason, {
      id: s.seasonId,
      season: "2027",
      name: "Dynasty league",
    });
    const next = await s.t.run((ctx) => ctx.db.get(nextId));
    expect(next?.leagueType).toBe("dynasty");
    expect(next?.taxiSlots).toBe(2);
    const carried = await s.owner.query(api.infinidraft.draft.carried.listCarriedPlayers, {
      seasonId: nextId,
    });
    const teams = await s.t.run((ctx) =>
      ctx.db.query("seasonTeams").withIndex("by_season", (q) => q.eq("seasonId", nextId)).collect(),
    );
    const nameOf = (id: Id<"seasonTeams">) => teams.find((t) => t._id === id)?.name;
    expect(carried.map((p) => [nameOf(p.teamId), p.fpid, p.taxi, p.reserve]).sort()).toEqual([
      ["Alpha", 101, false, false],
      ["Alpha", 202, true, false],
      ["Bravo", 201, false, true],
    ]);
  });

  it("carries last season's draft when the league has no synced rosters", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("rosterPlayers").collect()) {
        await ctx.db.delete(row._id);
      }
      await ctx.db.insert("draftPicks", {
        draftId: s.draftId,
        sequence: 1,
        fpid: 103,
        position: "QB",
        teamId: s.teamB,
        price: 4,
        createdAt: 0,
      });
    });
    const nextId = await s.owner.mutation(api.infinidraft.draft.history.createNextSeason, {
      id: s.seasonId,
      season: "2027",
      name: "Dynasty league",
    });
    const carried = await s.owner.query(api.infinidraft.draft.carried.listCarriedFpids, {
      seasonId: nextId,
    });
    expect(carried).toEqual([103]);
  });

  it("carries nothing for a redraft league", async () => {
    const s = await setup("redraft");
    const nextId = await s.owner.mutation(api.infinidraft.draft.history.createNextSeason, {
      id: s.seasonId,
      season: "2027",
      name: "Dynasty league",
    });
    const rows = await s.t.run((ctx) =>
      ctx.db.query("rosterPlayers").withIndex("by_season", (q) => q.eq("seasonId", nextId)).collect(),
    );
    expect(rows).toHaveLength(0);
  });
});

describe("dynasty values", () => {
  it("ranks and prices a dynasty league's board by FantasyCalc's dynasty values", async () => {
    const s = await setup();
    // FantasyCalc likes the young QB and the deep back more than projections do.
    await s.t.run(async (ctx) => {
      await ctx.db.insert("fantasyCalcValues", {
        key: fantasyCalcKey({ teams: 2, qbs: 1, ppr: 1, dynasty: true }),
        fetchedAt: Date.now(),
        values: [
          { fpid: 102, value: 6000 },
          { fpid: 103, value: 1000 },
          { fpid: 203, value: 2000 },
          { fpid: 204, value: 4000 },
          { fpid: 205, value: 500 },
        ],
      });
    });
    const { values } = await s.owner.query(api.draftValues.getDraftValues, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    const row = (fpid: number) => values.find((r) => r.fpid === fpid)!;
    expect(row(204).dollarValue).toBeGreaterThan(row(203).dollarValue);
    expect(row(204).positionRank).toBe(1);
    expect(row(204).dynastyValue).toBe(4000);
    // The redraft dollars stay alongside for the popover and Win now.
    expect(row(203).redraftDollarValue).toBeGreaterThan(row(204).redraftDollarValue!);
  });

  it("tiers the board on dynasty value, with this season's numbers kept for Win now", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("fantasyCalcValues", {
        key: fantasyCalcKey({ teams: 2, qbs: 1, ppr: 1, dynasty: true }),
        fetchedAt: Date.now(),
        values: [
          { fpid: 203, value: 1000 },
          { fpid: 204, value: 4000 },
          { fpid: 205, value: 3500 },
        ],
      });
    });
    const { rows } = await s.owner.query(api.infinidraft.draft.board.getDraftBoard, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    const backs = rows.filter((row) => row.position === "RB");
    // Dynasty order: the deep back first, the waiver back (no ADP, but
    // FantasyCalc values him) second.
    expect(backs.map((row) => row.fpid)).toEqual([204, 205, 203]);
    const mid = backs.find((row) => row.fpid === 203)!;
    expect(mid.winNow?.dollarValue).toBe(mid.redraftDollarValue);
    expect(mid.winNow?.positionRank).toBe(1);
  });

  it("has no Win now numbers in a redraft league", async () => {
    const s = await setup("redraft");
    const { rows } = await s.owner.query(api.infinidraft.draft.board.getDraftBoard, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(rows.every((row) => !("winNow" in row))).toBe(true);
  });

  it("spots a league whose values predate a pull another league fetched", async () => {
    const s = await setup();
    const key = fantasyCalcKey({ teams: 2, qbs: 1, ppr: 1, dynasty: true });
    // This league cached its values (redraft, no pull yet)...
    await s.t.mutation(internal.draftValues.refreshDraftValues, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    const state = () =>
      s.t.query(internal.infinidraft.draft.dynastyValues.getDynastyCacheState, {
        seasonId: s.seasonId,
        key,
      });
    expect(await state()).toEqual({ age: null, valuesBehind: false });
    // ...then a league with the same settings fetched the shared pull.
    await s.t.run(async (ctx) => {
      await ctx.db.insert("fantasyCalcValues", {
        key,
        fetchedAt: Date.now() + 1,
        values: [{ fpid: 204, value: 4000 }],
      });
    });
    expect((await state()).valuesBehind).toBe(true);
    await s.t.mutation(internal.infinidraft.draft.dynastyValues.invalidateForDynastyValues, {
      seasonId: s.seasonId,
    });
    await s.t.finishAllScheduledFunctions(() => {});
    expect((await state()).valuesBehind).toBe(false);
  });

  it("uses the redraft values until the first dynasty pull lands", async () => {
    const s = await setup();
    const { values } = await s.owner.query(api.draftValues.getDraftValues, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(values.every((row) => row.redraftDollarValue === undefined)).toBe(true);
  });

  it("splits the spendable dollars by value over replacement, and leaves K and DST on redraft", () => {
    const rows = [
      { fpid: 1, position: "RB", points: 200, positionRank: 1, valueOverReplacement: 50, dollarValue: 40 },
      { fpid: 2, position: "RB", points: 150, positionRank: 2, valueOverReplacement: 0, dollarValue: 10 },
      { fpid: 3, position: "WR", points: 100, positionRank: 1, valueOverReplacement: 20, dollarValue: 20 },
      { fpid: 4, position: "WR", points: 50, positionRank: 2, valueOverReplacement: -5, dollarValue: 1 },
      { fpid: 5, position: "K", points: 120, positionRank: 1, valueOverReplacement: 10, dollarValue: 3 },
    ];
    const out = applyDynastyValues(
      rows,
      new Map([
        [1, 1000],
        [2, 3000],
        [3, 2000],
        [4, 100],
      ]),
      {
        rosterSlots: { ...ROSTER, QB: 0, RB: 1, WR: 1, K: 1 },
        teamCount: 1,
        totalDraftDollars: 100,
        draftableSpots: 3,
      },
    );
    const byFpid = new Map(out.map((r) => [r.fpid, r]));
    // Two priced spots: the 3000 and 2000 players; 1000 is replacement.
    expect(byFpid.get(2)!.valueOverReplacement).toBe(2000);
    expect(byFpid.get(1)!.valueOverReplacement).toBe(0);
    expect(byFpid.get(2)!.positionRank).toBe(1);
    // $100 - 3 spots - the kicker's $2 above $1 = $95, split 2000:1000.
    expect(byFpid.get(2)!.dollarValue).toBeCloseTo(1 + 95 * (2 / 3));
    expect(byFpid.get(3)!.dollarValue).toBeCloseTo(1 + 95 * (1 / 3));
    expect(byFpid.get(1)!.dollarValue).toBe(1);
    expect(byFpid.get(5)).toMatchObject({ dollarValue: 3, dynastyValue: null, redraftDollarValue: 3 });
    expect(byFpid.get(4)!.redraftDollarValue).toBe(1);
  });
});

describe("end-of-season rosters", () => {
  it("prefers synced rosters, and falls back to the draft's picks", () => {
    const teamA = "a" as Id<"seasonTeams">;
    const teamB = "b" as Id<"seasonTeams">;
    const fromRosters = endOfSeasonRosters(
      [
        { teamId: teamA, fpid: 1, reserve: true, taxi: true },
        { teamId: teamA, fpid: 2 },
      ],
      [{ teamId: teamB, fpid: 9 }],
      true,
    );
    expect([...fromRosters.keys()]).toEqual([teamA]);
    expect(fromRosters.get(teamA)).toEqual([
      { fpid: 1, reserve: true, taxi: true },
      { fpid: 2, reserve: false, taxi: false },
    ]);
    const fromPicks = endOfSeasonRosters(
      [],
      [
        { teamId: teamB, fpid: 9 },
        { teamId: teamB, fpid: 9 },
      ],
      true,
    );
    expect(fromPicks.get(teamB)).toEqual([{ fpid: 9, reserve: false, taxi: false }]);
    // A league set up here keeps what it carried in plus this season's picks.
    const handBuilt = endOfSeasonRosters(
      [{ teamId: teamA, fpid: 1, reserve: true, taxi: true }],
      [
        { teamId: teamA, fpid: 1 },
        { teamId: teamA, fpid: 7 },
      ],
      false,
    );
    expect(handBuilt.get(teamA)).toEqual([
      { fpid: 1, reserve: true, taxi: true },
      { fpid: 7, reserve: false, taxi: false },
    ]);
  });
});
