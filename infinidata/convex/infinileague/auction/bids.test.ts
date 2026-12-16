import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import { MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

describe("placeBid: second-price math", () => {
  it("a lone bidder pays the starting bid", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 25);
    expect(await a.board(1)).toEqual({ price: 1, leader: "A", bidCount: 1 });
  });

  it("the leader pays the runner-up's max plus the increment", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 5);
    expect(await a.board(1)).toEqual({ price: 6, leader: "A", bidCount: 2 });
  });

  it("a higher max takes the lead at the old leader's max plus the increment", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 15);
    expect(await a.board(1)).toEqual({ price: 11, leader: "B", bidCount: 2 });
  });

  it("price never exceeds the leader's own max", async () => {
    const a = await setupAuction({ settings: { minIncrement: 5 } });
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 18);
    expect(await a.board(1)).toEqual({ price: 20, leader: "A", bidCount: 2 });
  });

  it("uses the top two maxes when three teams bid", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 12);
    await a.bid("C", 1, 22);
    expect(await a.board(1)).toEqual({ price: 23, leader: "A", bidCount: 3 });
  });

  it("a challenger must clear the visible price by the increment", async () => {
    const a = await setupAuction({ settings: { minIncrement: 2 } });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 4); // price 6
    await expect(a.bid("C", 1, 7)).rejects.toThrow("at least $8");
    await a.bid("C", 1, 8);
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 3 });
  });

  it("the first bid must meet the starting bid", async () => {
    const a = await setupAuction({ settings: { startingBid: 3 } });
    await expect(a.bid("A", 1, 2)).rejects.toThrow("at least $3");
    await a.bid("A", 1, 3);
    expect(await a.board(1)).toEqual({ price: 3, leader: "A", bidCount: 1 });
  });

  it("rejects negative and fractional amounts", async () => {
    const a = await setupAuction();
    await expect(a.bid("A", 1, -1)).rejects.toThrow("whole dollar amount");
    await expect(a.bid("A", 1, 2.5)).rejects.toThrow("whole dollar amount");
    expect(await a.state(1)).toBeNull();
  });
});

describe("placeBid: starting bid $0", () => {
  it("accepts a $0 claim and shows a $0 price", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.bid("A", 1, 0);
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
  });

  it("a $1 bid beats a $0 claim and pays $1", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.bid("A", 1, 0);
    expect(await a.bid("B", 1, 1)).toMatchObject({ leading: true, matchedLeader: false });
    expect(await a.board(1)).toEqual({ price: 1, leader: "B", bidCount: 2 });
  });

  it("a lone higher max still shows $0", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.bid("A", 1, 15);
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
  });
});

describe("launch defaults (no settings row)", () => {
  it("starts at $0 in $1 steps, with no tie setting", async () => {
    const a = await setupAuction({ settings: null });
    const settings = await a.owner.query(api.infinileague.auction.settings.getAuctionSettings, {
      seasonId: a.seasonId,
    });
    expect(settings).toMatchObject({ startingBid: 0, minIncrement: 1 });
    expect(settings).not.toHaveProperty("tieBreakMode");
  });

  it("a second $0 bid on a $0 player is accepted and ties - first bid leads", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0);
    expect(await a.bid("B", 1, 0)).toMatchObject({ leading: false, matchedLeader: true });
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 2 });
  });

  it("once the price is over $0, every new bid must be at least $1 over it", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 4); // A leads at 5
    await expect(a.bid("C", 1, 5)).rejects.toThrow("Your bid must be at least $6");
    await a.bid("C", 1, 6);
    expect(await a.board(1)).toEqual({ price: 7, leader: "A", bidCount: 3 });
  });

  it("a $0 bid uses no FAAB", async () => {
    const a = await setupAuction({ settings: null, teams: { A: { faabUsed: 100 }, B: {} } });
    await a.bid("A", 1, 0);
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
    await expect(a.bid("A", 2, 1)).rejects.toThrow("more than your $0 remaining");
  });
});

