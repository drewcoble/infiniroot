import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { PENDING_MOVE_MS } from "../../lib/dropList";
import { HOUR, ROSTER_SPOTS, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

const DROP_MESSAGE = "Add a player to this bid's drop list";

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

type Auction = Awaited<ReturnType<typeof setupAuction>>;

// Drew's example (story 301): RB A drop X; RB B drop X, then Y; QB C drop Z.
const RB_A = 1;
const RB_B = 2;
const QB_C = 3;
const X = 901;
const Y = 902;
const Z = 903;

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

  it("accepts the bid with a player on its own list, and saves the list", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y]);
    expect(await a.bid("A", 1, 5, { drops: [Y, X] })).toMatchObject({ leading: true });
    expect(await a.bidDrops("A", 1)).toEqual([Y, X]);
  });

  it("a raise keeps the bid's list unless it sends a new one", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 5, { drops: [X] });
    await a.bid("A", 1, 8);
    expect(await a.bidDrops("A", 1)).toEqual([X]);
    await a.bid("A", 1, 9, { drops: [Y] });
    expect(await a.bidDrops("A", 1)).toEqual([Y]);
  });

  it("counts open spots as drops, one per winning bid", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [X, ...Array.from({ length: ROSTER_SPOTS - 3 }, (_, i) => 1000 + i)]);
    await a.bid("A", 1, 5);
    await a.bid("A", 2, 5);
    // At $1 the new bid comes after both leaders (same price, later player).
    await expect(a.bid("A", 3, 1)).rejects.toThrow(DROP_MESSAGE);
    await a.bid("A", 3, 1, { drops: [X] });
  });

  it("checks a raise as if it wins too", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await a.bid("B", 2, 20);
    await a.bid("A", 2, 10, { drops: [X] });
    await a.bid("A", 1, 5, { drops: [X] });
    // A leads 1 with X, its only player, and a raise on 2 would win at $21
    // and resolve before 1 ($1), leaving 1 without a drop.
    await expect(a.bid("A", 2, 25)).rejects.toThrow("leave your winning bid");
  });

  it("IR players don't take an active spot or count as a drop", async () => {
    const a = await setupAuction();
    const active = Array.from({ length: ROSTER_SPOTS }, (_, i) => 1000 + i);
    await a.syncRoster("A", [...active, 950], [950]);
    await expect(a.bid("A", 1, 5, { drops: [950] })).rejects.toThrow(DROP_MESSAGE);

    // One active player moves to IR: an active spot opens.
    await a.syncRoster("A", [...active, 950], [950, 1000]);
    await a.bid("A", 1, 5, { drops: [950] });
  });

  it("only rostered players go on a list, once each", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await expect(a.bid("A", 1, 5, { drops: [777] })).rejects.toThrow("on your roster");
    await expect(a.bid("A", 1, 5, { drops: [X, X] })).rejects.toThrow("only be on a bid's drop list once");
  });

  it("the commissioner bidding for a team sets that bid's list", async () => {
    const a = await setupAuction();
    await a.fillRoster("B", [X]);
    expect(await a.bid("B", 1, 5, { drops: [X] })).toMatchObject({ leading: true });
    expect(await a.bidDrops("B", 1)).toEqual([X]);
  });

  it("the commissioner acting for another team can't touch its other bids' lists", async () => {
    const a = await setupAuction();
    await a.addPlayers({ 1: "Secret Player" });
    await a.fillRoster("B", [X, Y]);
    await a.bid("B", 1, 5, { drops: [X] });
    await expect(a.bid("B", 2, 30, { drops: [X], add: { 1: [Y] } })).rejects.toThrow(
      "Only this team's managers",
    );
    // Short of a drop for another of B's bids: said without naming it.
    const error = await a.bid("B", 2, 30, { drops: [X] }).catch((e: Error) => e.message);
    expect(error).toContain("one of this team's winning bids");
    expect(error).not.toContain("Secret Player");
  });
});

