import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { HOUR, MINUTE, setupAuction } from "./auction.testkit";
import type { AuctionJob } from "./jobHealth";

// Lets a test make the next close throw partway through, the way a real
// bug or limit would - the close then keeps none of its writes.
const closeFailure = vi.hoisted(() => ({ on: false }));
vi.mock("../../lib/faabLedger", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/faabLedger")>();
  return {
    ...original,
    readFaabMode: async (...args: Parameters<typeof original.readFaabMode>) => {
      if (closeFailure.on) throw new Error("Close blew up");
      return await original.readFaabMode(...args);
    },
  };
});

afterEach(() => {
  closeFailure.on = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;

const about = (ms: number) => expect.closeTo(ms, -1);

async function jobRow(a: Auction, job: AuctionJob) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faAuctionJobHealth")
      .withIndex("by_season_job", (q) => q.eq("seasonId", a.seasonId).eq("job", job))
      .unique(),
  );
}

async function record(
  a: Auction,
  job: AuctionJob,
  ok: boolean,
  extra: { error?: string; cycleId?: Id<"faAuctionCycles"> } = {},
) {
  await a.t.mutation(internal.infinileague.auction.jobHealth.recordJobResults, {
    results: [{ seasonId: a.seasonId, job, ok, ...extra }],
  });
}

async function failingJobs(a: Auction) {
  return (
    await a.owner.query(api.infinileague.auction.platformSync.getPlatformSyncStatus, {
      seasonId: a.seasonId,
    })
  ).failingJobs;
}

async function setTimeZone(a: Auction, timeZone: string) {
  await a.t.run(async (ctx) => {
    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
      .unique();
    await ctx.db.patch(settings!._id, { timeZone });
  });
}

describe("recording a job's outcome", () => {
  it("keeps the last success and last error, and clears failing on the next success", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await record(a, "dropDetection", true);
    const succeededAt = Date.now();
    vi.advanceTimersByTime(20 * MINUTE);
    await record(a, "dropDetection", false, { error: "Sleeper said 500" });
    const firstFailure = Date.now();
    vi.advanceTimersByTime(20 * MINUTE);
    await record(a, "dropDetection", false, { error: "Sleeper said 503" });

    expect(await jobRow(a, "dropDetection")).toMatchObject({
      lastSuccessAt: about(succeededAt),
      lastErrorAt: about(Date.now()),
      lastError: "Sleeper said 503",
      failingSince: about(firstFailure),
      consecutiveFailures: 2,
    });

    vi.advanceTimersByTime(20 * MINUTE);
    await record(a, "dropDetection", true);
    const row = await jobRow(a, "dropDetection");
    expect(row).toMatchObject({
      lastSuccessAt: about(Date.now()),
      lastError: "Sleeper said 503",
    });
    expect(row?.failingSince).toBeUndefined();
    expect(row?.consecutiveFailures).toBeUndefined();
  });

  it("records the roster sync with the platform sync", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
    // No Yahoo connection on file - the sync fails.
    await a.t.action(internal.infinileague.auction.platformSync.syncAuctionSeason, {
      seasonId: a.seasonId,
      reason: "scheduled",
    });
    const row = await jobRow(a, "rosterSync");
    expect(row?.failingSince).toEqual(about(Date.now()));
    expect(row?.lastError).toBeTruthy();
    // The sync already has its own Dashboard notice.
    expect(await failingJobs(a)).toEqual([]);
  });
});

