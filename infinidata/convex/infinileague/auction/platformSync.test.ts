import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { HOUR, MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;

// convex-test keeps each transaction's clock a millisecond apart.
const about = (ms: number) => expect.closeTo(ms, -1);

// Links the fixture's season to a platform. Sleeper rosters 1-3 map to
// teams A-C.
async function linkSeason(a: Auction, link: { yahoo?: boolean; sleeper?: boolean }) {
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, {
      ...(link.yahoo ? { yahooLeagueKey: "461.l.1" } : {}),
      ...(link.sleeper ? { sleeperLeagueId: "L1" } : {}),
    });
    let rosterId = 1;
    for (const teamId of Object.values(a.teams)) {
      await ctx.db.patch(teamId, {
        ...(link.sleeper ? { sleeperRosterId: String(rosterId) } : {}),
        ...(link.yahoo ? { yahooTeamKey: `461.l.1.t.${rosterId}` } : {}),
      });
      rosterId += 1;
    }
  });
}

// Sleeper's league API as the sync reads it: team C (roster 3) now has
// player 1. Anything else is a 404.
function stubSleeper(
  rosters: Record<string, string[]>,
  leagueSettings: Record<string, unknown> = { waiver_type: 2 },
  rosterSettings: Record<string, unknown> = { waiver_budget_used: 0 },
) {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/league/L1/rosters")) {
      return json(
        Object.entries(rosters).map(([rosterId, players]) => ({
          roster_id: Number(rosterId),
          owner_id: null,
          players,
          settings: rosterSettings,
        })),
      );
    }
    if (url.endsWith("/league/L1/users")) return json([]);
    if (url.endsWith("/league/L1")) return json({ settings: leagueSettings });
    return new Response("not found", { status: 404, statusText: "Not Found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function syncRow(a: Auction) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faAuctionPlatformSync")
      .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
      .unique(),
  );
}

async function scheduled(a: Auction, name: string) {
  return await a.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name.includes(name) && job.state.kind === "pending",
    ),
  );
}

describe("sync before close", () => {
  it("syncs rosters right before close and closes on that data", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSeason(a, { sleeper: true });
    const manual = await a.openManualCycle([1, 2], 60);
    await a.bid("A", 1, 20);
    await a.bid("B", 2, 8);
    // Player 1 was added on Sleeper after the last sync.
    const fetchMock = stubSleeper({ "1": [], "2": [], "3": ["1"] });

    await a.advance(HOUR);

    expect(fetchMock).toHaveBeenCalled();
    const cycle = await a.cycle(manual);
    expect(cycle.status).toBe("closed");
    expect(cycle.rostersUnconfirmed).toBeUndefined();
    expect((await a.state(1, manual))?.resolvedWinnerTeamId).toBeUndefined();
    expect((await a.state(2, manual))?.resolvedWinnerTeamId).toBe(a.teams.B);
    expect(await syncRow(a)).toMatchObject({ lastSyncedAt: about(Date.now()) });
  });

  it("still closes when the sync fails, marked rosters not confirmed", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    // Yahoo-linked, but the owner has no Yahoo connection on file.
    await linkSeason(a, { yahoo: true });
    await a.bid("A", 1, 20);

    await a.advance(HOUR);

    const cycle = await a.cycle(a.weeklyCycleId!);
    expect(cycle.status).toBe("closed");
    expect(cycle.rostersUnconfirmed).toBe(true);
    expect((await a.state(1))?.resolvedWinnerTeamId).toBe(a.teams.A);
    const row = await syncRow(a);
    expect(row?.failingSince).toEqual(about(Date.now()));
    expect(row?.lastSyncedAt).toBeUndefined();
    expect(row?.lastError).toMatch(/Yahoo account not connected/);

    const reports = await a.owner.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
    expect(reports).toEqual([
      expect.objectContaining({ cycleId: a.weeklyCycleId, rostersConfirmed: false }),
    ]);
  });

  it("doesn't mark a league with no platform", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const cycle = await a.cycle(a.weeklyCycleId!);
    expect(cycle.status).toBe("closed");
    expect(cycle.rostersUnconfirmed).toBeUndefined();
    expect(await syncRow(a)).toBeNull();
  });

  it("schedules every close through the sync", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const jobs = await scheduled(a, "closeCycleWithSync");
    expect(jobs.map((job) => job.args[0])).toEqual([{ cycleId: a.weeklyCycleId }]);
    expect(await scheduled(a, "cycles:closeCycle")).toEqual([]);
  });

  it("skips a close whose time moved later while the sync ran", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.weeklyCycleId!, { closesAt: Date.now() + 2 * HOUR });
    });
    await a.t.mutation(internal.infinileague.auction.cycles.closeCycle, {
      cycleId: a.weeklyCycleId!,
      onlyIfDue: true,
    });
    expect((await a.cycle(a.weeklyCycleId!)).status).toBe("open");
  });

  it("Close now stops bidding at once and closes through the sync", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSeason(a, { sleeper: true });
    const manual = await a.openManualCycle([1], 60);
    await a.bid("A", 1, 20);
    const fetchMock = stubSleeper({ "1": [], "2": [], "3": [] });

    await a.owner.mutation(api.infinileague.auction.cycles.closeAuctionCycleNow, {
      seasonId: a.seasonId,
      cycleId: manual,
    });
    expect((await a.cycle(manual)).closesAt).toEqual(about(Date.now()));
    await expect(a.bid("B", 1, 30)).rejects.toThrow();

    await a.advance(0);
    expect(fetchMock).toHaveBeenCalled();
    const closed = await a.cycle(manual);
    expect(closed.status).toBe("closed");
    expect(closed.rostersUnconfirmed).toBeUndefined();
    expect((await a.state(1, manual))?.resolvedWinnerTeamId).toBe(a.teams.A);
  });

  it("leaves a cycle to its own close job for the grace period", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      // The close job was lost.
      const cycle = await ctx.db.get(a.weeklyCycleId!);
      await ctx.scheduler.cancel(cycle!.closeJobId!);
    });
    vi.advanceTimersByTime(HOUR + 5 * MINUTE);
    await a.t.action(internal.infinileague.auction.cycles.ensureAuctionCycles, {});
    expect((await a.cycle(a.weeklyCycleId!)).status).toBe("open");
    const weeklyOpen = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_status", (q) => q.eq("seasonId", a.seasonId).eq("status", "open"))
        .collect(),
    );
    expect(weeklyOpen).toHaveLength(1);

    vi.advanceTimersByTime(10 * MINUTE);
    await a.t.action(internal.infinileague.auction.cycles.ensureAuctionCycles, {});
    expect((await a.cycle(a.weeklyCycleId!)).status).toBe("closed");
  });
});

