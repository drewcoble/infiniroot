import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import { canStartRun, endOfEasternDay, nflWeekEndsAt } from "../../lib/seasonCalendar";
import { HOUR, MINUTE, setupAuction } from "./auction.testkit";

// Story 120: the season calendar. T0 is Sunday Oct 4 2026, 1 PM ET; the
// fixture's weekly run closes Wednesdays at noon ET (Oct 7, 16:00 UTC).

afterEach(() => {
  vi.useRealTimers();
});

const DAY = 24 * HOUR;
const FIRST_WEEKLY_CLOSE = Date.UTC(2026, 9, 7, 16);

type Auction = Awaited<ReturnType<typeof setupAuction>>;

async function openCycles(a: Auction) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faAuctionCycles")
      .withIndex("by_season_status", (q) => q.eq("seasonId", a.seasonId).eq("status", "open"))
      .collect(),
  );
}

async function ensure(a: Auction) {
  await a.t.mutation(internal.infinileague.auction.cycles.ensureSeasonCycles, {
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

const noStop = { kind: "none" as const };

describe("opening", () => {
  it("starts no weekly run before bidding opens, then starts one when it does", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    // Monday Oct 5, 9 AM ET = 13:00 UTC, 20 hours after T0.
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: { date: "2026-10-05", hour: 9, minute: 0 },
      stop: noStop,
      eliminatedTeamsCanBid: true,
    });
    expect((await settingsRow(a))?.biddingOpensAt).toBe(Date.UTC(2026, 9, 5, 13));
    await ensure(a);
    expect(await openCycles(a)).toHaveLength(0);

    // The opening itself starts the run, without waiting on the backstop.
    await a.advance(20 * HOUR);
    const [weekly] = await openCycles(a);
    expect(weekly).toMatchObject({ type: "weekly", closesAt: FIRST_WEEKLY_CLOSE });
  });

  it("with no opening date, behaves as before: a run starts as soon as the auction is on", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await ensure(a);
    expect(await openCycles(a)).toHaveLength(1);
  });

  it("is the commissioner's only", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    const manager = await a.member("B");
    await expect(
      manager.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
        seasonId: a.seasonId,
        opens: null,
        stop: noStop,
        eliminatedTeamsCanBid: true,
      }),
    ).rejects.toThrow();
    await expect(
      manager.mutation(api.infinileague.auction.calendar.setRunsPaused, {
        seasonId: a.seasonId,
        paused: true,
      }),
    ).rejects.toThrow();
  });

  it("rejects a stop before the opening, and a week out of range", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await expect(
      a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
        seasonId: a.seasonId,
        opens: { date: "2026-10-10", hour: 9, minute: 0 },
        stop: { kind: "date", date: "2026-10-09" },
        eliminatedTeamsCanBid: true,
      }),
    ).rejects.toThrow("stop after it opens");
    await expect(
      a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
        seasonId: a.seasonId,
        opens: null,
        stop: { kind: "playoffs", week: 19 },
        eliminatedTeamsCanBid: true,
      }),
    ).rejects.toThrow("1 to 18");
  });
});

