import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import {
  countNeedsChange,
  evaluateWaiverSettings,
  sameReadings,
  type WaiverReadings,
  type WaiverSettingsInput,
} from "../../lib/waiverSettingsCheck";
import { mapYahooWaiverReadings } from "../../infinidraft/yahoo/leagueSettingsMapping";
import { mapSleeperWaiverReadings } from "../../sleeper/leagueSettingsMapping";
import { mapEspnWaiverReadings } from "../../espn/leagueSettingsMapping";
import { MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The decided Yahoo settings (story 85, comment 186), as Yahoo's codes.
const YAHOO_RECOMMENDED: WaiverReadings = {
  usesFaab: true,
  waiverRule: "gametime",
  waiverDays: 2,
  waiverTypeCode: "FR",
  postDraftPlayers: "W",
  maxTeamFaabLeft: 100,
};

function yahoo(readings: WaiverReadings | null, extra: Partial<WaiverSettingsInput> = {}) {
  return evaluateWaiverSettings({
    provider: "yahoo",
    readings,
    infiniFaabBudget: 100,
    faabMode: "infinifaab",
    ...extra,
  });
}

function byKey(checks: ReturnType<typeof evaluateWaiverSettings>) {
  return Object.fromEntries(checks.map((check) => [check.key, check]));
}

describe("evaluateWaiverSettings: Yahoo", () => {
  it("passes the recommended settings, leaving what it can't read to the commissioner", () => {
    const checks = byKey(yahoo(YAHOO_RECOMMENDED));
    expect(checks.waiverRule).toMatchObject({
      label: "Waiver Rule",
      recommended: "Game Time - Tuesday",
      current: "Game Time - Tuesday",
      status: "ok",
    });
    expect(checks.waiverDays).toMatchObject({ current: "2 days", status: "ok" });
    expect(checks.postDraft).toMatchObject({ current: "Follow Waiver Rules", status: "ok" });
    expect(checks.faabBudget).toMatchObject({ recommended: "$100", current: "$100", status: "ok" });
    // FAB is on; which tiebreak Yahoo's code means isn't known.
    expect(checks.waiverPriority).toMatchObject({
      recommended: "FAB w/ Continual rolling list tiebreak",
      current: 'FAB on (Yahoo reports "FR")',
      status: "confirmByHand",
    });
    expect(checks.lockTeams).toMatchObject({ current: null, status: "confirmByHand" });
    expect(checks.leagueRule).toMatchObject({ current: null, status: "confirmByHand" });
    expect(countNeedsChange(Object.values(checks))).toBe(0);
  });

  it("flags settings that drifted", () => {
    const checks = byKey(
      yahoo({ usesFaab: false, waiverRule: "continuous", waiverDays: 7, postDraftPlayers: "FA" }),
    );
    expect(checks.waiverRule).toMatchObject({ current: "Continuous", status: "needsChange" });
    expect(checks.waiverDays).toMatchObject({ current: "7 days", status: "needsChange" });
    expect(checks.waiverPriority).toMatchObject({ current: "FAB off", status: "needsChange" });
    expect(checks.postDraft).toMatchObject({ current: "Free Agents", status: "needsChange" });
    // No FAB, no budget to compare.
    expect(checks.faabBudget).toMatchObject({ current: null, status: "confirmByHand" });
    expect(countNeedsChange(Object.values(checks))).toBe(4);
  });

  it("shows a code it doesn't know as read, for the commissioner to confirm", () => {
    const checks = byKey(yahoo({ ...YAHOO_RECOMMENDED, waiverRule: "all", postDraftPlayers: "X" }));
    expect(checks.waiverRule).toMatchObject({
      current: 'Yahoo reports "all"',
      status: "confirmByHand",
    });
    expect(checks.postDraft).toMatchObject({ current: 'Yahoo reports "X"', status: "confirmByHand" });
  });

  it("asks for everything by hand before the first read, and warns about nothing", () => {
    const checks = yahoo(null);
    expect(checks.every((check) => check.current === null)).toBe(true);
    expect(checks.every((check) => check.status === "confirmByHand")).toBe(true);
  });

  it("says no waivers for 0 days, and 1 day in the singular", () => {
    expect(byKey(yahoo({ waiverDays: 0 })).waiverDays).toMatchObject({
      current: "No waivers",
      status: "needsChange",
    });
    expect(byKey(yahoo({ waiverDays: 1 })).waiverDays).toMatchObject({ current: "1 day" });
  });

  describe("budget", () => {
    const budget = (maxTeamFaabLeft: number, faabMode: "infinifaab" | "mirrored") =>
      byKey(yahoo({ ...YAHOO_RECOMMENDED, maxTeamFaabLeft }, { faabMode })).faabBudget;

    it("flags a team with more left on Yahoo than InfiniFaab's budget", () => {
      expect(budget(200, "mirrored")).toMatchObject({
        current: "At least $200 (a team has that much left)",
        status: "needsChange",
      });
    });

    it("reads Yahoo's budget from the most any team has left when nobody spends on Yahoo", () => {
      expect(budget(50, "infinifaab")).toMatchObject({
        current: "$50 (the most any team has left)",
        status: "needsChange",
      });
    });

    it("can't tell when Yahoo mirrors FAAB and every team spent some", () => {
      expect(budget(60, "mirrored")).toMatchObject({ status: "confirmByHand" });
    });

    it("waits for InfiniFaab's budget to be set", () => {
      const check = byKey(
        yahoo(YAHOO_RECOMMENDED, { infiniFaabBudget: undefined }),
      ).faabBudget;
      expect(check).toMatchObject({
        recommended: "Same as InfiniFaab's budget (not set yet)",
        status: "confirmByHand",
      });
    });
  });
});

describe("evaluateWaiverSettings: Sleeper and ESPN drafts", () => {
  const input = (provider: "sleeper" | "espn", readings: WaiverReadings) => ({
    provider,
    readings,
    infiniFaabBudget: 100,
    faabMode: "infinifaab" as const,
  });

  it("wants FAAB on with InfiniFaab's budget", () => {
    const sleeper = byKey(evaluateWaiverSettings(input("sleeper", { usesFaab: true, faabBudget: 100 })));
    expect(sleeper.usesFaab).toMatchObject({ label: "Waiver type", current: "FAAB", status: "ok" });
    expect(sleeper.faabBudget).toMatchObject({ label: "Waiver budget", status: "ok" });
    expect(sleeper.leagueRule).toMatchObject({ label: "League rule: no Sleeper waiver claims" });

    const espn = byKey(evaluateWaiverSettings(input("espn", { usesFaab: true, faabBudget: 80 })));
    expect(espn.usesFaab).toMatchObject({ label: "Use FAAB", status: "ok" });
    expect(espn.faabBudget).toMatchObject({ current: "$80", status: "needsChange" });
  });

  it("flags FAAB turned off, without a budget to compare", () => {
    const checks = byKey(evaluateWaiverSettings(input("sleeper", { usesFaab: false, faabBudget: 100 })));
    expect(checks.usesFaab).toMatchObject({ current: "No FAAB", status: "needsChange" });
    expect(checks.faabBudget).toMatchObject({ current: null, status: "confirmByHand" });
  });
});

describe("reading the platforms' settings", () => {
  it("reads Yahoo's waiver settings anywhere in the settings tree", () => {
    const raw = {
      fantasy_content: {
        league: [
          { league_key: "461.l.1", name: "Test" },
          {
            settings: [
              {
                waiver_type: "FR",
                waiver_rule: "gametime",
                uses_faab: "1",
                waiver_time: "2",
                post_draft_players: "W",
              },
            ],
          },
        ],
      },
    };
    expect(mapYahooWaiverReadings(raw)).toEqual({
      usesFaab: true,
      waiverRule: "gametime",
      waiverDays: 2,
      waiverTypeCode: "FR",
      postDraftPlayers: "W",
    });
  });

  it("reads Yahoo's last week and last day for the default season stop (story 279)", () => {
    const raw = {
      fantasy_content: {
        league: [
          { league_key: "461.l.1", end_week: "17", end_date: "2026-12-28" },
          { settings: [{ uses_faab: "1" }] },
        ],
      },
    };
    expect(mapYahooWaiverReadings(raw)).toEqual({
      usesFaab: true,
      seasonEndWeek: 17,
      seasonEndDate: "2026-12-28",
    });
    expect(
      mapYahooWaiverReadings({ league: { end_week: "x", end_date: "Dec 28" } }),
    ).toEqual({});
  });

  it("leaves out what Yahoo didn't send", () => {
    expect(mapYahooWaiverReadings({ settings: { uses_faab: 0 } })).toEqual({ usesFaab: false });
  });

  it("reads Sleeper's and ESPN's FAAB settings", () => {
    expect(mapSleeperWaiverReadings({ waiver_type: 2, waiver_budget: 200 })).toEqual({
      usesFaab: true,
      faabBudget: 200,
    });
    expect(mapSleeperWaiverReadings({ waiver_type: 0 })).toEqual({ usesFaab: false });
    expect(
      mapEspnWaiverReadings({ isUsingAcquisitionBudget: true, acquisitionBudget: 100 }),
    ).toEqual({ usesFaab: true, faabBudget: 100 });
    expect(mapEspnWaiverReadings(undefined)).toEqual({});
  });

  it("leaves out Sleeper and ESPN values of the wrong type, such as null (story 208)", () => {
    expect(mapSleeperWaiverReadings({ waiver_type: 2, waiver_budget: null })).toEqual({
      usesFaab: true,
    });
    expect(mapSleeperWaiverReadings({ waiver_type: null, waiver_budget: 100 })).toEqual({
      faabBudget: 100,
    });
    // As if the platform sent a string where a number belongs.
    const loose = { waiver_type: 2, waiver_budget: "100" } as unknown as { waiver_type: number };
    expect(mapSleeperWaiverReadings(loose)).toEqual({ usesFaab: true });
    const espn = { isUsingAcquisitionBudget: null, acquisitionBudget: null } as unknown as Parameters<
      typeof mapEspnWaiverReadings
    >[0];
    expect(mapEspnWaiverReadings(espn)).toEqual({});
  });

  it("compares readings field by field", () => {
    expect(sameReadings({ usesFaab: true, faabBudget: 100 }, { faabBudget: 100, usesFaab: true })).toBe(
      true,
    );
    expect(sameReadings({ usesFaab: true }, { usesFaab: true, faabBudget: 100 })).toBe(false);
  });
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;

async function linkSleeper(a: Auction) {
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, { sleeperLeagueId: "L1" });
    let rosterId = 1;
    for (const teamId of Object.values(a.teams)) {
      await ctx.db.patch(teamId, { sleeperRosterId: String(rosterId) });
      rosterId += 1;
    }
  });
}