describe("per-bid drop lists (story 301)", () => {
  async function drewsTeam(opts: Parameters<typeof setupAuction>[0] = {}) {
    const a = await setupAuction({ faabBudget: 300, ...opts });
    await a.addPlayers({ [RB_A]: "RB A", [RB_B]: "RB B", [QB_C]: "QB C", [X]: "RB X", [Y]: "RB Y", [Z]: "QB Z" });
    await a.fillRoster("A", [X, Y, Z]);
    return a;
  }

  it("takes Drew's example: one player on two bids' lists", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    await a.bid("A", RB_B, 10, { drops: [X, Y] });
    await a.bid("A", QB_C, 10, { drops: [Z] });
    expect(await a.bidDrops("A", RB_A)).toEqual([X]);
    expect(await a.bidDrops("A", RB_B)).toEqual([X, Y]);
    expect(await a.bidDrops("A", QB_C)).toEqual([Z]);
    for (const fpid of [RB_A, RB_B, QB_C]) expect(await a.shortDrop("A", fpid)).toBe(false);
  });

  it("refuses a bid when the lists don't hold enough different players", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    // Same price, so RB B (later fpid) is the one left without X.
    await expect(a.bid("A", RB_B, 1, { drops: [X] })).rejects.toThrow(DROP_MESSAGE);
    expect(await a.board(RB_B)).toBeNull();
  });

  it("Drew's concern: a higher bid sharing bid 1's only player names bid 1; the reconcile step fixes it", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    // RB B at its $30 max resolves before RB A ($1) and would take X.
    await expect(a.bid("A", RB_B, 30, { drops: [X] })).rejects.toThrow(
      "This bid would leave your winning bid on RB A without a drop",
    );
    expect(await a.previewDrops("A", RB_B, 30, [X])).toMatchObject({
      ok: false,
      thisBidShort: false,
      shortBids: [{ fpid: RB_A, playerName: "RB A" }],
      needed: 2,
      have: 1,
      shared: [{ fpid: X, alsoOnBids: [{ fpid: RB_A, playerName: "RB A" }] }],
    });
    expect(await a.previewDrops("A", RB_B, 30, [X], { [RB_A]: [Y] })).toMatchObject({
      ok: true,
      shortBids: [],
      needed: 2,
      have: 2,
    });

    // One call saves the new bid and the addition to RB A's list.
    await a.bid("A", RB_B, 30, { drops: [X], add: { [RB_A]: [Y] } });
    expect(await a.bidDrops("A", RB_A)).toEqual([X, Y]);
    expect(await a.bidDrops("A", RB_B)).toEqual([X]);
    const mine = await a.myDropList("A");
    expect(mine).toMatchObject({ winningBids: 2, needed: 2, have: 2 });
    const plan = new Map(mine.bids.map((row) => [row.fpid, row.plannedDrop]));
    expect(plan.get(RB_B)).toEqual({ dropFpid: X });
    expect(plan.get(RB_A)).toEqual({ dropFpid: Y });
  });

  it("the bid sheet shows your max, this bid's list and your other bids", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    await a.bid("A", RB_B, 7, { drops: [X, Y] });
    const sheet = await (await a.manager("A")).query(api.infinileague.auction.bids.getBidSheet, {
      seasonId: a.seasonId,
      teamId: a.teams.A as Id<"seasonTeams">,
      fpid: RB_B,
    });
    expect(sheet).toMatchObject({
      ownTeam: true,
      hasBid: true,
      leading: true,
      myMax: 7,
      // A raise has to go over your own max.
      minBid: 8,
      faabRemaining: 300,
      committed: 10,
      winningBids: 1,
      shortDrop: false,
      openSpots: 0,
      dropFpids: [X, Y],
      otherBids: [
        { fpid: RB_A, playerName: "RB A", leading: true, shortDrop: false, dropFpids: [X] },
      ],
    });
    expect(sheet!.roster.find((p) => p.fpid === X)).toMatchObject({ name: "RB X", reserve: false });

    // A new bid: nothing of yours yet, and the $1 rule over the current price.
    const fresh = await (await a.manager("A")).query(api.infinileague.auction.bids.getBidSheet, {
      seasonId: a.seasonId,
      teamId: a.teams.A as Id<"seasonTeams">,
      fpid: QB_C,
    });
    expect(fresh).toMatchObject({
      hasBid: false,
      myMax: null,
      currentPrice: null,
      committed: 17,
      winningBids: 2,
      dropFpids: [],
    });
  });

  it("an addition that fixes one bid but leaves another short saves nothing", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    await a.bid("A", QB_C, 10, { drops: [Y] });
    // RB B takes X, RB A then takes the added Y, and QB C is left short.
    await expect(
      a.bid("A", RB_B, 30, { drops: [X], add: { [RB_A]: [Y] } }),
    ).rejects.toThrow("winning bid on QB C without a drop");
    expect(await a.bidDrops("A", RB_A)).toEqual([X]);
    expect(await a.openBid("A", RB_B)).toBeNull();
  });

  it("additions only go on the team's other open bids", async () => {
    const a = await drewsTeam();
    await expect(a.bid("A", RB_B, 5, { drops: [X], add: { [RB_A]: [Y] } })).rejects.toThrow(
      "only add players to your other open bids",
    );
  });

  it("one open spot covers either bid", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [X, ...Array.from({ length: ROSTER_SPOTS - 2 }, (_, i) => 1000 + i)]);
    await a.bid("A", 1, 5, { drops: [X] });
    await a.bid("A", 2, 5, { drops: [X] });
    await expect(a.bid("A", 3, 1, { drops: [X] })).rejects.toThrow(DROP_MESSAGE);
  });

  it("an outbid frees a player for another bid", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    await expect(a.bid("A", RB_B, 1, { drops: [X] })).rejects.toThrow(DROP_MESSAGE);
    await a.bid("B", RB_A, 20);
    await a.bid("A", RB_B, 1, { drops: [X] });
  });

  it("canceling a leading $0 bid frees its player", async () => {
    const a = await drewsTeam({ settings: { startingBid: 0 } });
    await a.bid("A", RB_A, 0, { drops: [X] });
    await expect(a.bid("A", RB_B, 0, { drops: [X] })).rejects.toThrow(DROP_MESSAGE);
    await a.cancel("A", RB_A);
    await a.bid("A", RB_B, 0, { drops: [X] });
  });

  it("the sheet's query calls out shared players and counts needed against have", async () => {
    const a = await drewsTeam();
    await a.bid("A", RB_A, 10, { drops: [X] });
    await a.bid("A", RB_B, 10, { drops: [X, Y] });
    await a.bid("A", QB_C, 10, { drops: [Z] });
    const mine = await a.myDropList("A");
    expect(mine).toMatchObject({ winningBids: 3, needed: 3, have: 3, openSpots: 0 });
    const byFpid = new Map(mine.bids.map((row) => [row.fpid, row]));
    expect(byFpid.get(RB_A)?.shared).toEqual([{ fpid: X, alsoOnBids: [RB_B] }]);
    expect(byFpid.get(RB_B)?.shared).toEqual([
      { fpid: X, alsoOnBids: [RB_A] },
      { fpid: Y, alsoOnBids: [] },
    ]);
    expect(byFpid.get(RB_A)?.plannedDrop).toEqual({ dropFpid: X });
    expect(byFpid.get(RB_B)?.plannedDrop).toEqual({ dropFpid: Y });
    expect(byFpid.get(QB_C)?.plannedDrop).toEqual({ dropFpid: Z });
  });
});

