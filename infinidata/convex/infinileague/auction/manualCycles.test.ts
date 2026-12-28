// Story 90: commissioner-started (manual) cycles on Yahoo - who the picker
// offers, what startManualAuctionCycle accepts, and how the picked players
// bid and close.
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;

async function linkSeason(a: Auction, link: { yahooLeagueKey?: string; sleeperLeagueId?: string; espnLeagueId?: string }) {
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, link);
  });
}

async function yahooAuction(waiverFpids = [1, 2, 3]) {
  const a = await setupAuction({ waiverFpids, weeklyMinutes: null });
  await linkSeason(a, { yahooLeagueKey: "449.l.1" });
  await a.addPlayers({ 1: "One", 2: "Two", 3: "Three", 4: "Four", 5: "Five" });
  return a;
}

async function start(a: Auction, fpids: number[], durationMinutes = 30) {
  return await a.owner.mutation(api.infinileague.auction.cycles.startManualAuctionCycle, {
    seasonId: a.seasonId,
    fpids,
    durationMinutes,
  });
}

async function candidates(a: Auction) {
  const rows = await a.owner.query(api.infinileague.auction.players.listManualCycleCandidates, {
    seasonId: a.seasonId,
  });
  return rows.map((row) => row.fpid).sort((x, y) => x - y);
}

async function locks(a: Auction, cycleId: Id<"faAuctionCycles">) {
  return await a.t.run(async (ctx) =>
    (
      await ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_cycle", (q) => q.eq("cycleId", cycleId))
        .collect()
    )
      .map((row) => row.fpid)
      .sort((x, y) => x - y),
  );
}

describe("manual cycles on Yahoo", () => {
  it("offers only players on Yahoo's waiver list, not rostered or locked", async () => {
    const a = await yahooAuction([1, 2, 3, 4]);
    await a.syncRoster("A", [2]);
    await a.openManualCycle([3], 60);

    // 5 is a free agent (not on the waiver list), 2 rostered, 3 locked.
    expect(await candidates(a)).toEqual([1, 4]);
  });

  it("leaves out a waiver row whose clear time has passed", async () => {
    const a = await yahooAuction([1, 2]);
    await a.t.run(async (ctx) => {
      const row = await ctx.db
        .query("waiverPlayers")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", 2))
        .unique();
      await ctx.db.patch(row!._id, { clearsAt: Date.now() - MINUTE });
    });
    expect(await candidates(a)).toEqual([1]);
    await expect(start(a, [2])).rejects.toThrow("Not on Yahoo's waiver list: Two.");
  });

  it("starts a cycle for waiver players and locks each one", async () => {
    const a = await yahooAuction();
    const cycleId = await start(a, [1, 2, 2], 45);

    const cycle = await a.cycle(cycleId);
    expect(cycle).toMatchObject({ type: "manual", status: "open" });
    expect(cycle.closesAt).toBe(cycle.opensAt + 45 * MINUTE);
    expect(await locks(a, cycleId)).toEqual([1, 2]);
    // Picked players leave the picker.
    expect(await candidates(a)).toEqual([3]);
  });

  it("refuses a free agent, a rostered player and a locked one, by name", async () => {
    const a = await yahooAuction([1, 2, 3]);
    await a.syncRoster("A", [2]);
    await a.openManualCycle([3], 60);

    await expect(start(a, [1, 2, 3, 5])).rejects.toThrow(
      "These players can't go in a bid cycle. On a roster: Two. " +
        "Already in another open bid cycle: Three. Not on Yahoo's waiver list: Five.",
    );
    // Nothing was started for the one good pick either.
    const open = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_status", (q) => q.eq("seasonId", a.seasonId).eq("status", "open"))
        .collect(),
    );
    expect(open).toHaveLength(1);
  });

  it("puts the picked players on the Players tab under the manual cycle", async () => {
    const a = await yahooAuction();
    const cycleId = await start(a, [1]);
    const rows = await a.owner.query(api.infinileague.auction.players.getWaiverEligiblePlayers, {
      seasonId: a.seasonId,
    });
    expect(rows.find((row) => row.fpid === 1)).toMatchObject({ cycleType: "manual", cycleId });
    // Still on the waiver list, but no weekly run is open to bid in.
    expect(rows.find((row) => row.fpid === 2)).toMatchObject({ cycleType: "weekly" });
    expect(rows.find((row) => row.fpid === 2)?.cycleId).toBeUndefined();
  });

  it("takes bids and closes with a winner, freeing the lock", async () => {
    const a = await yahooAuction();
    const cycleId = await start(a, [1]);
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 6);
    expect(await a.board(1, cycleId)).toEqual({ price: 7, leader: "A", bidCount: 2 });

    await a.closeNow(cycleId);
    expect((await a.cycle(cycleId)).status).toBe("closed");
    expect(await a.state(1, cycleId)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedPrice: 7,
    });
    expect(await locks(a, cycleId)).toEqual([]);
  });

  it("voids a picked player rostered on Yahoo before close", async () => {
    const a = await yahooAuction();
    const cycleId = await start(a, [1]);
    await a.bid("A", 1, 10);
    await a.syncRoster("C", [1]);

    await a.closeNow(cycleId);
    const state = await a.state(1, cycleId);
    expect(state?.resolvedAt).toBeDefined();
    expect(state?.resolvedWinnerTeamId).toBeUndefined();
  });

  it("refuses a bid on a picked player once rostered", async () => {
    const a = await yahooAuction();
    await start(a, [1]);
    await a.syncRoster("C", [1]);
    await expect(a.bid("A", 1, 10)).rejects.toThrow("isn't currently up for bid");
  });
});

