import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import { remainingBudgetsByTeam } from "../../lib/faab";
import { HOUR, setupAuction, type AuctionSetup } from "../auction/auction.testkit";

// Story 140: InfiniLeague's standings FAAB column and FAAB suggestions read
// remaining FAAB from InfiniFaab's ledger when the league uses InfiniFaab,
// and budget - platform spent otherwise.

afterEach(() => {
  vi.useRealTimers();
});

async function setup(
  opts: AuctionSetup & { waiverType?: "faab" | "priority"; faabMode?: "mirrored" } = {},
) {
  const { waiverType, faabMode, ...rest } = opts;
  const a = await setupAuction({ weeklyMinutes: 60, ...rest });
  if (waiverType) {
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { waiverType });
    });
  }
  if (faabMode) {
    await a.owner.mutation(api.infinileague.auction.settings.setFaabMode, {
      seasonId: a.seasonId,
      faabMode,
    });
  }

  function letter(teamId: string) {
    return Object.entries(a.teams).find(([, id]) => id === teamId)![0];
  }

  // Standings FAAB by team letter.
  async function standings() {
    const rows = await a.owner.query(api.infinileague.season.standings.getStandings, {
      seasonId: a.seasonId,
    });
    return Object.fromEntries(
      rows.map((row) => [
        letter(row.teamId),
        { faabRemaining: row.faabRemaining, waiverPosition: row.waiverPosition },
      ]),
    );
  }

  async function standingsFaab() {
    const rows = await standings();
    return Object.fromEntries(Object.entries(rows).map(([team, row]) => [team, row.faabRemaining]));
  }

  // InfiniFaab Dashboard FAAB by team letter.
  async function dashboard() {
    const rows = await a.owner.query(api.infinileague.auction.bids.getAuctionDashboard, {
      seasonId: a.seasonId,
    });
    return Object.fromEntries(rows.map((row) => [letter(row.teamId), row.faabRemaining]));
  }

  // The FAAB suggestions' per-team budgets by team letter.
  async function suggestionBudgets() {
    return await a.t.run(async (ctx) => {
      const season = (await ctx.db.get(a.seasonId))!;
      const teams = await ctx.db
        .query("seasonTeams")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .collect();
      const budgets = await remainingBudgetsByTeam(ctx, season, teams);
      return Object.fromEntries(teams.map((team) => [team.name, budgets.get(team._id)]));
    });
  }

  async function sync(team: string, faabSpent: number) {
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      fpids: [],
      faabSpent,
    });
  }

  return { ...a, standings, standingsFaab, dashboard, suggestionBudgets, sync };
}

describe("InfiniFaab-only league", () => {
  const teams = {
    A: { waiverPosition: 3, providerWaiverPosition: 3, faabUsed: 10, platformSpent: 40 },
    B: { waiverPosition: 1, providerWaiverPosition: 1, platformSpent: 5 },
    C: { waiverPosition: 2, providerWaiverPosition: 2, faabBudgetOverride: 50 },
  };

  it("standings match the Dashboard for every team, ignoring platform spent", async () => {
    const a = await setup({ teams, settings: { enabled: true }, waiverType: "faab" });
    expect(await a.standingsFaab()).toEqual({ A: 90, B: 100, C: 50 });
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
    expect(await a.suggestionBudgets()).toEqual({ A: 90, B: 100, C: 50 });
  });

  it("shows FAAB, not the platform's waiver spot, when the platform's FAAB is off", async () => {
    const a = await setup({ teams, settings: { enabled: true }, waiverType: "priority" });
    const rows = await a.standings();
    expect(rows.A).toEqual({ faabRemaining: 90, waiverPosition: undefined });
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
  });

  it("never moves as bids come in; a closed run's win comes off both", async () => {
    const a = await setup({ teams, settings: { enabled: true } });
    await a.bid("A", 1, 60);
    await a.bid("B", 1, 19); // A leads at $20
    await a.bid("C", 2, 30);
    expect(await a.standingsFaab()).toEqual({ A: 90, B: 100, C: 50 });
    expect(await a.suggestionBudgets()).toEqual({ A: 90, B: 100, C: 50 });

    await a.advance(HOUR);
    // A won at $20 (never its $60 max), C at the starting $1.
    expect(await a.standingsFaab()).toEqual({ A: 70, B: 100, C: 49 });
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
    expect(await a.suggestionBudgets()).toEqual({ A: 70, B: 100, C: 49 });
  });

  it("follows commissioner adjustments", async () => {
    const a = await setup({ teams, settings: { enabled: true } });
    await a.owner.mutation(api.infinileague.auction.ledger.adjustFaab, {
      seasonId: a.seasonId,
      teamId: a.teams.B!,
      amount: -25,
      note: "Traded FAAB to A",
    });
    expect((await a.standingsFaab()).B).toBe(75);
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
  });
});

describe("mirrored league", () => {
  const teams = {
    A: { waiverPosition: 3, platformSpent: 20 },
    B: { waiverPosition: 1, platformSpent: 0 },
  };

  it("matches the Dashboard: platform spent plus awards not on the platform yet", async () => {
    const a = await setup({
      teams,
      settings: { enabled: true },
      faabMode: "mirrored",
      waiverType: "faab",
    });
    expect(await a.standingsFaab()).toEqual({ A: 80, B: 100 });

    await a.bid("A", 1, 60);
    await a.bid("B", 1, 14); // A wins at $15
    await a.advance(HOUR);
    expect(await a.standingsFaab()).toEqual({ A: 65, B: 100 });
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
    expect(await a.suggestionBudgets()).toEqual({ A: 65, B: 100 });

    // The platform catches up: the award settles, never counted twice.
    await a.sync("A", 35);
    expect(await a.standingsFaab()).toEqual({ A: 65, B: 100 });
    expect(await a.standingsFaab()).toEqual(await a.dashboard());
  });
});

describe("league without InfiniFaab", () => {
  const teams = {
    A: { providerWaiverPosition: 2, faabUsed: 10, platformSpent: 40 },
    B: { providerWaiverPosition: 1, platformSpent: 120 },
  };

  it("keeps budget minus platform spent when InfiniFaab was never set up", async () => {
    const a = await setup({ teams, settings: null, weeklyMinutes: null, waiverType: "faab" });
    expect(await a.standingsFaab()).toEqual({ A: 60, B: -20 });
    // Suggestions floor a team at $0, as before.
    expect(await a.suggestionBudgets()).toEqual({ A: 60, B: 0 });
  });

  it("keeps budget minus platform spent while the auction is turned off", async () => {
    const a = await setup({
      teams,
      settings: { enabled: false },
      weeklyMinutes: null,
      waiverType: "faab",
    });
    expect(await a.standingsFaab()).toEqual({ A: 60, B: -20 });
    expect(await a.suggestionBudgets()).toEqual({ A: 60, B: 0 });
  });

  it("keeps the platform's waiver spot for a priority league", async () => {
    const a = await setup({ teams, settings: null, weeklyMinutes: null, waiverType: "priority" });
    const rows = await a.standings();
    expect(rows.A).toEqual({ faabRemaining: undefined, waiverPosition: 2 });
    expect(rows.B).toEqual({ faabRemaining: undefined, waiverPosition: 1 });
  });
});