describe("stopping", () => {
  it("never starts a weekly run that would close after the stop", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    // Week 4 ends Tuesday Oct 6, 3 AM ET - before Wednesday's close.
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "regularSeason", week: 4 },
      eliminatedTeamsCanBid: true,
    });
    expect((await settingsRow(a))?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 4));
    await a.advance(MINUTE);
    await ensure(a);
    expect(await openCycles(a)).toHaveLength(0);

    // Week 5 ends Oct 13, after the close: the run starts.
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "regularSeason", week: 5 },
      eliminatedTeamsCanBid: true,
    });
    await a.advance(MINUTE);
    expect(await openCycles(a)).toHaveLength(1);
  });

  it("pulls an open run in to close at the stop, and it closes cleanly", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 6);
    const stop = endOfEasternDay("2026-10-04");
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "date", date: "2026-10-04" },
      eliminatedTeamsCanBid: true,
    });
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(stop);

    await a.advance(stop - Date.now() + MINUTE);
    const closed = await a.cycle(a.weeklyCycleId);
    expect(closed.status).toBe("closed");
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedPrice: 7,
    });
    // Nothing new starts after the stop.
    await ensure(a);
    expect(await openCycles(a)).toHaveLength(0);
    await expect(a.bid("C", 2, 5)).rejects.toThrow();
  });

  it("the backstop leaves a commissioner-started run after the stop alone", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "date", date: "2026-10-04" },
      eliminatedTeamsCanBid: true,
    });
    await a.advance(DAY);
    const cycleId = await a.owner.mutation(api.infinileague.auction.cycles.openAuctionCycleNow, {
      seasonId: a.seasonId,
      durationMinutes: 120,
    });
    const closesAt = (await a.cycle(cycleId)).closesAt;
    expect(closesAt).toBeGreaterThanOrEqual(Date.now() + 119 * MINUTE);
    await a.advance(15 * MINUTE);
    await ensure(a);
    expect((await a.cycle(cycleId)).closesAt).toBe(closesAt);
    expect((await a.cycle(cycleId)).status).toBe("open");
  });

  it("the backstop doesn't pull an anti-snipe extension back to the stop", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: 60 });
    const closesAt = (await a.cycle(a.weeklyCycleId)).closesAt;
    await a.t.run(async (ctx) => {
      const row = await ctx.db
        .query("faAuctionSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .unique();
      await ctx.db.patch(row!._id, { biddingStopsAt: closesAt + MINUTE });
    });
    await a.bid("A", 1, 10);
    await a.advance(closesAt - Date.now() - 2 * MINUTE);
    await a.bid("B", 1, 15);
    const extended = (await a.cycle(a.weeklyCycleId)).closesAt;
    expect(extended).toBeGreaterThan(closesAt + MINUTE);
    await a.advance(2 * MINUTE);
    await ensure(a);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(extended);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("open");
  });

  it("sends a failed win back to the pool when no run can take it before the stop", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    // B's listed drop is traded away before close, so B's win fails.
    await a.fillRoster("B", [901]);
    await a.setDropList("B", [901]);
    await a.bid("B", 1, 10);
    await a.fillRoster("B", [903]);
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "date", date: "2026-10-04" },
      eliminatedTeamsCanBid: true,
    });
    await a.advance(DAY);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("closed");
    expect(await a.state(1)).toMatchObject({ resolvedFailure: "noDrop" });
    const lock = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", 1))
        .unique(),
    );
    expect(lock).toBeNull();
    expect(await openCycles(a)).toHaveLength(0);
  });
});

describe("default stop: when the league's season ends on the platform (story 279)", () => {
  async function linkYahoo(a: Auction) {
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
  }

  async function record(a: Auction, readings: Record<string, unknown>, provider = "yahoo") {
    await a.t.mutation(internal.infinileague.auction.settingsCheck.recordWaiverReadings, {
      seasonId: a.seasonId,
      provider: provider as "yahoo",
      readings: { usesFaab: true, ...readings },
    });
  }

  it("needs no commissioner choice: the stop follows Yahoo's last week, playoffs included", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    // Not read yet: no stop, so bidding never ends before Yahoo's does.
    expect((await settingsRow(a))?.biddingStopsAt).toBeUndefined();
    await record(a, { seasonEndWeek: 17, seasonEndDate: "2026-12-28" });
    const row = await settingsRow(a);
    expect(row?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 17));
    expect(row?.biddingStopKind).toBeUndefined();
    await ensure(a);
    expect(await openCycles(a)).toHaveLength(1);

    // Late in the playoffs the weekly run for Yahoo's last week still
    // starts: week 16 ends Tuesday Dec 29, and that run closes Wednesday
    // Dec 30 at noon ET, before week 17 ends on Jan 5. The run after it
    // would close after the season and doesn't start.
    expect(canStartRun(row!, nflWeekEndsAt(2026, 16), Date.UTC(2026, 11, 30, 17))).toBe(true);
    expect(canStartRun(row!, nflWeekEndsAt(2026, 17) - HOUR, Date.UTC(2027, 0, 6, 17))).toBe(
      false,
    );
  });

  it("moves with Yahoo: an earlier end pulls the open run in, a later one lets runs start", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    await record(a, { seasonEndWeek: 17 });
    await ensure(a);
    const [weekly] = await openCycles(a);
    expect(weekly?.closesAt).toBe(FIRST_WEEKLY_CLOSE);

    // The commissioner moves the playoffs so the season ends with week 4
    // (Tuesday Oct 6, 3 AM ET): the open run now closes then.
    await record(a, { seasonEndWeek: 4 });
    expect((await settingsRow(a))?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 4));
    expect((await a.cycle(weekly!._id)).closesAt).toBe(nflWeekEndsAt(2026, 4));

    // Back to week 17: the stop moves out again.
    await record(a, { seasonEndWeek: 17 });
    expect((await settingsRow(a))?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 17));
  });

  it("keeps the last known end when a read doesn't include it", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    await record(a, { seasonEndWeek: 17 });
    await record(a, {});
    expect((await settingsRow(a))?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 17));
  });

  it("ignores readings from a platform the league isn't linked to", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    await record(a, { seasonEndWeek: 4 }, "sleeper");
    expect((await settingsRow(a))?.biddingStopsAt).toBeUndefined();
  });

  it("leaves a commissioner's own stop alone, and 'doesn't stop' stays no stop", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "regularSeason", week: 14 },
      eliminatedTeamsCanBid: true,
    });
    await record(a, { seasonEndWeek: 17 });
    expect((await settingsRow(a))?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 14));

    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: noStop,
      eliminatedTeamsCanBid: true,
    });
    await record(a, { seasonEndWeek: 16 });
    const row = await settingsRow(a);
    expect(row?.biddingStopKind).toBe("none");
    expect(row?.biddingStopsAt).toBeUndefined();
  });

  it("going back to the default picks up Yahoo's end as last read", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: null });
    await linkYahoo(a);
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "regularSeason", week: 14 },
      eliminatedTeamsCanBid: true,
    });
    await record(a, { seasonEndWeek: 17, seasonEndDate: "2026-12-28" });
    await a.owner.mutation(api.infinileague.auction.calendar.updateSeasonCalendar, {
      seasonId: a.seasonId,
      opens: null,
      stop: { kind: "platform" },
      eliminatedTeamsCanBid: true,
    });
    const row = await settingsRow(a);
    expect(row?.biddingStopKind).toBeUndefined();
    expect(row?.biddingStopWeek).toBeUndefined();
    expect(row?.biddingStopsAt).toBe(nflWeekEndsAt(2026, 17));
  });
});

