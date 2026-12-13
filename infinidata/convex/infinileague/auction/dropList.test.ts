import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { PENDING_MOVE_MS } from "../../lib/dropList";
import { HOUR, ROSTER_SPOTS, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

const DROP_MESSAGE = "Add a player to your drop list";

// The run a failed weekly win's player was carried into.
async function carriedLock(a: Awaited<ReturnType<typeof setupAuction>>, fpid: number) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", fpid))
      .unique(),
  );
}

async function results(a: Awaited<ReturnType<typeof setupAuction>>) {
  return await a.owner.query(api.infinileague.auction.cycles.listResults, {
    seasonId: a.seasonId,
  });
}

describe("placeBid: drop check", () => {
  it("refuses a bid without a drop even when it wouldn't take the lead", async () => {
    const a = await setupAuction();
    await a.bid("B", 1, 20);
    await a.fillRoster("A");
    await expect(a.bid("A", 1, 5)).rejects.toThrow(DROP_MESSAGE);
    expect(await a.board(1)).toMatchObject({ leader: "B", bidCount: 1 });
  });

  it("refuses a $0 bid without a drop", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.fillRoster("A");
    await expect(a.bid("A", 1, 0)).rejects.toThrow(DROP_MESSAGE);
  });

  it("accepts the bid once a drop is listed", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    expect(await a.bid("A", 1, 5)).toMatchObject({ leading: true });
  });

  it("counts open spots as drops, one per winning bid", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [901, ...Array.from({ length: ROSTER_SPOTS - 3 }, (_, i) => 1000 + i)]);
    await a.bid("A", 1, 5);
    await a.bid("A", 2, 5);
    await expect(a.bid("A", 3, 5)).rejects.toThrow(DROP_MESSAGE);
    await a.setDropList("A", [901]);
    await a.bid("A", 3, 5);
  });

  it("checks a raise as if it wins too", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("B", 2, 20);
    await a.bid("A", 2, 10);
    await a.bid("A", 1, 5);
    // A leads 1 with its only drop, so a raise on 2 (not leading) is refused.
    await expect(a.bid("A", 2, 25)).rejects.toThrow(DROP_MESSAGE);
  });

  it("IR players don't take an active spot or count as a drop", async () => {
    const a = await setupAuction();
    const active = Array.from({ length: ROSTER_SPOTS }, (_, i) => 1000 + i);
    await a.syncRoster("A", [...active, 950], [950]);
    await a.setDropList("A", [950]);
    await expect(a.bid("A", 1, 5)).rejects.toThrow(DROP_MESSAGE);

    // One active player moves to IR: an active spot opens.
    await a.syncRoster("A", [...active, 950], [950, 1000]);
    await a.bid("A", 1, 5);
  });

  it("the commissioner bidding for a team uses that team's drop list", async () => {
    const a = await setupAuction();
    await a.fillRoster("B", [901]);
    await a.setDropList("B", [901]);
    expect(await a.bid("B", 1, 5)).toMatchObject({ leading: true });
  });
});

describe("drop list lock", () => {
  it("can't remove a drop a winning bid needs; being outbid frees it", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);

    await expect(a.setDropList("A", [])).rejects.toThrow("winning 1 bid");
    // Swapping one drop for another keeps the count.
    await a.setDropList("A", [902]);

    await a.bid("B", 1, 20);
    await a.setDropList("A", []);
    expect(await a.storedDropList("A")).toEqual([]);
  });

  it("an outbid frees the drop for another bid", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await expect(a.bid("A", 2, 5)).rejects.toThrow(DROP_MESSAGE);
    await a.bid("B", 1, 20);
    await a.bid("A", 2, 5);
  });

  it("canceling a leading $0 bid frees its drop", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 0);
    await expect(a.bid("A", 2, 0)).rejects.toThrow(DROP_MESSAGE);
    await a.cancel("A", 1);
    await a.bid("A", 2, 0);
  });

  it("only rostered players go on the list, once each", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await expect(a.setDropList("A", [777])).rejects.toThrow("on your roster");
    await expect(a.setDropList("A", [901, 901])).rejects.toThrow("only be on your drop list once");
  });
});