describe("cancelBid", () => {
  it("cancels a leading $0 bid and clears the board", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0);
    await a.cancel("A", 1);
    expect(await a.state(1)).toBeNull();
    // The player is open again at $0.
    await a.bid("B", 1, 0);
    expect(await a.board(1)).toEqual({ price: 0, leader: "B", bidCount: 1 });
  });

  it("re-ranks the auction when an outbid $0 bid is canceled", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0);
    await a.bid("B", 1, 5); // B leads at $1
    await a.cancel("A", 1);
    expect(await a.board(1)).toEqual({ price: 0, leader: "B", bidCount: 1 });
  });

  it("is refused once the bid is raised", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0);
    await a.bid("A", 1, 1);
    await expect(a.cancel("A", 1)).rejects.toThrow("Bids over $0 are locked in");
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
  });

  it("is refused without an open bid, or after the run closes", async () => {
    const a = await setupAuction({ settings: null, weeklyMinutes: 60 });
    await expect(a.cancel("A", 1)).rejects.toThrow("don't have an open bid");
    await a.bid("A", 1, 0);
    await a.advance(60 * MINUTE);
    await expect(a.cancel("A", 1)).rejects.toThrow("don't have an open bid");
  });

  it("doesn't extend the close", async () => {
    const a = await setupAuction({ settings: null, weeklyMinutes: 60 });
    await a.bid("A", 1, 0);
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(58 * MINUTE);
    await a.cancel("A", 1);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      closesAt: before.closesAt,
      closeJobId: before.closeJobId,
    });
  });
});

describe("placeBid: raise-only", () => {
  it("rejects a repeat or lower max from the leader", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await expect(a.bid("A", 1, 10)).rejects.toThrow("higher than your current max ($10)");
    await expect(a.bid("A", 1, 9)).rejects.toThrow("higher than your current max ($10)");
  });

  it("rejects a repeat or lower max from an outbid team", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 5);
    await expect(a.bid("B", 1, 5)).rejects.toThrow("higher than your current max ($5)");
    await expect(a.bid("B", 1, 4)).rejects.toThrow("higher than your current max ($5)");
  });

  it("an outbid team's raise must still clear price plus increment", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 5); // price 6
    await expect(a.bid("B", 1, 6)).rejects.toThrow("at least $7");
    await a.bid("B", 1, 9);
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
  });

  it("raises update the existing bid row instead of adding one", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("A", 1, 12);
    const rows = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionBids")
        .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", a.weeklyCycleId).eq("fpid", 1))
        .collect(),
    );
    expect(rows.map((r) => r.maxBid)).toEqual([12]);
  });
});

describe("placeBid: leader raising own max", () => {
  it("doesn't move the price", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 5); // price 6
    await a.bid("A", 1, 40);
    expect(await a.board(1)).toEqual({ price: 6, leader: "A", bidCount: 2 });
  });

  it("isn't held to price plus increment", async () => {
    const a = await setupAuction({ settings: { minIncrement: 5 } });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 6); // price min(10, 11) = 10
    // A challenger would need $15; the leader only needs more than $10.
    await a.bid("A", 1, 11);
    expect(await a.board(1)).toEqual({ price: 11, leader: "A", bidCount: 2 });
  });

  it("a lone leader's raise keeps the starting price", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("A", 1, 30);
    expect(await a.board(1)).toEqual({ price: 1, leader: "A", bidCount: 1 });
  });
});

// Default waiver order: B #1, C #2, A #3.
describe("placeBid: ties go to the first bid", () => {
  it("equal maxes go to the earlier current max, at that max", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    expect(await a.bid("B", 1, 10)).toMatchObject({ leading: false, matchedLeader: true });
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
    expect(await a.onWaiver(1)).toBe(false);
  });

  it("a tie lifts the price to the tied max, so a third team must beat it", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await expect(a.bid("C", 1, 10)).rejects.toThrow("at least $11");
    await a.bid("C", 1, 11);
    expect(await a.board(1)).toEqual({ price: 11, leader: "C", bidCount: 3 });
  });

  // Story 118: first bid compares when each team placed its current max,
  // so B's earlier first bid doesn't help a later raise to match.
  it("a later raise to match the leader's max loses the tie", async () => {
    const a = await setupAuction();
    await a.bid("B", 1, 5);
    await a.bid("A", 1, 10); // A leads at 6
    expect(await a.bid("B", 1, 10)).toMatchObject({ leading: false, matchedLeader: true });
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
  });

  it("a leader's raise moves its max time too", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 12); // B leads at 6
    await a.bid("A", 1, 12); // A matches later - B placed $12 first
    expect(await a.board(1)).toEqual({ price: 12, leader: "B", bidCount: 2 });
  });

  it("a lower bid isn't a match", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    expect(await a.bid("B", 1, 8)).toMatchObject({ leading: false, matchedLeader: false });
    expect(await a.tieStatus("B", 1)).toBeNull();
  });
});

