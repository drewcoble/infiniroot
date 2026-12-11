import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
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

  it("resolves higher prices first", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 2, 3);
    await a.bid("B", 1, 20);
    await a.bid("C", 1, 8);
    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedPrice: 9 });
    expect(await a.state(2)).toMatchObject({ resolvedPrice: 1 });
  });

  // Not built yet - fill in when the drop and roster-limit rules land.
  it.todo("a winner must name a drop when their roster is full");
  it.todo("voids or skips a win that would put a team over the roster limit");
  it.todo("a winner's named drop is released when the cycle closes");
});

// Default order: B #1, C #2, A #3.
describe("closeCycle: ties and the waiver order", () => {
  const byWaiverOrder = { settings: { tieBreakMode: "waiverOrder" as const }, weeklyMinutes: 60 };

  it("a tie on equal maxes goes to waiver order, and the winner moves to the bottom", async () => {
    const a = await setupAuction(byWaiverOrder);
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.B,
      resolvedPrice: 10,
      resolvedByTie: true,
    });
    expect(await a.waiverOrder()).toEqual(["C", "A", "B"]);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      waiverOrderBefore: [a.teams.B, a.teams.C, a.teams.A],
      waiverOrderAfter: [a.teams.C, a.teams.A, a.teams.B],
    });
  });

  it("a win with no tie leaves the order alone", async () => {
    const a = await setupAuction(byWaiverOrder);
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 9);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.A });
    expect((await a.state(1))?.resolvedByTie).toBeUndefined();
    expect(await a.waiverOrder()).toEqual(["B", "C", "A"]);
    expect((await a.cycle(a.weeklyCycleId)).waiverOrderAfter).toBeUndefined();
  });

  it("two ties in one run: the second sees the order after the first", async () => {
    const a = await setupAuction(byWaiverOrder);
    // Both B vs C ties; B (#1) leads both while bidding is open.
    await a.bid("C", 1, 10);
    await a.bid("B", 1, 10);
    await a.bid("C", 2, 5);
    await a.bid("B", 2, 5);
    expect((await a.board(2))?.leader).toBe("B");

    await a.advance(HOUR);
    // $10 resolves first: B wins and drops to the bottom (C, A, B), so C
    // is ahead of B for the $5 tie.
    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
    expect(await a.state(2)).toMatchObject({ resolvedWinnerTeamId: a.teams.C });
    expect(await a.waiverOrder()).toEqual(["A", "B", "C"]);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      waiverOrderBefore: [a.teams.B, a.teams.C, a.teams.A],
      waiverOrderAfter: [a.teams.A, a.teams.B, a.teams.C],
    });
  });

  it("a tie win in one run hands an open tie in another run to the next team", async () => {
    const a = await setupAuction({ ...byWaiverOrder, waiverFpids: [1] });
    const manual = await a.openManualCycle([7], 120);
    await a.bid("C", 1, 10);
    await a.bid("B", 1, 10);
    await a.bid("C", 7, 4);
    await a.bid("B", 7, 4);
    expect((await a.board(7, manual))?.leader).toBe("B");

    await a.advance(HOUR); // weekly closes, B to the bottom
    expect((await a.board(7, manual))?.leader).toBe("C");
  });

  it("warns the commissioner when a tie is decided while a team has no waiver position", async () => {
    const a = await setupAuction({
      ...byWaiverOrder,
      teams: { A: {}, B: { waiverPosition: 1 }, C: { waiverPosition: 2 } },
    });
    await a.bid("C", 1, 10);
    await a.bid("B", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
    const { warnings } = await a.cycle(a.weeklyCycleId);
    expect(warnings).toHaveLength(1);
    expect(warnings![0]).toContain("while A had no waiver position");

    const reports = await a.owner.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
    expect(reports).toEqual([
      expect.objectContaining({
        waiverOrderBefore: ["B", "C"],
        waiverOrderAfter: ["C", "B"],
        warnings,
      }),
    ]);
  });

  it("a tied team with no position falls back to first bid, with a warning", async () => {
    const a = await setupAuction({
      ...byWaiverOrder,
      teams: { A: {}, B: { waiverPosition: 1 } },
    });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.A });
    expect((await a.cycle(a.weeklyCycleId)).warnings).toHaveLength(1);
    // The winner joins the order at the bottom.
    expect(await a.waiverOrder()).toEqual(["B", "A"]);
  });

  it("first bid wins doesn't move the waiver order", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedByTie: true,
    });
    expect(await a.waiverOrder()).toEqual(["B", "C", "A"]);
  });
});