describe("editing a bid's list", () => {
  it("can't remove a player a winning bid needs, and names that bid; being outbid frees it", async () => {
    const a = await setupAuction();
    await a.addPlayers({ 1: "Leading Player" });
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 10, { drops: [X] });

    await expect(a.setBidDrops("A", 1, [])).rejects.toThrow(
      "leave your winning bid on Leading Player without a drop",
    );
    // Swapping one player for another is fine.
    expect(await a.setBidDrops("A", 1, [Y])).toEqual([Y]);

    await a.bid("B", 1, 20);
    await a.setBidDrops("A", 1, []);
    expect(await a.bidDrops("A", 1)).toEqual([]);
  });

  it("can't take a shared player off one bid when the other then has none", async () => {
    const a = await setupAuction();
    await a.addPlayers({ 2: "Second Player" });
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 10, { drops: [X, Y] });
    await a.bid("A", 2, 10, { drops: [X] });
    // Bid 1 dropping X leaves 1 with Y and 2 with X: fine.
    await a.setBidDrops("A", 1, [Y]);
    // Bid 1 then taking X back first and dropping Y leaves 2 short.
    await expect(a.setBidDrops("A", 1, [X])).rejects.toThrow("Second Player");
  });

  it("a bid that isn't winning can change its list freely", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await a.bid("B", 1, 30);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.setBidDrops("A", 1, []);
    expect(await a.bidDrops("A", 1)).toEqual([]);
  });

  it("only rostered players go on a list, once each", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await a.bid("A", 1, 10, { drops: [X] });
    await expect(a.setBidDrops("A", 1, [777])).rejects.toThrow("on your roster");
    await expect(a.setBidDrops("A", 1, [X, X])).rejects.toThrow("only be on a bid's drop list once");
  });
});