describe("invalid bids", () => {
  it("a listed player traded away flags the leading bid; a new drop clears it", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 6);

    // 901 traded away on the platform; 903 came back, so still full.
    await a.fillRoster("A", [903, 902]);
    expect(await a.storedDropList("A")).toEqual([]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    expect(await a.state(1)).toMatchObject({ leaderShortDrop: true });
    expect(await a.board(1)).toMatchObject({ leader: "A", price: 7 });

    await a.setDropList("A", [902]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    expect((await a.state(1))?.leaderShortDrop).toBeUndefined();
  });

  it("an open spot appearing in a roster sync clears the flag", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    expect(await a.shortDrop("A", 1)).toBe(true);

    await a.syncRoster("A", Array.from({ length: ROSTER_SPOTS - 1 }, (_, i) => 2000 + i));
    expect(await a.shortDrop("A", 1)).toBe(false);
  });

  it("only the bids past the team's drop count are flagged, last to close first", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 10);
    await a.bid("A", 2, 10);
    await a.bid("B", 1, 5);
    // 1 resolves first (higher price), so the bid on 2 is the one short.
    await a.fillRoster("A", [901, 903]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    expect(await a.shortDrop("A", 2)).toBe(true);
  });

  it("a flagged bid's max stays held against the team's FAAB", async () => {
    const a = await setupAuction({ faabBudget: 100 });
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 60);
    await a.fillRoster("A", [903, 902]);
    expect(await a.shortDrop("A", 1)).toBe(true);

    await a.setDropList("A", [902]);
    await expect(a.bid("A", 2, 50)).rejects.toThrow("remaining FAAB");
  });

  it("the public board says the leader is short a drop, nothing more", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    const board = await (await a.member("C")).query(
      api.infinileague.auction.bids.getAuctionBoardState,
      { seasonId: a.seasonId },
    );
    expect(board.rows).toEqual([
      expect.objectContaining({ fpid: 1, leadingTeamName: "A", leaderShortDrop: true }),
    ]);
  });
});