// Sleeper's league API, with the league's waiver settings.
function stubSleeper(settings: { waiver_type: number; waiver_budget: number }) {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/league/L1/rosters")) {
      return json(
        [1, 2, 3].map((rosterId) => ({
          roster_id: rosterId,
          owner_id: null,
          players: [],
          settings: { waiver_budget_used: 0 },
        })),
      );
    }
    if (url.endsWith("/league/L1/users")) return json([]);
    if (url.endsWith("/league/L1")) return json({ settings });
    return new Response("not found", { status: 404, statusText: "Not Found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function sync(a: Auction) {
  await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
    seasonId: a.seasonId,
    reason: "preClose",
  });
}

async function readingsRow(a: Auction) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faPlatformWaiverSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
      .unique(),
  );
}

async function check(a: Auction) {
  return await a.owner.query(api.infinileague.auction.settingsCheck.getWaiverSettingsCheck, {
    seasonId: a.seasonId,
  });
}

async function cardWarning(a: Auction) {
  const seasons = await a.owner.query(api.leagues.listMyAuctionSeasons, {});
  return seasons.find((season) => season._id === a.seasonId)?.settingsNeedChange;
}

describe("the settings check on every sync", () => {
  it("stores what the sync read and compares it to the recommendations", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    stubSleeper({ waiver_type: 2, waiver_budget: 100 });

    await sync(a);

    expect((await readingsRow(a))?.readings).toEqual({ usesFaab: true, faabBudget: 100 });
    const result = await check(a);
    expect(result).toMatchObject({ provider: "sleeper", needsChange: 0, readAt: expect.any(Number) });
    expect(result?.settings.map((s) => [s.key, s.status])).toEqual([
      ["usesFaab", "ok"],
      ["faabBudget", "ok"],
      ["leagueRule", "confirmByHand"],
    ]);
    expect(await cardWarning(a)).toBe(0);
  });

  it("warns the commissioner when someone turns FAAB off mid-season", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    stubSleeper({ waiver_type: 2, waiver_budget: 100 });
    await sync(a);

    vi.advanceTimersByTime(30 * MINUTE);
    stubSleeper({ waiver_type: 0, waiver_budget: 100 });
    await sync(a);

    const result = await check(a);
    expect(result?.needsChange).toBe(1);
    expect(result?.settings[0]).toMatchObject({ key: "usesFaab", current: "No FAAB" });
    expect(await cardWarning(a)).toBe(1);
  });

  it("writes only when a setting changed", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    stubSleeper({ waiver_type: 2, waiver_budget: 100 });
    await sync(a);
    const first = await readingsRow(a);

    vi.advanceTimersByTime(30 * MINUTE);
    await sync(a);

    const second = await readingsRow(a);
    expect(second?._id).toBe(first?._id);
    expect(second?.readAt).toBe(first?.readAt);
    expect(second?._creationTime).toBe(first?._creationTime);
  });

  it("flags InfiniFaab's budget changing away from the platform's", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    stubSleeper({ waiver_type: 2, waiver_budget: 100 });
    await sync(a);

    await a.t.run(async (ctx) => ctx.db.patch(a.seasonId, { faabBudget: 200 }));

    const result = await check(a);
    expect(result?.settings.find((s) => s.key === "faabBudget")).toMatchObject({
      recommended: "$200",
      current: "$100",
      status: "needsChange",
    });
  });

  it("shows the check to the commissioner only", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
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
    const member = a.t.withIdentity({ subject: `${memberId}|session` });
    expect(
      await member.query(api.infinileague.auction.settingsCheck.getWaiverSettingsCheck, {
        seasonId: a.seasonId,
      }),
    ).toBeNull();
    const seasons = await member.query(api.leagues.listMyAuctionSeasons, {});
    expect(seasons.find((s) => s._id === a.seasonId)?.settingsNeedChange).toBe(0);
  });

  it("has nothing to check for a league with no platform", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    expect(await check(a)).toBeNull();
    // Not on the Dashboard at all: InfiniFaab lists linked leagues only.
    expect(await cardWarning(a)).toBeUndefined();
  });

  it("ignores readings from a platform the league is no longer linked to", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    stubSleeper({ waiver_type: 0, waiver_budget: 100 });
    await sync(a);
    expect(await cardWarning(a)).toBe(1);

    await a.t.run(async (ctx) =>
      ctx.db.patch(a.seasonId, { sleeperLeagueId: undefined, espnLeagueId: "E1" }),
    );

    const result = await check(a);
    expect(result).toMatchObject({ provider: "espn", readAt: null, needsChange: 0 });
  });
});

