import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { nextYahooWeeklyRun } from "../../lib/platformTiming";
import { HOUR, MINUTE, setupAuction, T0, type AuctionSetup } from "./auction.testkit";

// Story 89: finish-by times and players that cleared Yahoo waivers before
// a run closed, plus the Settings check on the schedule.

afterEach(() => {
  vi.useRealTimers();
});

const DAY = 24 * HOUR;

async function yahooAuction(opts: AuctionSetup = {}) {
  const a = await setupAuction(opts);
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, { yahooLeagueKey: "nfl.l.1" });
  });
  return a;
}

type Auction = Awaited<ReturnType<typeof setupAuction>>;

// A daily run whose locked players were dropped at `droppedAt`.
async function dailyRun(a: Auction, fpids: number[], minutes: number, droppedAt: number) {
  const cycleId = await a.openDailyCycle(fpids, minutes);
  await a.t.run(async (ctx) => {
    const locks = await ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_cycle", (q) => q.eq("cycleId", cycleId))
      .collect();
    for (const lock of locks) await ctx.db.patch(lock._id, { droppedAt });
  });
  return cycleId;
}

async function takeOffWaiverList(a: Auction, fpid: number) {
  await a.t.run(async (ctx) => {
    const row = await ctx.db
      .query("waiverPlayers")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", fpid))
      .unique();
    if (row) await ctx.db.delete(row._id);
  });
}

describe("closeCycle: finish-by times (Yahoo)", () => {
  it("a weekly win is due by Yahoo's next weekly waiver run", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 2, 5);
    const closesAt = (await a.cycle(a.weeklyCycleId)).closesAt;

    await a.advance(HOUR);
    const due = nextYahooWeeklyRun(closesAt);
    expect((await a.state(1))?.resolvedFinishBy).toBe(due);
    expect((await a.state(2))?.resolvedFinishBy).toBe(due);
    expect((await a.cycle(a.weeklyCycleId)).finishBy).toBe(due);
  });

  it("a daily win is due when the player clears Yahoo waivers, tightest first for the run", async () => {
    const a = await yahooAuction({ weeklyMinutes: null, waiverFpids: [1, 2, 3, 4, 5, 6, 7] });
    const early = T0 - 20 * HOUR;
    const late = T0 - 2 * HOUR;
    const cycleId = await dailyRun(a, [6], 60, early);
    await a.t.run(async (ctx) => {
      await ctx.db.insert("faAuctionFpidCycles", {
        seasonId: a.seasonId,
        fpid: 7,
        cycleId,
        droppedAt: late,
      });
    });
    await a.bid("A", 6, 4);
    await a.bid("B", 7, 4);

    await a.advance(HOUR);
    expect((await a.state(6, cycleId))?.resolvedFinishBy).toBe(early + 2 * DAY);
    expect((await a.state(7, cycleId))?.resolvedFinishBy).toBe(late + 2 * DAY);
    expect((await a.cycle(cycleId)).finishBy).toBe(early + 2 * DAY);
  });

  it("a daily win with no known drop time has no finish-by", async () => {
    const a = await yahooAuction({ weeklyMinutes: null, waiverFpids: [1, 6] });
    const cycleId = await a.openDailyCycle([6], 60);
    await a.bid("A", 6, 4);

    await a.advance(HOUR);
    expect((await a.state(6, cycleId))?.resolvedWinnerTeamId).toBe(a.teams.A);
    expect((await a.state(6, cycleId))?.resolvedFinishBy).toBeUndefined();
    expect((await a.cycle(cycleId)).finishBy).toBeUndefined();
  });

  it("voided and failed auctions set no finish-by", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await takeOffWaiverList(a, 1);

    await a.advance(HOUR);
    expect((await a.state(1))?.resolvedWinnerTeamId).toBeUndefined();
    expect((await a.state(1))?.resolvedFinishBy).toBeUndefined();
    expect((await a.cycle(a.weeklyCycleId)).finishBy).toBeUndefined();
  });

  it("leaves leagues on other platforms alone", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);

    await a.advance(HOUR);
    expect((await a.state(1))?.resolvedWinnerTeamId).toBe(a.teams.A);
    expect((await a.state(1))?.resolvedFinishBy).toBeUndefined();
    expect((await a.cycle(a.weeklyCycleId)).finishBy).toBeUndefined();
  });
});

describe("closeCycle: players that cleared Yahoo waivers before close", () => {
  it("marks a weekly player who left Yahoo's waiver list (voided, as before)", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 2, 5);
    await takeOffWaiverList(a, 1);

    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedClearedEarly: true });
    expect((await a.state(1))?.resolvedWinnerTeamId).toBeUndefined();
    expect((await a.state(2))?.resolvedClearedEarly).toBeUndefined();
  });

  it("keeps a daily win on a player who cleared, and warns the commissioner", async () => {
    const a = await yahooAuction({ weeklyMinutes: null });
    await a.addPlayers({ 6: "Pat Early" });
    // Player 6 isn't on Yahoo's waiver list (1-5 are).
    const cycleId = await dailyRun(a, [6], 60, T0 - 47 * HOUR);
    await a.bid("A", 6, 4);

    await a.advance(HOUR);
    expect(await a.state(6, cycleId)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedClearedEarly: true,
    });
    expect((await a.cycle(cycleId)).warnings).toEqual([
      "Pat Early cleared waivers on Yahoo before this run closed and is a free agent there now. " +
        "Add Pat Early to A on Yahoo first: any manager can pick up a free agent.",
    ]);
  });

  it("doesn't mark a player someone rostered (that's a void, not a clear)", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await takeOffWaiverList(a, 1);
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.C!,
        fpid: 1,
        syncedAt: Date.now(),
      });
    });

    await a.advance(HOUR);
    expect((await a.state(1))?.resolvedClearedEarly).toBeUndefined();
  });

  it("can't tell with an empty waiver list, so marks nothing", async () => {
    const a = await yahooAuction({ weeklyMinutes: null, waiverFpids: [] });
    const cycleId = await dailyRun(a, [6], 60, T0 - HOUR);
    await a.bid("A", 6, 4);

    await a.advance(HOUR);
    expect((await a.state(6, cycleId))?.resolvedClearedEarly).toBeUndefined();
    expect((await a.cycle(cycleId)).warnings).toBeUndefined();
  });

  it("marks nothing off Yahoo", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const cycleId = await a.openDailyCycle([6], 60);
    await a.bid("A", 6, 4);

    await a.advance(HOUR);
    expect((await a.state(6, cycleId))?.resolvedWinnerTeamId).toBe(a.teams.A);
    expect((await a.state(6, cycleId))?.resolvedClearedEarly).toBeUndefined();
  });
});