describe("applyWaiver", () => {
  it("a matching bid is offered both Increase bid and Apply waiver #N", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 14);
    await a.bid("B", 1, 14);
    expect(await a.tieStatus("B", 1)).toMatchObject({
      price: 14,
      leading: false,
      rivalTeamName: "A",
      rivalWaiverPosition: 3,
      myWaiverPosition: 1,
      canApplyWaiver: true,
      blockedReason: null,
      // A's #3 is behind B's #1: A could only answer with a raise.
      rivalCanAnswerWithWaiver: false,
    });
    // The leader is told someone matched it.
    expect(await a.tieStatus("A", 1)).toMatchObject({ leading: true, rivalTeamName: "B" });
  });

  it("an applied waiver beats a leader with no waiver, at the same price", async () => {
    const a = await setupAuction();
    await a.bid("C", 1, 14); // waiver #2, bid first
    await a.bid("A", 1, 14); // waiver #3
    await a.applyWaiver("A", 1);
    expect(await a.board(1)).toEqual({ price: 14, leader: "A", bidCount: 2 });
    expect(await a.onWaiver(1)).toBe(true);
    expect(await a.tieStatus("A", 1)).toMatchObject({ leading: true, myWaiverApplied: true });
  });

  it("the old leader answers with a better spot and frees the challenger's waiver", async () => {
    const a = await setupAuction();
    await a.bid("C", 1, 14); // #2, bid first
    await a.bid("A", 1, 14); // #3
    await a.applyWaiver("A", 1);
    expect(await a.tieStatus("C", 1)).toMatchObject({
      leading: false,
      rivalOnWaiver: true,
      canApplyWaiver: true,
    });

    await a.applyWaiver("C", 1);
    expect(await a.board(1)).toEqual({ price: 14, leader: "C", bidCount: 2 });
    expect(await a.onWaiver(1)).toBe(true);
    // Only a raise is left for A here, and its waiver is free again.
    expect(await a.tieStatus("A", 1)).toMatchObject({
      leading: false,
      myWaiverApplied: false,
      canApplyWaiver: false,
      blockedReason: "spotBehind",
    });
    await expect(a.applyWaiver("A", 1)).rejects.toThrow("waiver #2 is ahead of yours (#3)");
    await a.bid("A", 1, 15);
    expect(await a.board(1)).toEqual({ price: 15, leader: "A", bidCount: 2 });
  });

  it("a worse spot can't answer an applied waiver", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 14); // #3, bid first
    await a.bid("B", 1, 14); // #1
    await a.applyWaiver("B", 1);
    expect(await a.tieStatus("A", 1)).toMatchObject({
      canApplyWaiver: false,
      blockedReason: "spotBehind",
    });
    await expect(a.applyWaiver("A", 1)).rejects.toThrow("waiver #1 is ahead of yours (#3)");
    expect(await a.board(1)).toMatchObject({ leader: "B" });
  });

  // Under the $1 rule only a $0 player can hold three equal maxes.
  it("three teams on one max: the better applied spot always leads", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0); // #3, bid first
    await a.bid("C", 1, 0); // #2
    await a.bid("B", 1, 0); // #1
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 3 });

    await a.applyWaiver("C", 1);
    expect(await a.board(1)).toMatchObject({ leader: "C" });
    await a.applyWaiver("B", 1);
    expect(await a.board(1)).toMatchObject({ leader: "B" });
    await expect(a.applyWaiver("C", 1)).rejects.toThrow("is ahead of yours");
    await expect(a.applyWaiver("A", 1)).rejects.toThrow("is ahead of yours");
  });

  // Story 118: one waiver per team, on one winning auction at a time,
  // across every open run.
  it("is refused in a daily run while on a winning weekly auction", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const daily = await a.openDailyCycle([7], 120);
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.applyWaiver("B", 1); // weekly
    await a.bid("A", 7, 5);
    await a.bid("B", 7, 5);
    expect(await a.tieStatus("B", 7)).toMatchObject({
      canApplyWaiver: false,
      blockedReason: "usedElsewhere",
      waiverHeldOn: { fpid: 1 },
    });
    await expect(a.applyWaiver("B", 7)).rejects.toThrow("Waivers can't be moved");
    expect(await a.board(7, daily)).toMatchObject({ leader: "A" });
  });

  it("is refused in the weekly run while on a winning daily auction", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const daily = await a.openDailyCycle([7], 120);
    await a.bid("A", 7, 5);
    await a.bid("B", 7, 5);
    await a.applyWaiver("B", 7); // daily
    expect(await a.board(7, daily)).toMatchObject({ leader: "B" });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await expect(a.applyWaiver("B", 1)).rejects.toThrow("Waivers can't be moved");
    expect(await a.board(1)).toMatchObject({ leader: "A" });
  });

  it("freed in one run when outbid, it can go to another run", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const daily = await a.openDailyCycle([7], 120);
    await a.bid("A", 7, 5);
    await a.bid("B", 7, 5);
    await a.applyWaiver("B", 7); // daily
    await a.bid("C", 7, 6); // B outbid there
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.applyWaiver("B", 1); // weekly
    expect(await a.board(1)).toMatchObject({ leader: "B" });
    expect(await a.board(7, daily)).toMatchObject({ leader: "C" });
  });

  it("is freed when its run closes", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    await a.openDailyCycle([7], 30);
    await a.bid("A", 7, 5);
    await a.bid("B", 7, 5);
    await a.applyWaiver("B", 7);
    await a.advance(30 * MINUTE); // daily closes: B wins on waiver
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await a.applyWaiver("B", 1);
    expect(await a.board(1)).toMatchObject({ leader: "B" });
  });

  it("one waiver at a time: a second tie in the same run can't use it", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("A", 2, 5);
    await a.bid("B", 1, 10);
    await a.bid("B", 2, 5);
    await a.applyWaiver("B", 1);
    expect(await a.tieStatus("B", 2)).toMatchObject({
      canApplyWaiver: false,
      blockedReason: "usedElsewhere",
      waiverHeldOn: { fpid: 1 },
    });
    // No moving it either: it stays on player 1 while B leads there.
    await expect(a.applyWaiver("B", 2)).rejects.toThrow("Waivers can't be moved");
    expect(await a.board(1)).toMatchObject({ leader: "B" });
    expect(await a.board(2)).toMatchObject({ leader: "A" });
  });

  it("is freed when the team is outbid there, and can go to another player", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("A", 2, 5);
    await a.bid("B", 1, 10);
    await a.bid("B", 2, 5);
    await a.applyWaiver("B", 1);
    await a.bid("C", 1, 11); // B outbid on player 1
    await a.applyWaiver("B", 2);
    expect(await a.board(2)).toMatchObject({ leader: "B" });
    expect(await a.onWaiver(2)).toBe(true);
  });

  it("is refused while leading or without a matching bid", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 8);
    await expect(a.applyWaiver("A", 1)).rejects.toThrow("only when your bid matches");
    await expect(a.applyWaiver("B", 1)).rejects.toThrow("only when your bid matches");
    await expect(a.applyWaiver("C", 1)).rejects.toThrow("don't have an open bid");
    await a.bid("C", 1, 10);
    await a.applyWaiver("C", 1);
    await expect(a.applyWaiver("C", 1)).rejects.toThrow("already leading");
  });

  it("a $0 tie plus a waiver takes the player for $0", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 2, 0); // #3, bid first
    expect(await a.bid("B", 2, 0)).toMatchObject({ leading: false, matchedLeader: true });
    await a.applyWaiver("B", 2);
    expect(await a.board(2)).toEqual({ price: 0, leader: "B", bidCount: 2 });
  });

  it("an all-in match can't raise but can apply a waiver", async () => {
    const a = await setupAuction({
      teams: { A: { waiverPosition: 2 }, B: { waiverPosition: 1, faabUsed: 86 } },
    });
    await a.bid("A", 1, 14);
    expect(await a.bid("B", 1, 14)).toMatchObject({ leading: false, matchedLeader: true });
    await expect(a.bid("B", 1, 15)).rejects.toThrow("more than your $14 remaining");
    await a.applyWaiver("B", 1);
    expect(await a.board(1)).toEqual({ price: 14, leader: "B", bidCount: 2 });
  });

  // All-in match: B has $54 left and leads player 2 at a $40 max, so its
  // available FAAB is $14 - exactly the $14 winning bid on player 1.
  describe("match and apply waiver (all-in)", () => {
    async function allInSetup(faabUsed = 46) {
      const a = await setupAuction({
        teams: {
          A: { waiverPosition: 2 },
          B: { waiverPosition: 1, faabUsed },
          C: { waiverPosition: 3 },
        },
      });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 13); // A leads at $14
      await a.bid("B", 2, 40);
      return a;
    }

    it("is accepted at exactly available FAAB and takes the lead on waiver", async () => {
      const a = await allInSetup();
      await expect(a.bid("B", 1, 14)).rejects.toThrow("at least $15");
      expect(await a.allInOption("B", 1)).toMatchObject({
        price: 14,
        myWaiverPosition: 1,
        leaderTeamName: "A",
        leaderCanAnswerWithWaiver: false,
      });
      expect(await a.matchAndApplyWaiver("B", 1, 14)).toEqual({
        leading: true,
        matchedLeader: false,
        waiverApplied: true,
      });
      expect(await a.board(1)).toEqual({ price: 14, leader: "B", bidCount: 3 });
      expect(await a.onWaiver(1)).toBe(true);
    });

    it("is refused when the bid is $1 under or over available FAAB", async () => {
      const over = await allInSetup(45); // $15 available
      expect(await over.allInOption("B", 1)).toBeNull();
      await expect(over.matchAndApplyWaiver("B", 1, 14)).rejects.toThrow(
        "exactly your available FAAB ($15)",
      );
      const under = await allInSetup(47); // $13 available
      expect(await under.allInOption("B", 1)).toBeNull();
      await expect(under.matchAndApplyWaiver("B", 1, 14)).rejects.toThrow(
        "exactly your available FAAB ($13)",
      );
      await expect(under.matchAndApplyWaiver("B", 1, 13)).rejects.toThrow(
        "match the current winning bid ($14) exactly",
      );
      expect(await under.board(1)).toEqual({ price: 14, leader: "A", bidCount: 2 });
    });

    // Bug 377: the bid sheet's "fix your other bids" additions go in with
    // the all-in match, as they do with a plain bid. B has a full roster
    // and leads player 2 at a $5 max with X as its only drop, so $81 used
    // leaves $14 available. The $14 all-in on player 1 outranks the $5 bid,
    // so listing X there too leaves player 2 without a drop unless Y is
    // added to player 2's list in the same call.
    it("takes additions to the team's other bids' drop lists", async () => {
      const X = 901;
      const Y = 902;
      const a = await setupAuction({
        teams: {
          A: { waiverPosition: 2 },
          B: { waiverPosition: 1, faabUsed: 81 },
          C: { waiverPosition: 3 },
        },
      });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 13); // A leads at $14
      await a.fillRoster("B", [X, Y]);
      await a.bid("B", 2, 5, { drops: [X], manager: true });
      expect(await a.allInOption("B", 1)).toMatchObject({ price: 14 });

      await expect(
        a.matchAndApplyWaiver("B", 1, 14, { drops: [X], manager: true }),
      ).rejects.toThrow("leave your winning bid on");
      expect(await a.board(1)).toEqual({ price: 14, leader: "A", bidCount: 2 });

      expect(
        await a.matchAndApplyWaiver("B", 1, 14, { drops: [X], add: { 2: [Y] }, manager: true }),
      ).toEqual({ leading: true, matchedLeader: false, waiverApplied: true });
      expect(await a.board(1)).toEqual({ price: 14, leader: "B", bidCount: 3 });
      const bidOn2 = await a.t.run(async (ctx) =>
        (await ctx.db.query("faAuctionBids").collect()).find(
          (row) => row.fpid === 2 && row.teamId === a.teams.B,
        ),
      );
      expect(bidOn2?.dropFpids).toEqual([X, Y]);
    });

    it("is refused when the team's waiver is already on a winning bid", async () => {
      const a = await allInSetup(26); // $74 left, $40 on player 2
      // B also leads player 3 at $20, held on its waiver.
      await a.bid("C", 3, 20);
      await a.bid("B", 3, 20);
      await a.applyWaiver("B", 3);
      expect(await a.board(3)).toMatchObject({ leader: "B" });
      // B's available FAAB: $74 - $40 - $20 = $14.
      expect(await a.allInOption("B", 1)).toBeNull();
      await expect(a.matchAndApplyWaiver("B", 1, 14)).rejects.toThrow(
        "already on a winning bid",
      );
    });

    it("is refused when the leader holds the tie on a better waiver spot", async () => {
      const a = await setupAuction({
        teams: {
          A: { waiverPosition: 2 },
          B: { waiverPosition: 3, faabUsed: 86 }, // $14 available
          C: { waiverPosition: 1 },
        },
      });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 14);
      await a.applyWaiver("C", 1); // C leads at $14 on waiver #1
      expect(await a.allInOption("B", 1)).toBeNull();
      await expect(a.matchAndApplyWaiver("B", 1, 14)).rejects.toThrow(
        "waiver #1 is ahead of yours (#3)",
      );
      expect(await a.board(1)).toEqual({ price: 14, leader: "C", bidCount: 2 });
    });

    it("is accepted against a leader on a worse waiver spot", async () => {
      const a = await setupAuction({
        teams: {
          A: { waiverPosition: 2 },
          B: { waiverPosition: 1, faabUsed: 86 }, // $14 available
          C: { waiverPosition: 3 },
        },
      });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 14);
      await a.applyWaiver("C", 1); // C leads at $14 on waiver #3
      expect(await a.allInOption("B", 1)).toMatchObject({ price: 14, myWaiverPosition: 1 });
      expect(await a.matchAndApplyWaiver("B", 1, 14)).toEqual({
        leading: true,
        matchedLeader: false,
        waiverApplied: true,
      });
      expect(await a.board(1)).toEqual({ price: 14, leader: "B", bidCount: 3 });
    });

    it("is refused while the team's waiver is on a winning auction in another run", async () => {
      const a = await setupAuction({
        waiverFpids: [1],
        teams: {
          A: { waiverPosition: 2 },
          B: { waiverPosition: 1, faabUsed: 66 },
          C: { waiverPosition: 3 },
        },
      });
      const daily = await a.openDailyCycle([7], 120);
      await a.bid("C", 7, 20);
      await a.bid("B", 7, 20);
      await a.applyWaiver("B", 7); // daily, $20 of B's $34
      expect(await a.board(7, daily)).toMatchObject({ leader: "B" });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 13); // weekly winning bid $14 = B's available FAAB
      expect(await a.allInOption("B", 1)).toBeNull();
      await expect(a.matchAndApplyWaiver("B", 1, 14)).rejects.toThrow(
        "already on a winning bid",
      );
    });

    // Story 118: a normal losing bid - the leader's max answers, the price
    // goes up to the all-in amount + $1 (capped at the leader's max), and
    // the waiver isn't used.
    it("against a higher hidden max: loses like any outbid, and the waiver stays free", async () => {
      const a = await setupAuction({
        settings: { startingBid: 0 },
        teams: { A: { waiverPosition: 2 }, B: { waiverPosition: 1, faabUsed: 86 }, C: {} },
      });
      await a.bid("A", 1, 20);
      await a.bid("C", 1, 13); // A leads at $14, max $20
      expect(await a.matchAndApplyWaiver("B", 1, 14)).toEqual({
        leading: false,
        matchedLeader: false,
        waiverApplied: false,
      });
      expect(await a.board(1)).toEqual({ price: 15, leader: "A", bidCount: 3 });
      expect(await a.onWaiver(1)).toBe(false);
      expect(await a.tieStatus("B", 1)).toBeNull();

      // Still free: B can apply it on another tie.
      await a.bid("C", 2, 0);
      await a.bid("B", 2, 0);
      await a.applyWaiver("B", 2);
      expect(await a.board(2)).toMatchObject({ leader: "B" });
    });

    it("against a hidden max $1 above: the price stops at the leader's max", async () => {
      const a = await setupAuction({
        settings: { startingBid: 0 },
        teams: { A: { waiverPosition: 2 }, B: { waiverPosition: 1, faabUsed: 86 }, C: {} },
      });
      await a.bid("A", 1, 15);
      await a.bid("C", 1, 13); // A leads at $14, max $15
      expect(await a.matchAndApplyWaiver("B", 1, 14)).toMatchObject({
        leading: false,
        waiverApplied: false,
      });
      expect(await a.board(1)).toEqual({ price: 15, leader: "A", bidCount: 3 });
    });

    it("extends the close like any challenger's bid", async () => {
      const a = await setupAuction({
        weeklyMinutes: 60,
        teams: { A: { waiverPosition: 2 }, B: { waiverPosition: 1, faabUsed: 86 }, C: {} },
      });
      await a.bid("A", 1, 14);
      await a.bid("C", 1, 13); // A leads at $14
      await a.advance(58 * MINUTE);
      await a.matchAndApplyWaiver("B", 1, 14);
      expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(Date.now() + 5 * MINUTE);
    });
  });

  it("a team with no waiver position isn't offered Apply waiver", async () => {
    const a = await setupAuction({ teams: { A: { waiverPosition: 1 }, B: {} } });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    expect(await a.tieStatus("B", 1)).toMatchObject({
      myWaiverPosition: null,
      canApplyWaiver: false,
      blockedReason: "noPosition",
    });
    await expect(a.applyWaiver("B", 1)).rejects.toThrow("no waiver position");
  });

  it("re-checks FAAB, since applying counts as a new bid", async () => {
    const a = await setupAuction({ teams: { A: {}, B: { waiverPosition: 1 } } });
    await a.bid("A", 1, 60);
    await a.bid("B", 1, 60);
    await a.bid("B", 2, 40); // B leads player 2: $40 committed
    await a.bid("B", 3, 1);
    await expect(a.applyWaiver("B", 1)).rejects.toThrow("commit $101 total");
    expect(await a.board(1)).toMatchObject({ leader: "A" });
  });

  it("extends the close like a challenger's bid, including the old leader's answer", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("C", 1, 14);
    await a.bid("A", 1, 14);
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(58 * MINUTE);
    await a.applyWaiver("A", 1);
    const afterApply = await a.cycle(a.weeklyCycleId);
    expect(afterApply.closesAt).toBe(Date.now() + 5 * MINUTE);
    expect(afterApply.closeJobId).not.toBe(before.closeJobId);

    await a.advance(4 * MINUTE);
    await a.applyWaiver("C", 1);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(Date.now() + 5 * MINUTE);
  });

  it("cancelling a $0 bid held on waiver hands the lead back", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 2, 0);
    await a.bid("B", 2, 0);
    await a.applyWaiver("B", 2);
    await a.cancel("B", 2);
    expect(await a.board(2)).toEqual({ price: 0, leader: "A", bidCount: 1 });
    expect(await a.onWaiver(2)).toBe(false);
  });
});