describe("closes", () => {
  it("records a close that worked", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    expect((await a.cycle(a.weeklyCycleId!)).status).toBe("closed");
    expect((await jobRow(a, "close"))?.lastSuccessAt).toEqual(about(Date.now()));
    expect((await a.cycle(a.weeklyCycleId!)).warnings).toBeUndefined();
  });

  it("records a close that failed and tells the commissioner which run", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await a.bid("A", 1, 20);
    const closesAt = (await a.cycle(a.weeklyCycleId!)).closesAt;
    closeFailure.on = true;
    // Its scheduled close runs and fails.
    await a.advance(HOUR);

    expect((await a.cycle(a.weeklyCycleId!)).status).toBe("open");
    expect(await jobRow(a, "close")).toMatchObject({
      lastError: "Close blew up",
      cycleId: a.weeklyCycleId,
      consecutiveFailures: 1,
    });
    expect(await failingJobs(a)).toEqual([
      { job: "close", failingSince: about(Date.now()), cycleType: "weekly", closesAt },
    ]);

    // Fixed: the backstop closes it late, which clears the failure.
    closeFailure.on = false;
    await a.t.mutation(internal.infinileague.auction.cycles.closeCycle, {
      cycleId: a.weeklyCycleId!,
      onlyIfDue: true,
    });
    expect((await jobRow(a, "close"))?.failingSince).toBeUndefined();
    expect(await failingJobs(a)).toEqual([]);
  });

  it("keeps a failed close failing while another run closes fine", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const daily = await a.openDailyCycle([1], 30);
    await record(a, "close", false, { error: "Stuck", cycleId: a.weeklyCycleId! });
    vi.advanceTimersByTime(30 * MINUTE);
    await a.closeNow(daily);
    expect((await a.cycle(daily)).status).toBe("closed");
    const row = await jobRow(a, "close");
    expect(row?.failingSince).toBeDefined();
    expect(row?.lastSuccessAt).toEqual(about(Date.now()));
  });

  it("notes a run that closed late in its report", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      // The close job was lost.
      const cycle = await ctx.db.get(a.weeklyCycleId!);
      await ctx.scheduler.cancel(cycle!.closeJobId!);
    });
    vi.advanceTimersByTime(HOUR + 15 * MINUTE);
    await a.t.action(internal.infinileague.auction.cycles.ensureAuctionCycles, {});
    const cycle = await a.cycle(a.weeklyCycleId!);
    expect(cycle.status).toBe("closed");
    expect(cycle.warnings).toEqual([
      "This run closed late: its scheduled close ran late or didn't finish, " +
        "so the run closed after its close time.",
    ]);
  });
});

describe("cycle backstop", () => {
  it("records each league's backstop", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await a.t.action(internal.infinileague.auction.cycles.ensureAuctionCycles, {});
    expect((await jobRow(a, "cycleBackstop"))?.lastSuccessAt).toEqual(about(Date.now()));
  });

  it("records a backstop that failed and tells the commissioner", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    // The weekly run can't be scheduled in a time zone that doesn't exist.
    await setTimeZone(a, "Not/AZone");
    await a.t.action(internal.infinileague.auction.cycles.ensureAuctionCycles, {});
    expect((await jobRow(a, "cycleBackstop"))?.lastError).toBeTruthy();
    expect(await failingJobs(a)).toEqual([
      { job: "cycleBackstop", failingSince: about(Date.now()) },
    ]);
  });
});

describe("drop detection and waiver refresh", () => {
  it("tells the commissioner only after three drop checks in a row fail", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { sleeperLeagueId: "L1" });
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500, statusText: "Server Error" })),
    );
    for (let run = 1; run <= 3; run++) {
      await a.t.action(internal.infinileague.auction.drops.detectDropsAllSeasons, {});
      expect((await jobRow(a, "dropDetection"))?.consecutiveFailures).toBe(run);
      expect(await failingJobs(a)).toHaveLength(run < 3 ? 0 : 1);
      vi.advanceTimersByTime(20 * MINUTE);
    }
  });

  it("records a Yahoo waiver refresh that failed", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
    await a.t.action(internal.infinileague.auction.waiverSync.refreshAllSeasons, {});
    const row = await jobRow(a, "waiverRefresh");
    expect(row?.failingSince).toEqual(about(Date.now()));
    expect(row?.consecutiveFailures).toBe(1);
  });

  it("only tells the commissioner", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await record(a, "cycleBackstop", false, { error: "Boom" });
    const member = await a.member("B");
    const status = await member.query(api.infinileague.auction.platformSync.getPlatformSyncStatus, {
      seasonId: a.seasonId,
    });
    expect(status.failingJobs).toEqual([]);
  });
});