describe("closeCycle: drops", () => {
  it("two wins sharing a first choice take it in close order, then the next", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [902, 901]);
    await a.bid("A", 1, 20);
    await a.bid("A", 2, 10);
    await a.setDropOrder("A", 1, [901, 902]);
    expect(await a.setDropOrder("A", 2, [901])).toEqual([901, 902]);
    await a.bid("B", 1, 5);

    await a.advance(HOUR);
    // Higher price (1, at $6) resolves first.
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedDropFpid: 901,
    });
    expect(await a.state(2)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedDropFpid: 902,
    });
    expect(await a.storedDropList("A")).toEqual([]);
  });

  it("when only one of two is won, it takes the shared first choice", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 10);
    await a.bid("A", 2, 10);
    await a.bid("B", 1, 30);

    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.B,
      resolvedOpenSpot: true,
    });
    expect(await a.state(2)).toMatchObject({
      resolvedWinnerTeamId: a.teams.A,
      resolvedDropFpid: 901,
    });
    expect(await a.storedDropList("A")).toEqual([902]);
  });

  // The spot stays taken until the platform shows the new player.
  it("uses an open spot before any listed player", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const others = Array.from({ length: ROSTER_SPOTS - 2 }, (_, i) => 1000 + i);
    await a.syncRoster("A", [901, ...others]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.bid("A", 2, 5);

    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedOpenSpot: true });
    expect(await a.state(2)).toMatchObject({ resolvedDropFpid: 901 });

    // Neither move is on the platform yet: 901 is still rostered but off the
    // list, and the open spot is spoken for.
    await a.openDailyCycle([3], 60);
    await expect(a.bid("A", 3, 5)).rejects.toThrow(DROP_MESSAGE);

    // A move never made stops holding the spot after the pending window.
    vi.advanceTimersByTime(PENDING_MOVE_MS);
    await a.openDailyCycle([4], 60);
    await a.bid("A", 4, 5);
  });

  // No award, no FAAB, no second place; the player goes to the next run.
  it("a flagged bid that isn't fixed fails at close", async () => {
    const a = await setupAuction();
    await a.addPlayers({ 1: "Flagged Player" });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("B", 1, 6);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    expect(await a.shortDrop("A", 1)).toBe(true);

    await a.closeNow(a.weeklyCycleId);
    const result = await a.state(1);
    expect(result).toMatchObject({
      resolvedFailedTeamId: a.teams.A,
      resolvedFailure: "noDrop",
    });
    expect(result?.resolvedWinnerTeamId).toBeUndefined();
    expect(result?.resolvedPrice).toBeUndefined();
    expect((await a.ledger("A")).filter((e) => e.kind === "award")).toEqual([]);
    expect((await a.ledger("B")).filter((e) => e.kind === "award")).toEqual([]);

    const lock = await carriedLock(a, 1);
    expect(lock).toMatchObject({ carriedOver: true });
    const nextRun = await a.cycle(lock!.cycleId);
    expect(nextRun).toMatchObject({ type: "daily", status: "open" });
    expect((await a.cycle(a.weeklyCycleId)).warnings).toEqual([
      expect.stringContaining("A's win on Flagged Player failed: no drop left"),
    ]);
    expect(await results(a)).toEqual([
      expect.objectContaining({
        playerName: "Flagged Player",
        winnerTeamName: null,
        failedTeamName: "A",
        failure: "noDrop",
        howWon: null,
      }),
    ]);

    // Up for bid again in the next run.
    await a.bid("B", 1, 3);
    expect(await a.board(1, lock!.cycleId)).toMatchObject({ leader: "B" });
  });

  it("a carried-over player leaves the run once the waiver sync shows a free agent", async () => {
    const a = await setupAuction({ waiverFpids: [1, 2, 3] });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    await a.closeNow(a.weeklyCycleId);
    const lock = await carriedLock(a, 1);
    await a.bid("B", 1, 3);
    const waiverSync = async (fpids: number[]) =>
      await a.t.mutation(
        internal.infinileague.auction.waiverPlayersData.replaceWaiverPlayersForSeason,
        { seasonId: a.seasonId, rows: fpids.map((fpid) => ({ fpid })) },
      );

    // Still on waivers: stays.
    await waiverSync([1, 2]);
    expect(await carriedLock(a, 1)).not.toBeNull();

    // Waiver date wasn't extended: a free agent now.
    await waiverSync([2]);
    expect(await carriedLock(a, 1)).toBeNull();
    expect(await a.state(1, lock!.cycleId)).toBeNull();
    const bids = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionBids")
        .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", lock!.cycleId).eq("fpid", 1))
        .collect(),
    );
    expect(bids).toEqual([]);
    expect((await a.cycle(lock!.cycleId)).warnings).toEqual([
      expect.stringContaining("taken out of this run"),
    ]);
  });

  it("results show the drop each win used", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.addPlayers({ 1: "Won Player", 901: "Dropped Player" });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.bid("B", 2, 5);
    await a.advance(HOUR);

    const rows = await results(a);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fpid: 1, dropPlayerName: "Dropped Player", usedOpenSpot: false }),
        expect.objectContaining({ fpid: 2, dropPlayerName: null, usedOpenSpot: true }),
      ]),
    );
  });
});