describe("placeBid: FAAB cap", () => {
  it("caps the sum of winning maxes in one cycle", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 60);
    await expect(a.bid("A", 2, 50)).rejects.toThrow(
      "commit $110 total across your winning bids - more than your $100 remaining",
    );
    // The rejected bid rolled back entirely.
    expect(await a.state(2)).toBeNull();
    await a.bid("A", 2, 40);
    expect(await a.board(2)).toMatchObject({ leader: "A" });
  });

  it("allows committing exactly the remaining FAAB", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 60);
    await a.bid("A", 2, 40);
    expect(await a.board(2)).toMatchObject({ leader: "A" });
  });

  it("caps across several open cycles at once", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const manual1 = await a.openManualCycle([2], 60);
    const manual2 = await a.openManualCycle([3], 120);

    await a.bid("A", 1, 50); // weekly
    await a.bid("A", 2, 30); // manual 1
    await expect(a.bid("A", 3, 21)).rejects.toThrow("commit $101 total");
    expect(await a.state(3, manual2)).toBeNull();
    await a.bid("A", 3, 20); // manual 2
    expect(await a.board(2, manual1)).toMatchObject({ leader: "A" });
    expect(await a.board(3, manual2)).toMatchObject({ leader: "A" });
  });

  it("counts a leader's raise against the cap", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 60);
    await a.bid("A", 2, 30);
    await expect(a.bid("A", 1, 71)).rejects.toThrow("commit $101 total");
    expect((await a.board(1))?.leader).toBe("A");
  });

  it("frees money when the team is outbid", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 60);
    await a.bid("B", 1, 70); // A no longer winning player 1
    await a.bid("A", 2, 90);
    expect(await a.board(2)).toMatchObject({ leader: "A" });
  });

  // Story 118: every bid is checked as if it wins, before ranking.
  it("refuses an over-budget bid even when it wouldn't take the lead", async () => {
    const a = await setupAuction({ teams: { A: {}, B: { faabUsed: 50 }, C: {} } });
    // B has $50 left; its $95 would lose to C's $99, but it's still refused.
    await a.bid("C", 3, 99);
    await expect(a.bid("B", 3, 95)).rejects.toThrow("more than your $50 remaining");
    expect(await a.board(3)).toEqual({ price: 1, leader: "C", bidCount: 1 });
  });

  it("counts the maxes of bids already led, even when this bid wouldn't lead", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 70); // A leads player 1
    await a.bid("C", 2, 40);
    await expect(a.bid("A", 2, 31)).rejects.toThrow("commit $101 total");
    await a.bid("A", 2, 30); // $100 fits, and loses to C
    expect(await a.board(2)).toMatchObject({ leader: "C" });
  });

  it("rejects a takeover bid the challenger can't afford, keeping the old leader", async () => {
    const a = await setupAuction({ teams: { A: {}, B: { faabUsed: 60 } } });
    await a.bid("A", 1, 30);
    await expect(a.bid("B", 1, 41)).rejects.toThrow("more than your $40 remaining");
    expect(await a.board(1)).toEqual({ price: 1, leader: "A", bidCount: 1 });
  });

  it("uses faabBudgetOverride and subtracts FAAB used", async () => {
    const a = await setupAuction({
      teams: { A: { faabBudgetOverride: 200, faabUsed: 50 }, B: {} },
    });
    await expect(a.bid("A", 1, 151)).rejects.toThrow("more than your $150 remaining");
    await a.bid("A", 1, 150);
  });

  it("counts a closed run's win at its price, not the max", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const manual = await a.openManualCycle([2], 60);
    await a.bid("A", 2, 80);
    await a.closeNow(manual);
    // Won at the $1 starting bid: $99 left, and the $80 max is free again.
    await expect(a.bid("A", 1, 100)).rejects.toThrow("more than your $99 remaining");
    await a.bid("A", 1, 99);
    expect(await a.board(1)).toMatchObject({ leader: "A" });
  });
});