describe("admin view", () => {
  async function superAdmin(a: Auction) {
    const userId = await a.t.run(async (ctx) => {
      const id = await ctx.db.insert("users", {});
      await ctx.db.insert("userProfiles", {
        userId: id,
        tokenIdentifier: `token|${id}`,
        name: "Admin",
        email: null,
        role: "super-admin",
        createdAt: Date.now(),
      });
      return id;
    });
    return a.t.withIdentity({ subject: `${userId}|session` });
  }

  it("lists every failing job with its error, longest failing first", async () => {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await record(a, "waiverRefresh", false, { error: "Yahoo said 999" });
    vi.advanceTimersByTime(MINUTE);
    await record(a, "cycleBackstop", false, { error: "Boom" });
    await record(a, "dropDetection", true);

    const admin = await superAdmin(a);
    const rows = await admin.query(api.infinileague.auction.jobHealth.listFailingAuctionJobs, {});
    expect(rows.map((row) => [row.job, row.lastError, row.leagueName])).toEqual([
      ["waiverRefresh", "Yahoo said 999", "Test league"],
      ["cycleBackstop", "Boom", "Test league"],
    ]);
  });

  it("leaves out leagues whose auction is off, and seasons that are gone", async () => {
    const on = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await record(on, "waiverRefresh", false, { error: "Yahoo said 999" });
    const off = await setupAuction({ weeklyMinutes: null });
    await record(off, "dropDetection", false, { error: "Sleeper said 500" });
    const gone = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await record(gone, "cycleBackstop", false, { error: "Boom" });
    // A row left from before deleting a season cleaned these up.
    await gone.t.run(async (ctx) => {
      await ctx.db.insert("faAuctionJobHealth", {
        seasonId: gone.seasonId,
        job: "close",
        failingSince: Date.now(),
        consecutiveFailures: 1,
        lastError: "Stuck",
      });
    });
    await gone.t.run(async (ctx) => {
      await ctx.db.delete(gone.seasonId);
    });

    for (const a of [on, off, gone]) {
      const admin = await superAdmin(a);
      const rows = await admin.query(api.infinileague.auction.jobHealth.listFailingAuctionJobs, {});
      // Each test auction has its own database, so only `on` lists anything.
      expect(rows.map((row) => row.job)).toEqual(a === on ? ["waiverRefresh"] : []);
    }
  });

  it("is for super-admins only", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await expect(
      a.owner.query(api.infinileague.auction.jobHealth.listFailingAuctionJobs, {}),
    ).rejects.toThrow("Only super-admins");
  });
});

describe("a league's auction turned off or deleted (story 196)", () => {
  async function failingAuction() {
    const a = await setupAuction({ weeklyMinutes: null, settings: { enabled: true } });
    await record(a, "cycleBackstop", false, { error: "Boom" });
    expect(await failingJobs(a)).toHaveLength(1);
    return a;
  }

  async function rowCount(a: Auction) {
    return await a.t.run(
      async (ctx) =>
        (
          await ctx.db
            .query("faAuctionJobHealth")
            .withIndex("by_season_job", (q) => q.eq("seasonId", a.seasonId))
            .collect()
        ).length,
    );
  }

  it("turning the auction off clears its job health and the commissioner's notice", async () => {
    const a = await failingAuction();
    await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
      seasonId: a.seasonId,
      enabled: false,
    });
    expect(await rowCount(a)).toBe(0);
    expect(await failingJobs(a)).toEqual([]);
  });

  it("turning it off from the Settings form clears it too", async () => {
    const a = await failingAuction();
    await a.owner.mutation(api.infinileague.auction.settings.updateAuctionSettings, {
      seasonId: a.seasonId,
      enabled: false,
      closeWeekday: 3,
      closeHour: 12,
      closeMinute: 0,
      minIncrement: 1,
      startingBid: 1,
      antiSnipeMinutes: 5,
      dropDelayDays: 1,
    });
    expect(await rowCount(a)).toBe(0);
  });

  it("saving settings with the auction still on leaves its job health alone", async () => {
    const a = await failingAuction();
    await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
      seasonId: a.seasonId,
      enabled: true,
    });
    expect(await rowCount(a)).toBe(1);
    expect(await failingJobs(a)).toHaveLength(1);
  });

  it("a failure recorded while the auction is off never shows, and turning it on starts fresh", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    // An in-flight job that finished after the auction was turned off.
    await record(a, "cycleBackstop", false, { error: "Boom" });
    expect(await failingJobs(a)).toEqual([]);
    await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
      seasonId: a.seasonId,
      enabled: true,
    });
    expect(await rowCount(a)).toBe(0);
    expect(await failingJobs(a)).toEqual([]);
  });

  it("deleting the league deletes its job health", async () => {
    const a = await failingAuction();
    await a.owner.mutation(api.leagues.deleteLeague, { id: a.seasonId });
    expect(await rowCount(a)).toBe(0);
  });
});

describe("one notice for one cause (story 196)", () => {
  it("hides the backstop's notice while a close's notice is showing", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await record(a, "close", false, { error: "Stuck", cycleId: a.weeklyCycleId! });
    await record(a, "cycleBackstop", false, { error: "Stuck" });
    expect((await failingJobs(a)).map((n) => n.job)).toEqual(["close"]);

    // The close clears; a backstop that still fails shows again.
    await record(a, "close", true, { cycleId: a.weeklyCycleId! });
    expect((await failingJobs(a)).map((n) => n.job)).toEqual(["cycleBackstop"]);
  });
});