describe("scheduled sync", () => {
  it("schedules one staggered sync per enabled, linked league", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { sleeper: true });
    const result = await a.t.mutation(
      internal.infinileague.auction.platformSync.scheduleAuctionSyncs,
      {},
    );
    expect(result).toEqual({ scheduled: 1 });
    const jobs = await scheduled(a, "syncAuctionSeason");
    expect(jobs.map((job) => job.args[0])).toEqual([
      { seasonId: a.seasonId, reason: "scheduled" },
    ]);
  });

  it("skips disabled and unlinked leagues", async () => {
    const disabled = await setupAuction({ weeklyMinutes: null, settings: { enabled: false } });
    await linkSeason(disabled, { sleeper: true });
    expect(
      await disabled.t.mutation(internal.infinileague.auction.platformSync.scheduleAuctionSyncs, {}),
    ).toEqual({ scheduled: 0 });

    const unlinked = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    expect(
      await unlinked.t.mutation(internal.infinileague.auction.platformSync.scheduleAuctionSyncs, {}),
    ).toEqual({ scheduled: 0 });
  });

  it("syncs rosters and records the time, then a later failure opens failingSince", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { sleeper: true });
    stubSleeper({ "1": ["7"], "2": [], "3": [] });

    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    const syncedAt = (await syncRow(a))?.lastSyncedAt;
    expect(syncedAt).toEqual(about(Date.now()));
    const rostered = await a.t.run(async (ctx) =>
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_team", (q) => q.eq("teamId", a.teams.A!))
        .collect(),
    );
    expect(rostered.map((row) => row.fpid)).toEqual([7]);

    // A scheduled run this soon after a clean sync is skipped.
    const fetchMock = stubSleeper({});
    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Sleeper down 20 minutes later.
    vi.advanceTimersByTime(20 * MINUTE);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503, statusText: "Unavailable" })),
    );
    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    const failed = await syncRow(a);
    expect(failed).toMatchObject({ lastSyncedAt: syncedAt, failingSince: about(Date.now()) });

    // A clean sync clears it.
    vi.advanceTimersByTime(30 * MINUTE);
    stubSleeper({ "1": [], "2": [], "3": [] });
    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    const healed = await syncRow(a);
    expect(healed?.failingSince).toBeUndefined();
    expect(healed?.lastError).toBeUndefined();
    expect(healed?.lastSyncedAt).toEqual(about(Date.now()));
  });

  // Story 208: the settings check's write is on the side - it can't fail
  // the roster sync (and so the close's "rosters confirmed").
  it("records the roster sync as ok when the waiver settings write fails", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { sleeper: true });
    // Two settings rows for one season make the write's unique() read throw.
    await a.t.run(async (ctx) => {
      for (let i = 0; i < 2; i += 1) {
        await ctx.db.insert("faPlatformWaiverSettings", {
          seasonId: a.seasonId,
          provider: "sleeper",
          readings: { usesFaab: false },
          readAt: 1,
        });
      }
    });
    stubSleeper({ "1": ["7"], "2": [], "3": [] });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });

    const row = await syncRow(a);
    expect(row?.lastSyncedAt).toEqual(about(Date.now()));
    expect(row?.failingSince).toBeUndefined();
    expect(row?.lastError).toBeUndefined();
    const rostered = await a.t.run(async (ctx) =>
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_team", (q) => q.eq("teamId", a.teams.A!))
        .collect(),
    );
    expect(rostered.map((r) => r.fpid)).toEqual([7]);
    const jobs = await a.t.run(async (ctx) => ctx.db.query("faAuctionJobHealth").collect());
    const rosterJob = jobs.find((job) => job.job === "rosterSync");
    expect(rosterJob?.lastSuccessAt).toEqual(about(Date.now()));
    expect(rosterJob?.failingSince).toBeUndefined();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("waiver settings write failed"));
    errors.mockRestore();
  });

  // Story 236: a waiver field Sleeper sends as null is left out instead of
  // failing the season's waiver settings write, and with it the whole sync.
  it("syncs Sleeper rosters when the league's waiver budget is null", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { sleeper: true });
    const before = await a.t.run(async (ctx) => (await ctx.db.get(a.seasonId))?.faabBudget);
    stubSleeper(
      { "1": ["7"], "2": [], "3": [] },
      {
        waiver_type: 2,
        waiver_budget: null,
        waiver_day_of_week: null,
        waiver_clear_days: null,
        daily_waivers: null,
        daily_waivers_hour: null,
      },
      { waiver_budget_used: null, waiver_position: null },
    );

    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });

    const row = await syncRow(a);
    expect(row?.lastSyncedAt).toEqual(about(Date.now()));
    expect(row?.failingSince).toBeUndefined();
    expect(row?.lastError).toBeUndefined();
    const rostered = await a.t.run(async (ctx) =>
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_team", (q) => q.eq("teamId", a.teams.A!))
        .collect(),
    );
    expect(rostered.map((r) => r.fpid)).toEqual([7]);
    // The season keeps the budget it had rather than taking the null.
    const season = await a.t.run(async (ctx) => ctx.db.get(a.seasonId));
    expect(season?.faabBudget).toEqual(before);
    expect(season?.waiverType).toBe("faab");
  });

  it("a Yahoo reconnect syncs the owner's auction leagues", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { yahoo: true });
    const ownerId = await a.t.run(async (ctx) => {
      const season = await ctx.db.get(a.seasonId);
      return (await ctx.db.get(season!.leagueId))!.ownerId;
    });
    await a.t.mutation(internal.infinidraft.yahoo.oauth.saveTokens, {
      userId: ownerId,
      accessToken: "a",
      refreshToken: "r",
      expiresAt: Date.now() + HOUR,
    });
    expect(await scheduled(a, "syncOwnerAuctionSeasons")).toHaveLength(1);
    // A plain token refresh (a token already on file) doesn't.
    await a.t.mutation(internal.infinidraft.yahoo.oauth.saveTokens, {
      userId: ownerId,
      accessToken: "b",
      refreshToken: "r",
      expiresAt: Date.now() + HOUR,
    });
    expect(await scheduled(a, "syncOwnerAuctionSeasons")).toHaveLength(1);

    await a.t.mutation(internal.infinileague.auction.platformSync.syncOwnerAuctionSeasons, {
      userId: ownerId,
    });
    const jobs = await scheduled(a, "syncAuctionSeason");
    expect(jobs.map((job) => job.args[0])).toEqual([
      { seasonId: a.seasonId, reason: "reconnect" },
    ]);
  });
});

describe("getPlatformSyncStatus", () => {
  async function failingYahooLeague() {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await linkSeason(a, { yahoo: true });
    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    return a;
  }

  it("tells the commissioner syncs are failing and Yahoo needs reconnecting", async () => {
    const a = await failingYahooLeague();
    expect(
      await a.owner.query(api.infinileague.auction.platformSync.getPlatformSyncStatus, {
        seasonId: a.seasonId,
      }),
    ).toEqual({
      provider: "Yahoo",
      lastSyncedAt: null,
      failing: true,
      failingSince: about(Date.now()),
      needsYahooReconnect: true,
      failingJobs: [],
    });
  });

  it("shows a team owner only the last-synced time", async () => {
    const a = await failingYahooLeague();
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
      await member.query(api.infinileague.auction.platformSync.getPlatformSyncStatus, {
        seasonId: a.seasonId,
      }),
    ).toEqual({
      provider: "Yahoo",
      lastSyncedAt: null,
      failing: false,
      failingSince: null,
      needsYahooReconnect: false,
      failingJobs: [],
    });
  });
});
