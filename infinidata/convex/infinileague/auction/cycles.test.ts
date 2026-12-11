import { afterEach, describe, expect, it, vi } from "vitest";
import { HOUR, MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

describe("closeCycle", () => {
  it("fires on schedule and freezes winner and price", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.bid("C", 2, 5);

    await a.advance(HOUR);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("closed");
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedPrice: 13,
      resolvedAt: Date.now(),
    });
    expect(await a.state(2)).toMatchObject({
      resolvedWinnerTeamId: a.teams.C,
      resolvedPrice: 1,
    });
  });

  it("voids a player rostered on the platform before close", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.bid("B", 2, 8);
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.C!,
        fpid: 1,
        syncedAt: Date.now(),
      });
    });

    await a.advance(HOUR);
    const voided = await a.state(1);
    expect(voided?.resolvedAt).toBe(Date.now());
    expect(voided?.resolvedWinnerTeamId).toBeUndefined();
    expect(voided?.resolvedPrice).toBeUndefined();
    // Other players in the same cycle still resolve.
    expect(await a.state(2)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
  });

  it("voids a player whose waiver period cleared before close", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.t.run(async (ctx) => {
      const row = await ctx.db
        .query("waiverPlayers")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", 1))
        .unique();
      await ctx.db.patch(row!._id, { clearsAt: Date.now() + 30 * MINUTE });
    });

    await a.advance(HOUR);
    const voided = await a.state(1);
    expect(voided?.resolvedAt).toBeDefined();
    expect(voided?.resolvedWinnerTeamId).toBeUndefined();
  });

  it("voids a stale weekly bid on a player later locked to a manual cycle", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    const manual = await a.openManualCycle([1], 120);
    await a.bid("B", 1, 3); // now routes to the manual cycle

    await a.advance(HOUR);
    expect((await a.state(1))?.resolvedWinnerTeamId).toBeUndefined();
    expect(await a.board(1, manual)).toEqual({ price: 1, leader: "B", bidCount: 1 });
  });

  it("voids a manual-cycle player rostered before close and frees the lock", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const manual = await a.openManualCycle([7, 8], 30);
    await a.bid("A", 7, 10);
    await a.bid("B", 8, 10);
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.C!,
        fpid: 7,
        syncedAt: Date.now(),
      });
    });

    await a.advance(30 * MINUTE);
    expect((await a.cycle(manual)).status).toBe("closed");
    expect((await a.state(7, manual))?.resolvedWinnerTeamId).toBeUndefined();
    expect(await a.state(8, manual)).toMatchObject({
      resolvedWinnerTeamId: a.teams.B,
      resolvedPrice: 1,
    });
    const locks = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_cycle", (q) => q.eq("cycleId", manual))
        .collect(),
    );
    expect(locks).toEqual([]);
  });

  it("is a no-op on an already-closed cycle", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const first = await a.state(1);

    await a.advance(HOUR);
    await a.closeNow(a.weeklyCycleId);
    expect(await a.state(1)).toEqual(first);
  });

  it("rejects bids after close", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.advance(HOUR);
    await expect(a.bid("A", 1, 20)).rejects.toThrow("isn't currently up for bid");
  });

  it("doesn't touch team FAAB (platform sync owns faabSpent)", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const team = await a.t.run(async (ctx) => ctx.db.get(a.teams.A!));
    expect(team?.faabSpent).toBeUndefined();
  });

  // Not built yet - fill in when the drop and roster-limit rules land.
  it.todo("a winner must name a drop when their roster is full");
  it.todo("voids or skips a win that would put a team over the roster limit");
  it.todo("a winner's named drop is released when the cycle closes");
});