describe("invalid bids", () => {
  it("a listed player traded away flags the leading bid; a new player clears it", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.bid("B", 1, 6);

    // X traded away on the platform; another player came back, so still
    // full. X leaves the bid's list.
    await a.fillRoster("A", [Z, Y]);
    expect(await a.bidDrops("A", 1)).toEqual([]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    expect(await a.state(1)).toMatchObject({ leaderShortDrop: true });
    expect(await a.board(1)).toMatchObject({ leader: "A", price: 7 });

    await a.setBidDrops("A", 1, [Y]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    expect((await a.state(1))?.leaderShortDrop).toBeUndefined();
  });

  it("a player on two bids traded away mid-run flags only the lower-priority bid", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 10, { drops: [X, Y] });
    await a.bid("A", 2, 10, { drops: [X, Y] });
    await a.bid("B", 1, 5);
    // 1 ($6) resolves before 2 ($1); with Y gone, only X is left - for 1.
    await a.fillRoster("A", [X, Z]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    expect(await a.shortDrop("A", 2)).toBe(true);
  });

  it("an open spot appearing in a roster sync clears the flag", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.fillRoster("A", [Z]);
    expect(await a.shortDrop("A", 1)).toBe(true);

    await a.syncRoster("A", Array.from({ length: ROSTER_SPOTS - 1 }, (_, i) => 2000 + i));
    expect(await a.shortDrop("A", 1)).toBe(false);
  });

  it("adding a player to a flagged bid in the reconcile step clears its flag", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y, Z]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.fillRoster("A", [Y, Z]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    await a.bid("A", 2, 5, { drops: [Z], add: { 1: [Y] }, manager: true });
    expect(await a.shortDrop("A", 1)).toBe(false);
  });

  it("a flagged bid's max stays held against the team's FAAB", async () => {
    const a = await setupAuction({ faabBudget: 100 });
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 60, { drops: [X] });
    await a.fillRoster("A", [Z, Y]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    await expect(a.bid("A", 2, 50, { drops: [Z] })).rejects.toThrow("remaining FAAB");
  });

  it("the public board says the leader is short a drop, nothing more", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.fillRoster("A", [Z]);
    const board = await (await a.member("C")).query(
      api.infinileague.auction.bids.getAuctionBoardState,
      { seasonId: a.seasonId },
    );
    expect(board.rows).toEqual([
      expect.objectContaining({ fpid: 1, leadingTeamName: "A", leaderShortDrop: true }),
    ]);
  });
});