describe("the settings check when a run opens", () => {
  async function scheduledChecks(a: Auction) {
    return await a.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("refreshWaiverSettings") && job.state.kind === "pending",
      ),
    );
  }

  it("re-reads the settings when a run opens", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    const fetchMock = stubSleeper({ waiver_type: 2, waiver_budget: 100 });

    await a.owner.mutation(api.infinileague.auction.cycles.openAuctionCycleNow, {
      seasonId: a.seasonId,
      durationMinutes: 60,
    });
    expect(await scheduledChecks(a)).toHaveLength(1);

    await a.t.action(internal.infinileague.auction.settingsCheck.refreshWaiverSettings, {
      seasonId: a.seasonId,
    });

    // Settings only: one call, no rosters.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await readingsRow(a))?.readings).toEqual({ usesFaab: true, faabBudget: 100 });
  });

  it("doesn't call the platform again right after a roster sync", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSleeper(a);
    const fetchMock = stubSleeper({ waiver_type: 2, waiver_budget: 100 });
    await sync(a);
    fetchMock.mockClear();

    await a.t.action(internal.infinileague.auction.settingsCheck.refreshWaiverSettings, {
      seasonId: a.seasonId,
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("doesn't schedule a check for a league with no platform", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    expect(await scheduledChecks(a)).toEqual([]);
  });

  it("keeps the last roster sync's team balances on a settings-only read", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    const record = (readings: WaiverReadings, keepTeamBalances?: boolean) =>
      a.t.mutation(internal.infinileague.auction.settingsCheck.recordWaiverReadings, {
        seasonId: a.seasonId,
        provider: "yahoo",
        readings,
        ...(keepTeamBalances ? { keepTeamBalances } : {}),
      });

    await record({ usesFaab: true, maxTeamFaabLeft: 100 });
    await record({ usesFaab: true, waiverDays: 2 }, true);
    expect((await readingsRow(a))?.readings).toEqual({
      usesFaab: true,
      waiverDays: 2,
      maxTeamFaabLeft: 100,
    });

    // A full sync's read replaces it, so a setting no longer readable goes.
    await record({ usesFaab: true });
    expect((await readingsRow(a))?.readings).toEqual({ usesFaab: true });
  });
});