describe("placeBid: anti-snipe", () => {
  it("leaves the close alone outside the window", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const before = await a.cycle(a.weeklyCycleId);
    await a.bid("A", 1, 10);
    const after = await a.cycle(a.weeklyCycleId);
    expect(after.closesAt).toBe(before.closesAt);
    expect(after.closeJobId).toBe(before.closeJobId);
  });

  it("extends the close to now + window and reschedules the close job", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(57 * MINUTE);
    await a.bid("A", 1, 10);

    const after = await a.cycle(a.weeklyCycleId);
    expect(after.closesAt).toBe(Date.now() + 5 * MINUTE);
    expect(after.closeJobId).not.toBe(before.closeJobId);
    expect((await a.scheduledJob(before.closeJobId!))?.state.kind).toBe("canceled");
    expect((await a.scheduledJob(after.closeJobId!))).toMatchObject({
      state: { kind: "pending" },
      scheduledTime: after.closesAt,
    });
  });

  it("stays open past the original close and closes at the extended time", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("B", 1, 5);
    await a.advance(58 * MINUTE);
    await a.bid("A", 1, 10); // extends to ~63 min
    const extendedClose = (await a.cycle(a.weeklyCycleId)).closesAt;

    await a.advance(3 * MINUTE); // past the original 60-minute close
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("open");
    await a.bid("B", 1, 12); // still biddable; extends again
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBeGreaterThan(extendedClose);

    await a.advance(6 * MINUTE);
    const closed = await a.cycle(a.weeklyCycleId);
    expect(closed.status).toBe("closed");
    expect(await a.state(1)).toMatchObject({
      resolvedWinnerTeamId: a.teams.B,
      resolvedPrice: 11,
    });
  });

  it("a challenger's bid in the window extends even when it doesn't take the lead", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 30);
    await a.advance(58 * MINUTE);
    await a.bid("B", 1, 5);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(Date.now() + 5 * MINUTE);
    expect((await a.board(1))?.leader).toBe("A");
  });

  // Story 118: only a team that isn't leading extends the close.
  it("a leader raising their own max in the window doesn't extend", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 10);
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(58 * MINUTE);
    await a.bid("A", 1, 31);
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      closesAt: before.closesAt,
      closeJobId: before.closeJobId,
    });
    expect(await a.board(1)).toEqual({ price: 11, leader: "A", bidCount: 2 });
  });

  it("a challenger taking the lead in the window extends", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    await a.advance(58 * MINUTE);
    await a.bid("B", 1, 20);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(Date.now() + 5 * MINUTE);
    expect((await a.board(1))?.leader).toBe("B");
  });

  it("antiSnipeMinutes 0 never extends", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { antiSnipeMinutes: 0 } });
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(59 * MINUTE);
    await a.bid("A", 1, 10);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(before.closesAt);
  });

  it("a rejected bid in the window doesn't extend", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    await a.bid("A", 1, 10);
    const before = await a.cycle(a.weeklyCycleId);
    await a.advance(58 * MINUTE);
    await expect(a.bid("A", 1, 10)).rejects.toThrow();
    expect(await a.cycle(a.weeklyCycleId)).toMatchObject({
      closesAt: before.closesAt,
      closeJobId: before.closeJobId,
    });
  });

  it("rejects bids once closesAt passes, even before the close job runs", async () => {
    const a = await setupAuction({ weeklyMinutes: 60 });
    // Close job still pending (e.g. the scheduler is running late).
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.weeklyCycleId, { closesAt: Date.now() - 1 });
    });
    await expect(a.bid("A", 1, 10)).rejects.toThrow("already closed");
  });

  it("extends a manual cycle the same way", async () => {
    const a = await setupAuction({ weeklyMinutes: null });
    const manual = await a.openManualCycle([7], 30);
    await a.advance(28 * MINUTE);
    await a.bid("A", 7, 10);
    expect((await a.cycle(manual)).closesAt).toBe(Date.now() + 5 * MINUTE);
  });
});

describe("placeBid: eligibility and access", () => {
  it("rejects a player not on waivers", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    await expect(a.bid("A", 99, 10)).rejects.toThrow("isn't currently up for bid");
  });

  it("rejects a rostered player", async () => {
    const a = await setupAuction();
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.B!,
        fpid: 1,
        syncedAt: Date.now(),
      });
    });
    await expect(a.bid("A", 1, 10)).rejects.toThrow("isn't currently up for bid");
  });

  it("rejects bidding for a team the caller doesn't manage", async () => {
    const a = await setupAuction();
    const strangerId = await a.t.run(async (ctx) => ctx.db.insert("users", {}));
    const stranger = a.t.withIdentity({ subject: `${strangerId}|s` });
    await expect(
      stranger.mutation(api.infinileague.auction.bids.placeBid, {
        seasonId: a.seasonId,
        teamId: a.teams.A!,
        fpid: 1,
        maxBid: 10,
      }),
    ).rejects.toThrow("don't have access");
  });
});