describe("closeCycle: Drew's example in every win combination", () => {
  type Layout = "A higher price" | "B higher price" | "B's run closes first";
  const combos: string[][] = [
    ["A"],
    ["B"],
    ["C"],
    ["A", "B"],
    ["A", "C"],
    ["B", "C"],
    ["A", "B", "C"],
  ];
  const fpidOf: Record<string, number> = { A: RB_A, B: RB_B, C: QB_C };

  // Team A bids on all three with Drew's lists; team B pushes a price up
  // to set the close order, and outbids team A on the players it loses.
  async function run(layout: Layout, won: string[]) {
    const a = await setupAuction({ weeklyMinutes: 60, faabBudget: 500 });
    await a.fillRoster("A", [X, Y, Z]);
    const dailyB = layout === "B's run closes first" ? await a.openDailyCycle([RB_B], 30) : null;
    if (layout === "A higher price") await a.bid("B", RB_A, 5);
    if (layout === "B higher price") await a.bid("B", RB_B, 5);
    await a.bid("A", RB_A, 30, { drops: [X] });
    await a.bid("A", RB_B, 30, { drops: [X, Y] });
    await a.bid("A", QB_C, 30, { drops: [Z] });
    for (const name of ["A", "B", "C"]) {
      if (!won.includes(name)) await a.bid("B", fpidOf[name]!, 100);
    }
    await a.advance(HOUR);
    const state = async (name: string) =>
      await a.state(fpidOf[name]!, name === "B" && dailyB ? dailyB : a.weeklyCycleId);
    return { a, state };
  }

  for (const layout of ["A higher price", "B higher price", "B's run closes first"] as const) {
    for (const won of combos) {
      it(`${layout}: team A wins ${won.join(", ")}`, async () => {
        const { a, state } = await run(layout, won);
        const expected: Record<string, number> = {
          A: X,
          // B prefers X, but takes Y when A also wins.
          B: won.includes("A") ? Y : X,
          C: Z,
        };
        for (const name of ["A", "B", "C"]) {
          const result = await state(name);
          if (won.includes(name)) {
            expect(result).toMatchObject({
              resolvedWinnerTeamId: a.teams.A,
              resolvedDropFpid: expected[name],
            });
          } else {
            expect(result).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
          }
        }
      });
    }
  }
});

describe("closeCycle: drops", () => {
  it("two wins sharing a first choice: the earlier one gets it, the other its next player", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 20, { drops: [X, Y] });
    await a.bid("A", 2, 10, { drops: [X, Y] });
    await a.bid("B", 1, 5);

    await a.advance(HOUR);
    // Higher price (1, at $6) resolves first.
    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.A, resolvedDropFpid: X });
    expect(await a.state(2)).toMatchObject({ resolvedWinnerTeamId: a.teams.A, resolvedDropFpid: Y });
  });

  it("when only one of two is won, it takes the shared first choice", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [X, Y]);
    await a.bid("A", 1, 10, { drops: [X, Y] });
    await a.bid("A", 2, 10, { drops: [X, Y] });
    await a.bid("B", 1, 30);

    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedWinnerTeamId: a.teams.B, resolvedOpenSpot: true });
    expect(await a.state(2)).toMatchObject({ resolvedWinnerTeamId: a.teams.A, resolvedDropFpid: X });
  });

  it("an earlier run's win leaves a later run's bid the player it needs", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.fillRoster("A", [X, Y]);
    // The daily run closes first; its bid prefers X, the only player the
    // weekly bid has.
    const daily = await a.openDailyCycle([2], 30);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.bid("A", 2, 10, { drops: [X, Y] });
    await a.advance(HOUR / 2);
    expect(await a.state(2, daily)).toMatchObject({ resolvedDropFpid: Y });
    expect(await a.shortDrop("A", 1)).toBe(false);
    await a.advance(HOUR / 2);
    expect(await a.state(1)).toMatchObject({ resolvedDropFpid: X });
  });

  // The spot stays taken until the platform shows the new player.
  it("uses an open spot before any listed player", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const others = Array.from({ length: ROSTER_SPOTS - 2 }, (_, i) => 1000 + i);
    await a.syncRoster("A", [X, ...others]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.bid("A", 2, 5, { drops: [X] });

    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedOpenSpot: true });
    expect(await a.state(2)).toMatchObject({ resolvedDropFpid: X });

    // Neither move is on the platform yet: the open spot is spoken for and
    // X is used, so a new bid needs another player.
    await a.openDailyCycle([3], 60);
    await expect(a.bid("A", 3, 5)).rejects.toThrow(DROP_MESSAGE);

    // A move never made stops holding the spot after the pending window.
    vi.advanceTimersByTime(PENDING_MOVE_MS);
    await a.openDailyCycle([4], 60);
    await a.bid("A", 4, 5);
  });

  it("an open spot goes to the win whose list can't cover it", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const others = Array.from({ length: ROSTER_SPOTS - 2 }, (_, i) => 1000 + i);
    await a.syncRoster("A", [X, ...others]);
    // 1 resolves first ($6) and would rather take the open spot, but 2 has
    // no list, so 1 takes X.
    await a.bid("A", 1, 10, { drops: [X] });
    await a.bid("A", 2, 5);
    await a.bid("B", 1, 5);
    await a.advance(HOUR);
    expect(await a.state(1)).toMatchObject({ resolvedDropFpid: X });
    expect(await a.state(2)).toMatchObject({ resolvedOpenSpot: true });
  });
});

