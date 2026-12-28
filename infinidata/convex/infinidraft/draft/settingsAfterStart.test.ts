import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 491 (warn, not lock): after the draft starts, league settings can
 * still change, except where the picks already made can't fit them.
 */

const newTest = () => convexTest(schema, modules);

// 2 roster spots per team (QB + one bench), 3 teams.
const ROSTER = {
  QB: 1,
  RB: 0,
  WR: 0,
  TE: 0,
  DST: 0,
  K: 0,
  FLEX: 0,
  SUPERFLEX: 0,
  BENCH: 1,
};

async function setup(draftType: "auction" | "snake" = "auction") {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "After start",
      createdAt: 0,
    });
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
      createdAt: 0,
    });
    const team = (name: string, order: number) =>
      ctx.db.insert("seasonTeams", { seasonId, name, isSelf: order === 0, order, createdAt: 0 });
    const teams = [await team("Champs", 0), await team("Tomb", 1), await team("Moon River", 2)];
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "in_progress",
      startedAt: 1,
      startedBy: "scheduled",
      ...(draftType === "snake" ? { draftOrder: teams } : {}),
      createdAt: 0,
    });
    for (const fpid of [101, 102, 103, 104]) {
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position: "QB",
        team: null,
        updatedAt: 0,
      });
    }
    return { userId, seasonId, draftId, teams };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  let sequence = 0;
  const addPick = (
    teamId: Id<"seasonTeams">,
    fpid: number,
    extra: { price?: number; round?: number; pickInRound?: number; isKeeper?: boolean } = {},
  ) =>
    t.run(async (ctx) =>
      ctx.db.insert("draftPicks", {
        draftId: ids.draftId,
        sequence: ++sequence,
        fpid,
        position: "QB",
        teamId,
        createdAt: 0,
        ...extra,
      }),
    );
  const season = () => t.run(async (ctx) => ctx.db.get(ids.seasonId));
  const draft = () => t.run(async (ctx) => ctx.db.get(ids.draftId));
  const updateSeason = async (patch: { salaryCap?: number; bench?: number; teamCount?: number }) => {
    const current = (await season())!;
    return owner.mutation(api.leagues.updateSeason, {
      id: ids.seasonId,
      name: "After start",
      teamCount: patch.teamCount ?? current.teamCount,
      salaryCap: patch.salaryCap ?? current.salaryCap,
      scoring: current.scoring,
      teScoring: current.teScoring ?? "NONE",
      sixPointPassTds: current.sixPointPassTds ?? false,
      rosterSlots: { ...current.rosterSlots, BENCH: patch.bench ?? current.rosterSlots.BENCH },
      flexPositions: current.flexPositions,
      superflexPositions: current.superflexPositions,
    });
  };
  return { t, owner, ...ids, addPick, season, draft, updateSeason };
}

describe("budget after the start", () => {
  it("can go down to the most a team has spent, not below, and names the team", async () => {
    const s = await setup();
    await s.addPick(s.teams[1]!, 101, { price: 150 });
    await expect(s.updateSeason({ salaryCap: 140 })).rejects.toThrow(
      /Tomb has already spent \$150, so the budget can't go below \$150/,
    );
    await s.updateSeason({ salaryCap: 150 });
    expect((await s.season())?.salaryCap).toBe(150);
  });

  it("ignores a team with its own budget", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => ctx.db.patch(s.teams[1]!, { salaryCapOverride: 300 }));
    await s.addPick(s.teams[1]!, 101, { price: 250 });
    await s.updateSeason({ salaryCap: 100 });
    expect((await s.season())?.salaryCap).toBe(100);
  });

  it("refuses a team budget below what that team spent", async () => {
    const s = await setup();
    await s.addPick(s.teams[2]!, 101, { price: 60 });
    await expect(
      s.owner.mutation(api.infinidraft.draft.teams.setTeamSalaryCap, {
        teamId: s.teams[2]!,
        salaryCap: 50,
      }),
    ).rejects.toThrow(/Moon River has already spent \$60/);
  });
});

