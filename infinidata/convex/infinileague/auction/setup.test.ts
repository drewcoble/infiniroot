import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { platformLinks } from "./setup";
import { T0, setupAuction } from "./auction.testkit";

type Auction = Awaited<ReturnType<typeof setupAuction>>;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function linkSleeper(a: Auction) {
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, { sleeperLeagueId: "L1" });
  });
}

// A manager who joined team B from its link.
async function memberOf(a: Auction) {
  const memberId: Id<"users"> = await a.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    await ctx.db.insert("leagueTeamMembers", {
      seasonId: a.seasonId,
      teamId: a.teams.B!,
      userId,
      joinedAt: Date.now(),
    });
    return userId;
  });
  return a.t.withIdentity({ subject: `${memberId}|session` });
}

async function state(a: Auction) {
  return await a.owner.query(api.infinileague.auction.setup.getSetupState, {
    seasonId: a.seasonId,
  });
}

async function settingsRow(a: Auction) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
      .unique(),
  );
}

describe("platformLinks", () => {
  it("links a Yahoo league and its settings page", () => {
    expect(platformLinks({ yahooLeagueKey: "461.l.12345" })).toEqual({
      leagueUrl: "https://football.fantasysports.yahoo.com/f1/12345",
      settingsUrl: "https://football.fantasysports.yahoo.com/f1/12345/settings",
    });
  });

  it("links Sleeper and ESPN leagues", () => {
    expect(platformLinks({ sleeperLeagueId: "987" })).toEqual({
      leagueUrl: "https://sleeper.com/leagues/987",
      settingsUrl: "https://sleeper.com/leagues/987",
    });
    expect(platformLinks({ espnLeagueId: "55" })?.settingsUrl).toBe(
      "https://fantasy.espn.com/football/league/settings?leagueId=55",
    );
  });

  it("has nothing for a league with no platform or an odd Yahoo key", () => {
    expect(platformLinks({})).toBeNull();
    expect(platformLinks({ yahooLeagueKey: "not-a-key" })).toBeNull();
  });
});

describe("getSetupState", () => {
  it("starts with no step, no hand checks and the auction off", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    expect(await state(a)).toEqual({
      leagueName: "Test league",
      teamCount: 3,
      provider: "sleeper",
      leagueUrl: "https://sleeper.com/leagues/L1",
      settingsUrl: "https://sleeper.com/leagues/L1",
      faabBudget: 100,
      auctionEnabled: false,
      step: null,
      handChecks: [],
      completedAt: null,
    });
  });

  it("works before the league has a settings row", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: null });
    expect(await state(a)).toMatchObject({ step: null, auctionEnabled: false, provider: null });
  });

  it("is the commissioner's only", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const member = await memberOf(a);
    await expect(
      member.query(api.infinileague.auction.setup.getSetupState, { seasonId: a.seasonId }),
    ).rejects.toThrow();
  });
});

describe("saveSetupStep", () => {
  it("saves the step to pick up on, and the dashboard shows it", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    await a.owner.mutation(api.infinileague.auction.setup.saveSetupStep, {
      seasonId: a.seasonId,
      step: 3,
    });
    expect((await state(a)).step).toBe(3);
    const seasons = await a.owner.query(api.leagues.listMyAuctionSeasons, {});
    expect(seasons.find((s) => s._id === a.seasonId)?.setupStep).toBe(3);
  });

  it("seeds the settings row from the defaults the first time", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: null });
    await a.owner.mutation(api.infinileague.auction.setup.saveSetupStep, {
      seasonId: a.seasonId,
      step: 2,
    });
    const row = await settingsRow(a);
    expect(row).toMatchObject({ enabled: false, closeWeekday: 2, closeHour: 22, setup: { step: 2 } });
  });

  it("refuses a step outside 2 to 6", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    for (const step of [1, 7, 2.5]) {
      await expect(
        a.owner.mutation(api.infinileague.auction.setup.saveSetupStep, {
          seasonId: a.seasonId,
          step,
        }),
      ).rejects.toThrow("Setup step must be 2 to 6.");
    }
  });

  it("is the commissioner's only", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const member = await memberOf(a);
    await expect(
      member.mutation(api.infinileague.auction.setup.saveSetupStep, {
        seasonId: a.seasonId,
        step: 3,
      }),
    ).rejects.toThrow();
  });

  it("hides the step on the dashboard from managers and once the auction is on", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    await a.owner.mutation(api.infinileague.auction.setup.saveSetupStep, {
      seasonId: a.seasonId,
      step: 4,
    });
    const member = await memberOf(a);
    const memberSeasons = await member.query(api.leagues.listMyAuctionSeasons, {});
    expect(memberSeasons.find((s) => s._id === a.seasonId)?.setupStep).toBeNull();

    await a.owner.mutation(api.infinileague.auction.setup.finishSetup, { seasonId: a.seasonId });
    const seasons = await a.owner.query(api.leagues.listMyAuctionSeasons, {});
    expect(seasons.find((s) => s._id === a.seasonId)?.setupStep).toBeNull();
  });
});