describe("bids from before per-bid lists", () => {
  // A bid placed under the old team list (story 93): no list of its own,
  // just an order of the team's list.
  async function legacyBid(a: Auction, fpid: number, teamList: number[], dropOrder?: number[]) {
    await a.t.run(async (ctx) => {
      const bidId = (await ctx.db
        .query("faAuctionBids")
        .withIndex("by_cycle_fpid_team", (q) =>
          q.eq("cycleId", a.weeklyCycleId!).eq("fpid", fpid).eq("teamId", a.teams.A as Id<"seasonTeams">),
        )
        .unique())!._id;
      await ctx.db.patch(bidId, {
        dropFpids: undefined,
        ...(dropOrder ? { dropOrder } : {}),
      });
      const existing = await ctx.db
        .query("faAuctionDropLists")
        .withIndex("by_season_team", (q) =>
          q.eq("seasonId", a.seasonId).eq("teamId", a.teams.A as Id<"seasonTeams">),
        )
        .unique();
      if (!existing) {
        await ctx.db.insert("faAuctionDropLists", {
          seasonId: a.seasonId,
          teamId: a.teams.A as Id<"seasonTeams">,
          fpids: teamList,
          updatedAt: Date.now(),
        });
      }
    });
  }

  it("reads its order of the old team list, and the migration saves it as its own", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [X, Y, Z]);
    await a.bid("A", 1, 10, { drops: [X] });
    await a.bid("A", 2, 10, { drops: [Y] });
    await legacyBid(a, 1, [X, Y, Z], [Z]);
    await legacyBid(a, 2, [X, Y, Z]);

    const mine = await a.myDropList("A");
    const byFpid = new Map(mine.bids.map((row) => [row.fpid, row.dropFpids]));
    expect(byFpid.get(1)).toEqual([Z, X, Y]);
    expect(byFpid.get(2)).toEqual([X, Y, Z]);

    const result = await a.t.mutation(
      internal.infinileague.auction.dropList.backfillBidDropLists,
      {},
    );
    expect(result).toEqual({ patched: 2 });
    expect(await a.bidDrops("A", 1)).toEqual([Z, X, Y]);
    expect(await a.bidDrops("A", 2)).toEqual([X, Y, Z]);
    expect(
      await a.t.mutation(internal.infinileague.auction.dropList.backfillBidDropLists, {}),
    ).toEqual({ patched: 0 });
  });
});