describe("roster spots after the start", () => {
  it("can't go below the most players a team has", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 1 });
    await s.addPick(s.teams[0]!, 102, { price: 1 });
    await expect(s.updateSeason({ bench: 0 })).rejects.toThrow(
      /Champs already has 2 players, so roster spots can't go below 2/,
    );
  });

  it("reopens a finished draft when a bench spot is added", async () => {
    const s = await setup();
    let fpid = 101;
    for (const teamId of s.teams) {
      await s.addPick(teamId, fpid++, { price: 1 });
      await s.addPick(teamId, fpid++, { price: 1 });
    }
    // Every team full: 3 teams x 2 spots.
    await s.updateSeason({});
    expect((await s.draft())?.status).toBe("complete");
    await s.updateSeason({ bench: 2 });
    expect((await s.draft())?.status).toBe("in_progress");
  });

  it("can't drop a snake round that has a traded pick", async () => {
    const s = await setup("snake");
    await s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
      seasonId: s.seasonId,
      round: 3,
      originalTeamId: s.teams[0]!,
      newTeamId: s.teams[1]!,
    });
    await s.updateSeason({ bench: 2 });
    await expect(s.updateSeason({ bench: 1 })).rejects.toThrow(
      /Round 3 has a traded or forfeited pick/,
    );
  });
});

describe("hard stops at the first real pick", () => {
  it("lets teams change after the start until a real pick", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.teams.addSeasonTeam, {
      seasonId: s.seasonId,
      name: "Late Team",
    });
    expect((await s.season())?.teamCount).toBe(4);
    await s.addPick(s.teams[0]!, 101, { price: 5 });
    await expect(
      s.owner.mutation(api.infinidraft.draft.teams.addSeasonTeam, {
        seasonId: s.seasonId,
        name: "Too Late",
      }),
    ).rejects.toThrow(/first pick has been made, so the team count can't change now/);
  });

  it("keeps the draft type after a real pick", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 5 });
    await expect(
      s.owner.mutation(api.leagues.setDraftType, { id: s.seasonId, draftType: "snake" }),
    ).rejects.toThrow(/first pick has been made, so the draft type can't change now/);
  });

  it("only trades snake picks in rounds the draft hasn't reached", async () => {
    const s = await setup("snake");
    await s.updateSeason({ bench: 2 });
    await s.addPick(s.teams[0]!, 101, { round: 1, pickInRound: 1 });
    await expect(
      s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
        seasonId: s.seasonId,
        round: 1,
        originalTeamId: s.teams[2]!,
        newTeamId: s.teams[1]!,
      }),
    ).rejects.toThrow(/reached round 1/);
    await s.owner.mutation(api.infinidraft.draft.pickSlots.tradePickSlot, {
      seasonId: s.seasonId,
      round: 2,
      originalTeamId: s.teams[2]!,
      newTeamId: s.teams[1]!,
    });
  });
});

describe("keepers after the start", () => {
  it("can be added if they fit the team's roster and budget", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.teams[1]!,
      fpid: 101,
      price: 20,
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: s.teams[1]!,
        fpid: 102,
        price: 190,
      }),
    ).rejects.toThrow(/Tomb has \$180 left/);
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.teams[1]!,
      fpid: 102,
      price: 10,
    });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: s.teams[1]!,
        fpid: 103,
        price: 1,
      }),
    ).rejects.toThrow(/Tomb's roster is full/);
  });

  it("can be removed after the start", async () => {
    const s = await setup();
    const pickId = await s.addPick(s.teams[0]!, 101, { price: 10, isKeeper: true });
    await s.owner.mutation(api.infinidraft.draft.picks.removeKeeper, { pickId });
    expect(await s.t.run(async (ctx) => ctx.db.get(pickId))).toBeNull();
  });
});

describe("review fixes", () => {
  it("won't keep the player who is on the auction block", async () => {
    const s = await setup();
    await s.t.run(async (ctx) =>
      ctx.db.insert("draftNominations", {
        draftId: s.draftId,
        fpid: 101,
        position: "QB",
        nominatingTeamId: s.teams[0]!,
        currentBid: 1,
        createdAt: 0,
      }),
    );
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: s.teams[1]!,
        fpid: 101,
        price: 10,
      }),
    ).rejects.toThrow(/on the block/);
  });

  it("can't drop roster spots below a snake keeper's round", async () => {
    const s = await setup("snake");
    await s.updateSeason({ bench: 2 });
    await s.addPick(s.teams[0]!, 101, { round: 3, isKeeper: true });
    await expect(s.updateSeason({ bench: 1 })).rejects.toThrow(/A keeper is in round 3/);
  });

  it("keeps a snake keeper in a round the draft has reached", async () => {
    const s = await setup("snake");
    const keeperId = await s.addPick(s.teams[0]!, 101, { round: 1, pickInRound: 1, isKeeper: true });
    await s.addPick(s.teams[1]!, 102, { round: 1, pickInRound: 2 });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.removeKeeper, { pickId: keeperId }),
    ).rejects.toThrow(/keepers in round 1 stay where they are/);
  });
});