describe("privacy: drop lists while a run is open", () => {
  // Every query a browser can call in InfiniFaab, as this viewer.
  async function everyQuery(
    a: Awaited<ReturnType<typeof setupAuction>>,
    viewer: Awaited<ReturnType<typeof a.member>> | typeof a.owner,
  ): Promise<string> {
    const seasonId = a.seasonId;
    const out: unknown[] = [
      await viewer.query(api.infinileague.auction.bids.getAuctionBoardState, { seasonId }),
      await viewer.query(api.infinileague.auction.bids.getBidsBoard, { seasonId }),
      await viewer.query(api.infinileague.auction.bids.getMyBids, { seasonId }),
      await viewer.query(api.infinileague.auction.bids.getAuctionDashboard, { seasonId }),
      await viewer.query(api.infinileague.auction.cycles.listResults, { seasonId }),
      await viewer.query(api.infinileague.auction.cycles.listRunReports, { seasonId }),
      await viewer.query(api.infinileague.auction.dropList.getMyDropList, { seasonId }),
      await viewer.query(api.infinileague.auction.participant.getMyParticipation, { seasonId }),
    ];
    return JSON.stringify(out);
  }

  // Exact fpid tokens, not digits inside a timestamp or id.
  function mentions(json: string, fpid: number): boolean {
    return new RegExp(`(?<![\\w.])${fpid}(?![\\w.])`).test(json);
  }

  async function openRun() {
    const a = await setupAuction();
    // A is the commissioner's own team.
    await a.fillRoster("A", [9101, 9102]);
    await a.fillRoster("B", [9201, 9202]);
    await a.setDropList("A", [9101, 9102]);
    await a.setDropList("B", [9201]);
    await a.bid("A", 1, 10);
    await a.bid("B", 2, 10);
    await a.setDropOrder("B", 2, [9201]);
    // B's only listed drop is traded: B's bid is flagged.
    await a.fillRoster("B", [9203, 9202]);
    await a.setDropList("B", [9202]);
    await a.fillRoster("B", [9203, 9204]);
    expect(await a.shortDrop("B", 2)).toBe(true);
    return a;
  }

  it("no query shows another team's drop list or order, even to the commissioner", async () => {
    const a = await openRun();
    // Put 9202 back on B's roster and list, so there's a live list to leak.
    await a.fillRoster("B", [9202, 9204]);
    await a.setDropList("B", [9202]);

    const asCommissioner = await everyQuery(a, a.owner);
    expect(mentions(asCommissioner, 9202)).toBe(false);
    const asB = await everyQuery(a, await a.member("B"));
    expect(mentions(asB, 9101) || mentions(asB, 9102)).toBe(false);
    expect(mentions(asB, 9202)).toBe(true);
    const asC = await everyQuery(a, await a.member("C"));
    for (const fpid of [9101, 9102, 9202]) expect(mentions(asC, fpid)).toBe(false);
  });

  it("tie and all-in views for another team carry no drop data", async () => {
    const a = await openRun();
    await a.fillRoster("B", [9202, 9204]);
    await a.setDropList("B", [9202]);
    const json = JSON.stringify([
      await a.tieStatus("B", 2),
      await a.allInOption("B", 2),
    ]);
    expect(mentions(json, 9202)).toBe(false);
  });

  it("the commissioner can't read or change another team's drop list or drop order", async () => {
    const a = await openRun();
    const lists = await a.owner.query(api.infinileague.auction.dropList.getMyDropList, {
      seasonId: a.seasonId,
    });
    expect(lists.map((l) => l.teamName)).toEqual(["A"]);
    await expect(
      a.owner.mutation(api.infinileague.auction.dropList.setDropList, {
        seasonId: a.seasonId,
        teamId: a.teams.B as Id<"seasonTeams">,
        fpids: [],
      }),
    ).rejects.toThrow("Only this team's managers");
    await expect(
      a.owner.mutation(api.infinileague.auction.dropList.setBidDropOrder, {
        seasonId: a.seasonId,
        teamId: a.teams.B as Id<"seasonTeams">,
        fpid: 2,
        order: [],
      }),
    ).rejects.toThrow("Only this team's managers");
  });

  it("another team's manager can't read or change a drop list", async () => {
    const a = await openRun();
    const c = await a.member("C");
    const lists = await c.query(api.infinileague.auction.dropList.getMyDropList, {
      seasonId: a.seasonId,
    });
    expect(lists.map((l) => l.teamName)).toEqual(["C"]);
    await expect(
      c.mutation(api.infinileague.auction.dropList.setDropList, {
        seasonId: a.seasonId,
        teamId: a.teams.A as Id<"seasonTeams">,
        fpids: [],
      }),
    ).rejects.toThrow("Only this team's managers");
  });

  it("a team's own manager sees its list, each bid's order, and its flags", async () => {
    const a = await openRun();
    const mine = await a.myDropList("B");
    expect(mine).toMatchObject({
      teamName: "B",
      drops: 0,
      winningBids: 1,
      bids: [{ fpid: 2, leading: true, shortDrop: true, dropOrder: [] }],
    });
  });
});