describe("manual cycles by platform", () => {
  it("still lets a Sleeper commissioner pick any unrostered, unlocked player", async () => {
    const a = await setupAuction({ waiverFpids: [], weeklyMinutes: null });
    await linkSeason(a, { sleeperLeagueId: "sl-1" });
    await a.addPlayers({ 1: "One", 2: "Two", 3: "Three" });
    await a.syncRoster("A", [2]);

    expect(await candidates(a)).toEqual([1, 3]);
    const cycleId = await start(a, [3]);
    expect(await locks(a, cycleId)).toEqual([3]);
    await expect(start(a, [2])).rejects.toThrow("On a roster: Two.");
  });

  it("drops a Sleeper manual pick from the Players tab once rostered", async () => {
    const a = await setupAuction({ waiverFpids: [], weeklyMinutes: null });
    await linkSeason(a, { sleeperLeagueId: "sl-1" });
    await a.addPlayers({ 1: "One", 2: "Two" });
    const cycleId = await start(a, [1, 2]);
    await a.syncRoster("A", [2]);

    const rows = await a.owner.query(api.infinileague.auction.players.getWaiverEligiblePlayers, {
      seasonId: a.seasonId,
    });
    expect(rows.map((row) => row.fpid)).toEqual([1]);
    expect(rows[0]).toMatchObject({ cycleType: "manual", cycleId });
    await expect(a.bid("B", 2, 5)).rejects.toThrow("isn't currently up for bid");
  });

  it("isn't offered on ESPN yet", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    await linkSeason(a, { espnLeagueId: "espn-1" });
    await a.addPlayers({ 1: "One" });

    expect(await candidates(a)).toEqual([]);
    await expect(start(a, [1])).rejects.toThrow(
      "Manual bid cycles are only available for Sleeper and Yahoo leagues.",
    );
  });

  it("is only for the commissioner", async () => {
    const a = await yahooAuction();
    const manager = await a.member("B");
    await expect(
      manager.mutation(api.infinileague.auction.cycles.startManualAuctionCycle, {
        seasonId: a.seasonId,
        fpids: [1],
        durationMinutes: 30,
      }),
    ).rejects.toThrow();
  });
});