describe("results and run reports", () => {
  it("show finish-by to the commissioner only, and cleared-early to everyone", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 2, 5);
    await takeOffWaiverList(a, 2);
    const closesAt = (await a.cycle(a.weeklyCycleId)).closesAt;
    await a.advance(HOUR);
    const due = nextYahooWeeklyRun(closesAt);

    const commish = await a.owner.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
    expect(commish.find((r) => r.fpid === 1)).toMatchObject({
      finishBy: due,
      clearedEarly: false,
    });
    expect(commish.find((r) => r.fpid === 2)).toMatchObject({
      finishBy: null,
      clearedEarly: true,
    });

    const manager = await a.member("B");
    const theirs = await manager.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
    expect(theirs.find((r) => r.fpid === 1)).toMatchObject({ finishBy: null });
    expect(theirs.find((r) => r.fpid === 2)).toMatchObject({ clearedEarly: true });
  });

  it("run reports carry the run's finish-by for the commissioner", async () => {
    const a = await yahooAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    const closesAt = (await a.cycle(a.weeklyCycleId)).closesAt;
    // A warning puts the run in the reports list.
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.weeklyCycleId, { rostersUnconfirmed: true });
    });
    await a.advance(HOUR);

    const [report] = await a.owner.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
    expect(report?.finishBy).toBe(nextYahooWeeklyRun(closesAt));
    const manager = await a.member("B");
    const [theirs] = await manager.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
    expect(theirs?.finishBy).toBeNull();
  });
});

describe("drop detection", () => {
  it("keeps the drop time on the player's lock", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    const droppedAt = T0 - 10 * MINUTE;
    await a.t.mutation(internal.infinileague.auction.drops.processDrops, {
      seasonId: a.seasonId,
      drops: [{ transactionId: "yahoo:1", fpid: 9, droppedAt }],
    });
    const lock = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", 9))
        .unique(),
    );
    expect(lock?.droppedAt).toBe(droppedAt);
  });
});

describe("getScheduleTiming", () => {
  const defaults = { closeWeekday: 2, closeHour: 22, closeMinute: 0, dropDelayDays: 1 };

  async function timing(a: Auction, args: Partial<typeof defaults> = {}) {
    return await a.owner.query(api.infinileague.auction.scheduleTiming.getScheduleTiming, {
      seasonId: a.seasonId as Id<"seasons">,
      ...defaults,
      ...args,
    });
  }

  it("gives the recommended schedule about 5 hours weekly and 2 hours daily", async () => {
    const a = await yahooAuction({ weeklyMinutes: null });
    const result = await timing(a);
    expect(result?.platform).toBe("yahoo");
    expect(result?.weekly.windowMs).toBe(4 * HOUR + 59 * MINUTE);
    expect(result?.weekly.status).toBe("ok");
    expect(result!.weekly.platformRunAt - result!.weekly.closesAt).toBe(result!.weekly.windowMs);
    expect(result?.daily).toEqual({ windowMs: 2 * HOUR, status: "ok", platformWaiverDays: 2 });
    expect(result?.minWindowMs).toBe(2 * HOUR);
  });

  it("follows unsaved form values", async () => {
    const a = await yahooAuction({ weeklyMinutes: null });
    const late = await timing(a, { closeWeekday: 3, closeHour: 2, closeMinute: 30 });
    expect(late?.weekly.status).toBe("tooShort");
    expect(late?.weekly.windowMs).toBe(29 * MINUTE);
    expect(late?.daily.status).toBe("ok");
    expect((await timing(a, { closeWeekday: 4 }))?.weekly.status).toBe("afterPlatformRun");
    expect((await timing(a, { dropDelayDays: 2 }))?.daily.status).toBe("clearsBeforeClose");
    expect((await timing(a, { closeMinute: 45 }))?.daily.status).toBe("tooShort");
  });

  it("is null off Yahoo, or for values out of range", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    expect(await timing(a)).toBeNull();
    const y = await yahooAuction({ weeklyMinutes: null });
    expect(await timing(y, { closeHour: 24 })).toBeNull();
    expect(await timing(y, { dropDelayDays: 0 })).toBeNull();
  });

  it("is the commissioner's only", async () => {
    const a = await yahooAuction({ weeklyMinutes: null });
    const manager = await a.member("B");
    await expect(
      manager.query(api.infinileague.auction.scheduleTiming.getScheduleTiming, {
        seasonId: a.seasonId,
        ...defaults,
      }),
    ).rejects.toThrow();
  });
});