describe("setSetupHandCheck", () => {
  it("records a setting checked by hand, and takes it back", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
      seasonId: a.seasonId,
      key: "lockTeams",
      checked: true,
    });
    vi.advanceTimersByTime(1000);
    await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
      seasonId: a.seasonId,
      key: "leagueRule",
      checked: true,
    });
    expect((await state(a)).handChecks).toEqual([
      { key: "lockTeams", at: T0 },
      { key: "leagueRule", at: T0 + 1000 },
    ]);

    await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
      seasonId: a.seasonId,
      key: "lockTeams",
      checked: false,
    });
    expect((await state(a)).handChecks).toEqual([{ key: "leagueRule", at: T0 + 1000 }]);
  });

  it("checking again moves the date, without a second entry", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    for (let i = 0; i < 2; i++) {
      await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
        seasonId: a.seasonId,
        key: "lockTeams",
        checked: true,
      });
      vi.advanceTimersByTime(1000);
    }
    expect((await state(a)).handChecks).toEqual([{ key: "lockTeams", at: T0 + 1000 }]);
  });

  it("refuses a key that isn't a setting name", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await expect(
      a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
        seasonId: a.seasonId,
        key: "lock teams!",
        checked: true,
      }),
    ).rejects.toThrow("Unknown setting.");
  });

  it("keeps the saved step", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await a.owner.mutation(api.infinileague.auction.setup.saveSetupStep, {
      seasonId: a.seasonId,
      step: 2,
    });
    await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
      seasonId: a.seasonId,
      key: "lockTeams",
      checked: true,
    });
    expect(await state(a)).toMatchObject({ step: 2, handChecks: [{ key: "lockTeams" }] });
  });
});

describe("finishSetup", () => {
  it("turns the auction on, last, and marks setup done", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await a.owner.mutation(api.infinileague.auction.setup.setSetupHandCheck, {
      seasonId: a.seasonId,
      key: "leagueRule",
      checked: true,
    });
    vi.advanceTimersByTime(60_000);
    await a.owner.mutation(api.infinileague.auction.setup.finishSetup, { seasonId: a.seasonId });

    const row = await settingsRow(a);
    expect(row).toMatchObject({
      enabled: true,
      enabledAt: T0 + 60_000,
      setup: {
        step: 6,
        completedAt: T0 + 60_000,
        handChecks: [{ key: "leagueRule", at: T0 }],
      },
    });
    expect(await state(a)).toMatchObject({ auctionEnabled: true, completedAt: T0 + 60_000 });
  });

  it("seeds InfiniFaab's waiver order like turning it on in Settings", async () => {
    // No InfiniFaab order yet; the platform's priority is B, C, A.
    const a = await setupAuction({
      weeklyMinutes: null,
      teams: {
        A: { providerWaiverPosition: 3 },
        B: { providerWaiverPosition: 1 },
        C: { providerWaiverPosition: 2 },
      },
    });
    await a.owner.mutation(api.infinileague.auction.setup.finishSetup, { seasonId: a.seasonId });
    const positions = await a.t.run(async (ctx) =>
      Object.fromEntries(
        (
          await ctx.db
            .query("seasonTeams")
            .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
            .collect()
        ).map((team) => [team.name, team.auctionWaiverPosition ?? null]),
      ),
    );
    expect(positions).toEqual({ A: 3, B: 1, C: 2 });
  });

  it("works with no settings row yet", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: null });
    await a.owner.mutation(api.infinileague.auction.setup.finishSetup, { seasonId: a.seasonId });
    expect(await settingsRow(a)).toMatchObject({
      enabled: true,
      closeWeekday: 2,
      setup: { step: 6, completedAt: T0 },
    });
  });

  it("is the commissioner's only", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const member = await memberOf(a);
    await expect(
      member.mutation(api.infinileague.auction.setup.finishSetup, { seasonId: a.seasonId }),
    ).rejects.toThrow();
    expect((await settingsRow(a))?.enabled).toBe(false);
  });
});

describe("recheckPlatformSettings", () => {
  function stubSleeperLeague(settings: { waiver_type: number; waiver_budget: number }) {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/league/L1")) {
        return new Response(JSON.stringify({ settings }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404, statusText: "Not Found" });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("reads the platform now and updates the settings check", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    stubSleeperLeague({ waiver_type: 0, waiver_budget: 100 });
    await a.owner.action(api.infinileague.auction.setup.recheckPlatformSettings, {
      seasonId: a.seasonId,
    });
    const before = await a.owner.query(
      api.infinileague.auction.settingsCheck.getWaiverSettingsCheck,
      { seasonId: a.seasonId },
    );
    expect(before?.needsChange).toBeGreaterThan(0);

    // The commissioner turns FAAB on, then taps I've changed it.
    vi.advanceTimersByTime(60_000);
    stubSleeperLeague({ waiver_type: 2, waiver_budget: 100 });
    const result = await a.owner.action(api.infinileague.auction.setup.recheckPlatformSettings, {
      seasonId: a.seasonId,
    });
    expect(result).toEqual({ checkedAt: T0 + 60_000 });
    const after = await a.owner.query(
      api.infinileague.auction.settingsCheck.getWaiverSettingsCheck,
      { seasonId: a.seasonId },
    );
    expect(after?.needsChange).toBe(0);
  });

  it("says to try again when the platform can't be read", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500, statusText: "Server Error" })),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      a.owner.action(api.infinileague.auction.setup.recheckPlatformSettings, {
        seasonId: a.seasonId,
      }),
    ).rejects.toThrow("Couldn't read your league's settings just now. Try again in a minute.");
    consoleError.mockRestore();
  });

  it("is the commissioner's only", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSleeper(a);
    const fetchMock = stubSleeperLeague({ waiver_type: 2, waiver_budget: 100 });
    const member = await memberOf(a);
    await expect(
      member.action(api.infinileague.auction.setup.recheckPlatformSettings, {
        seasonId: a.seasonId,
      }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("listTeamInvites", () => {
  it("marks the commissioner's own team", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const rows = await a.owner.query(api.infinileague.auction.invites.listTeamInvites, {
      seasonId: a.seasonId,
    });
    expect(rows.map((row) => [row.teamName, row.isSelf])).toEqual([
      ["A", true],
      ["B", false],
      ["C", false],
    ]);
  });
});