describe("pause and resume", () => {
  it("a pause starts no new run, but the open one keeps bidding and closes on time", async () => {
    const a = await setupAuction({ settings: { enabled: true }, weeklyMinutes: 60 });
    await a.owner.mutation(api.infinileague.auction.calendar.setRunsPaused, {
      seasonId: a.seasonId,
      paused: true,
    });
    expect((await settingsRow(a))?.runsPaused).toBe(true);
    await a.bid("A", 1, 10);
    await a.advance(HOUR + MINUTE);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("closed");
    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.A });

    await ensure(a);
    expect(await openCycles(a)).toHaveLength(0);

    // A drop while paused starts no daily run.
    await a.t.mutation(internal.infinileague.auction.drops.processDrops, {
      seasonId: a.seasonId,
      drops: [{ transactionId: "yahoo:1", fpid: 9, droppedAt: Date.now() - MINUTE }],
    });
    const logged = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionProcessedDrops")
        .withIndex("by_season_transaction_fpid", (q) =>
          q.eq("seasonId", a.seasonId).eq("transactionId", "yahoo:1").eq("fpid", 9),
        )
        .unique(),
    );
    expect(logged?.outcome).toBe("skippedNotRunning");
    expect(await openCycles(a)).toHaveLength(0);

    // Resuming starts the next weekly run right away.
    await a.owner.mutation(api.infinileague.auction.calendar.setRunsPaused, {
      seasonId: a.seasonId,
      paused: false,
    });
    expect((await settingsRow(a))?.runsPaused).toBeUndefined();
    await a.advance(MINUTE);
    const [weekly] = await openCycles(a);
    expect(weekly).toMatchObject({ type: "weekly", closesAt: FIRST_WEEKLY_CLOSE });
  });
});

describe("teams out of the playoffs", () => {
  async function eliminate(a: Auction, canBid: boolean, team: string) {
    await a.t.run(async (ctx) => {
      const row = await ctx.db
        .query("faAuctionSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .unique();
      await ctx.db.patch(row!._id, { eliminatedTeamsCanBid: canBid });
    });
    await a.t.mutation(internal.infinileague.auction.calendar.setEliminatedTeams, {
      seasonId: a.seasonId,
      teamIds: [a.teams[team]!],
    });
  }

  it("can still bid by default", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    await eliminate(a, true, "A");
    // The list isn't kept while eliminated teams can bid.
    expect((await settingsRow(a))?.eliminatedTeamIds).toBeUndefined();
    await a.bid("A", 1, 10);
    expect((await a.board(1))?.leader).toBe("A");
  });

  it("can't place, raise or apply a waiver when the league says so; their bids stay", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    await a.bid("A", 1, 10);
    await eliminate(a, false, "A");
    await expect(a.bid("A", 2, 5)).rejects.toThrow("out of the playoffs");
    await expect(a.bid("A", 1, 20)).rejects.toThrow("out of the playoffs");
    await expect(a.applyWaiver("A", 1)).rejects.toThrow("out of the playoffs");
    expect((await a.board(1))?.leader).toBe("A");
    await a.bid("B", 2, 5);
    expect((await a.board(2))?.leader).toBe("B");
  });
});