describe("closeCycle: flagged bids and results", () => {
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

  it("no query shows another team's drop lists, even to the commissioner", async () => {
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

  it("the commissioner can't read or change another team's drop lists", async () => {
    const a = await openRun();
    const lists = await a.owner.query(api.infinileague.auction.dropList.getMyDropList, {
      seasonId: a.seasonId,
    });
    expect(lists.map((l) => l.teamName)).toEqual(["A"]);
    await expect(
      a.owner.mutation(api.infinileague.auction.dropList.setBidDropList, {
        seasonId: a.seasonId,
        teamId: a.teams.B as Id<"seasonTeams">,
        fpid: 2,
        fpids: [],
      }),
    ).rejects.toThrow("Only this team's managers");
    // Bidding as B, the preview says only whether the bid can go in - not
    // B's other bids, its lists or how many players they hold.
    expect(
      await a.owner.query(api.infinileague.auction.dropList.previewBidDrops, {
        seasonId: a.seasonId,
        teamId: a.teams.B as Id<"seasonTeams">,
        fpid: 3,
        maxBid: 5,
        dropFpids: [],
      }),
    ).toEqual({
      ownTeam: false,
      ok: false,
      thisBidShort: true,
      shortBids: [],
      needed: null,
      have: null,
      shared: [],
    });
    await expect(
      a.owner.query(api.infinileague.auction.dropList.previewBidDrops, {
        seasonId: a.seasonId,
        teamId: a.teams.B as Id<"seasonTeams">,
        fpid: 3,
        maxBid: 5,
        dropFpids: [9203],
        addDrops: [{ fpid: 2, fpids: [9204] }],
      }),
    ).rejects.toThrow("Only this team's managers");
  });

  it("the commissioner's bid sheet for another team holds no max or drop list", async () => {
    const a = await openRun();
    const sheet = await a.owner.query(api.infinileague.auction.bids.getBidSheet, {
      seasonId: a.seasonId,
      teamId: a.teams.B as Id<"seasonTeams">,
      fpid: 2,
    });
    expect(sheet).toMatchObject({
      ownTeam: false,
      hasBid: true,
      leading: true,
      myMax: null,
      committed: null,
      winningBids: null,
      shortDrop: null,
      dropFpids: null,
      otherBids: null,
    });
    // B's own manager sees all of it.
    const own = await (await a.manager("B")).query(api.infinileague.auction.bids.getBidSheet, {
      seasonId: a.seasonId,
      teamId: a.teams.B as Id<"seasonTeams">,
      fpid: 2,
    });
    expect(own).toMatchObject({ ownTeam: true, myMax: 10, shortDrop: true, otherBids: [] });
  });

  it("another team's manager can't open a team's bid sheet or preview", async () => {
    const a = await openRun();
    const c = await a.member("C");
    await expect(
      c.query(api.infinileague.auction.bids.getBidSheet, {
        seasonId: a.seasonId,
        teamId: a.teams.A as Id<"seasonTeams">,
        fpid: 1,
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      c.query(api.infinileague.auction.dropList.previewBidDrops, {
        seasonId: a.seasonId,
        teamId: a.teams.A as Id<"seasonTeams">,
        fpid: 3,
        maxBid: 5,
      }),
    ).rejects.toThrow("Not authorized");
  });

  it("another team's manager can't read or change a drop list", async () => {
    const a = await openRun();
    const c = await a.member("C");
    const lists = await c.query(api.infinileague.auction.dropList.getMyDropList, {
      seasonId: a.seasonId,
    });
    expect(lists.map((l) => l.teamName)).toEqual(["C"]);
    await expect(
      c.mutation(api.infinileague.auction.dropList.setBidDropList, {
        seasonId: a.seasonId,
        teamId: a.teams.A as Id<"seasonTeams">,
        fpid: 1,
        fpids: [],
      }),
    ).rejects.toThrow("Only this team's managers");
  });

  it("a team's own manager sees each bid's list and its flags", async () => {
    const a = await openRun();
    const mine = await a.myDropList("B");
    expect(mine).toMatchObject({
      teamName: "B",
      winningBids: 1,
      needed: 1,
      have: 0,
      bids: [{ fpid: 2, leading: true, shortDrop: true, dropFpids: [], plannedDrop: null }],
    });
  });
});
