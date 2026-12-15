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
    });
    // convex-test moves its clock a millisecond per commit, and the close
    // job commits its backstop first.
    expect(Math.abs((await a.state(1))!.resolvedAt! - Date.now())).toBeLessThan(1000);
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
    expect(Math.abs(voided!.resolvedAt! - Date.now())).toBeLessThan(1000);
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

  it("doesn't touch team.faabSpent (platform sync owns it; wins go to the ledger)", async () => {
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

  // Drop and roster-limit rules (Shortcut #93) - more in dropList.test.ts.
  it("a full-roster winner's win uses the first drop in its own order", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    await a.setDropOrder("A", 1, [902, 901]);
    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedDropFpid: 902,
    });
  });

  // Second place is never awarded it instead.
  it("fails a win that would put a team over the roster limit", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("B", 1, 8);
    await a.bid("A", 1, 20);
    // The listed drop is traded away and nothing replaces it before close.
    await a.fillRoster("A", [903]);
    await a.advance(HOUR);
    const result = await a.state(1);
    expect(result).toMatchObject({ resolvedFailedTeamId: a.teams.A, resolvedFailure: "noDrop" });
    expect(result?.resolvedWinnerTeamId).toBeUndefined();
    expect((await a.ledger("A")).concat(await a.ledger("B"))).toEqual([]);
  });

  it("a winner's drop leaves the team's other bids' lists when the cycle closes", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    const daily = await a.openDailyCycle([3], 120);
    await a.bid("A", 3, 5);
    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedDropFpid: 901 });
    expect(await a.bidDrops("A", 3)).toEqual([902]);
    expect(await a.myDropList("A")).toMatchObject({
      winningBids: 1,
      bids: [{ cycleId: daily, fpid: 3, dropFpids: [902], plannedDrop: { dropFpid: 902 } }],
    });
  });
});

// Default order: B #1, C #2, A #3.
describe("closeCycle: ties and the waiver order", () => {
  async function results(a: Awaited<ReturnType<typeof setupAuction>>) {
    return await a.owner.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
  }

  it("a win on waiver moves the winner to the bottom", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("C", 1, 10);
    await a.applyWaiver("C", 1);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.C,
      resolvedPrice: 10,
      resolvedByTie: true,
      resolvedOnWaiver: true,
      resolvedWaiverPosition: 2,
    });
    expect(await a.waiverOrder()).toEqual(["B", "A", "C"]);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      waiverOrderBefore: [a.teams.B, a.teams.C, a.teams.A],
      waiverOrderAfter: [a.teams.B, a.teams.A, a.teams.C],
    });
    expect(await results(a)).toEqual([
      expect.objectContaining({ winnerTeamName: "C", howWon: "tieWaiver", waiverPosition: 2 }),
    ]);
  });

  it("a tie won by bidding first leaves the order alone", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedByTie: true,
    });
    expect((await a.state(1))?.resolvedOnWaiver).toBeUndefined();
    expect(await a.waiverOrder()).toEqual(["B", "C", "A"]);
    expect((await a.cycle(a.weeklyCycleId)).waiverOrderAfter).toBeUndefined();
    expect((await results(a))[0]).toMatchObject({ howWon: "tieBidFirst", waiverPosition: null });
  });

  it("a win with no tie leaves the order alone", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 9);
    await a.bid("C", 2, 3);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.A });
    expect((await a.state(1))?.resolvedByTie).toBeUndefined();
    expect(await a.waiverOrder()).toEqual(["B", "C", "A"]);
    expect((await results(a)).map((r) => r.howWon).sort()).toEqual(["onlyBid", "outbid"]);
  });

  it("two waiver wins in one run: the second uses the order after the first", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    // $10 resolves first: B wins on #1 and drops to the bottom (C, A, B).
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.applyWaiver("B", 1);
    // $5: C applied #2 while bidding, but wins as #1 after B moved.
    await a.bid("A", 2, 5);
    await a.bid("C", 2, 5);
    await a.applyWaiver("C", 2);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.B,
      resolvedWaiverPosition: 1,
    });
    expect(await a.state(2)).toMatchObject({
      resolvedWinnerTeamId: a.teams.C,
      resolvedWaiverPosition: 1,
    });
    expect(await a.waiverOrder()).toEqual(["A", "B", "C"]);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      waiverOrderBefore: [a.teams.B, a.teams.C, a.teams.A],
      waiverOrderAfter: [a.teams.A, a.teams.B, a.teams.C],
    });
  });

  it("warns the commissioner when a tied team had no waiver position", async () => {
    const a = await setupAuction({
      weeklyMinutes: 60,
      teams: { A: {}, B: { waiverPosition: 1 }, C: { waiverPosition: 2 } },
    });
    await a.bid("B", 1, 10);
    await a.bid("A", 1, 10);
    await a.advance(HOUR);

    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
    const { warnings } = await a.cycle(a.weeklyCycleId);
    expect(warnings).toHaveLength(1);
    expect(warnings![0]).toContain("A couldn't apply a waiver: no waiver position");

    const reports = await a.owner.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
    expect(reports).toEqual([
      expect.objectContaining({ waiverOrderBefore: null, waiverOrderAfter: null, warnings }),
    ]);
  });
});
