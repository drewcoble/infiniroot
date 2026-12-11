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
    await expect(a.bid("B", 1, 0)).rejects.toThrow("at least $1");
    await a.bid("B", 1, 1);
    expect(await a.board(1)).toEqual({ price: 1, leader: "B", bidCount: 2 });
  });

  it("a lone higher max still shows $0", async () => {
    const a = await setupAuction({ settings: { startingBid: 0 } });
    await a.bid("A", 1, 15);
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
  });
});

describe("launch defaults (no settings row)", () => {
  it("starts at $0, steps $1, and breaks ties by waiver order", async () => {
    const a = await setupAuction({ settings: null });
    const settings = await a.owner.query(api.infinileague.auction.settings.getAuctionSettings, {
      seasonId: a.seasonId,
    });
    expect(settings).toMatchObject({
      startingBid: 0,
      minIncrement: 1,
      tieBreakMode: "waiverOrder",
    });
  });

  it("accepts a $0 first bid and rejects a second $0 bid", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 0);
    expect(await a.board(1)).toEqual({ price: 0, leader: "A", bidCount: 1 });
    await expect(a.bid("B", 1, 0)).rejects.toThrow("Your bid must be at least $1");
  });

  it("every new bid must be at least $1 over the current winning bid", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 4); // A leads at 5
    await expect(a.bid("C", 1, 5)).rejects.toThrow("Your bid must be at least $6");
    await a.bid("C", 1, 6);
    expect(await a.board(1)).toEqual({ price: 7, leader: "A", bidCount: 3 });
  });

  it("a tie on equal maxes goes to the better waiver position", async () => {
    const a = await setupAuction({ settings: null });
    await a.bid("A", 1, 4); // waiver #3
    await a.bid("A", 1, 10);
    await a.bid("C", 1, 10); // waiver #2, matches A's hidden max later
    expect(await a.board(1)).toEqual({ price: 10, leader: "C", bidCount: 2 });
  });

  it("a $0 bid uses no FAAB", async () => {
    const a = await setupAuction({ settings: null, teams: { A: { faabSpent: 100 }, B: {} } });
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

describe("placeBid: ties", () => {
  it("earliest: the first bid at the tied max wins, at that max", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
  });

  it("a tie lifts the price to the tied max, so a third team must beat it", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await expect(a.bid("C", 1, 10)).rejects.toThrow("at least $11");
    await a.bid("C", 1, 11);
    expect(await a.board(1)).toEqual({ price: 11, leader: "C", bidCount: 3 });
  });

  // Story 118: first bid wins compares when each team placed its current
  // max, so B's earlier first bid doesn't help a later raise to match.
  it("earliest: a later raise to match the leader's max loses the tie", async () => {
    const a = await setupAuction();
    await a.bid("B", 1, 5);
    await a.bid("A", 1, 10); // A leads at 6
    await a.bid("B", 1, 10); // B ties A's max with a later raise
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
  });

  it("earliest: a leader's raise moves its max time too", async () => {
    const a = await setupAuction();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 12); // B leads at 6
    await a.bid("A", 1, 12); // A matches later - B placed $12 first
    expect(await a.board(1)).toEqual({ price: 12, leader: "B", bidCount: 2 });
  });

  it("waiverOrder: the better waiver position wins regardless of bid time", async () => {
    const a = await setupAuction({ settings: { tieBreakMode: "waiverOrder" } });
    await a.bid("A", 1, 10); // waiver #3
    await a.bid("B", 1, 10); // waiver #1
    expect(await a.board(1)).toEqual({ price: 10, leader: "B", bidCount: 2 });
  });

  it("waiverOrder: a worse waiver position can't take a tie from the leader", async () => {
    const a = await setupAuction({ settings: { tieBreakMode: "waiverOrder" } });
    await a.bid("C", 1, 5); // waiver #2
    await a.bid("B", 1, 10); // waiver #1, leads at 6
    await a.bid("C", 1, 10);
    expect(await a.board(1)).toEqual({ price: 10, leader: "B", bidCount: 2 });
  });

  it("waiverOrder: a higher max still beats a better waiver position", async () => {
    const a = await setupAuction({ settings: { tieBreakMode: "waiverOrder" } });
    await a.bid("B", 1, 10);
    await a.bid("A", 1, 11);
    expect(await a.board(1)).toEqual({ price: 11, leader: "A", bidCount: 2 });
  });

  it("waiverOrder: falls back to earliest when a team has no waiver position", async () => {
    const a = await setupAuction({
      settings: { tieBreakMode: "waiverOrder" },
      teams: { A: {}, B: { waiverPosition: 1 } },
    });
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    expect(await a.board(1)).toEqual({ price: 10, leader: "A", bidCount: 2 });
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

  it("doesn't cap a bid that doesn't take the lead", async () => {
    const a = await setupAuction({ teams: { A: {}, B: { faabSpent: 50 }, C: {} } });
    // B has $50 left, but its $95 loses to C's $99, so it commits nothing.
    await a.bid("C", 3, 99);
    await a.bid("B", 3, 95);
    expect(await a.board(3)).toMatchObject({ leader: "C", price: 96 });
  });

  it("rejects a takeover bid the challenger can't afford, keeping the old leader", async () => {
    const a = await setupAuction({ teams: { A: {}, B: { faabSpent: 60 } } });
    await a.bid("A", 1, 30);
    await expect(a.bid("B", 1, 41)).rejects.toThrow("more than your $40 remaining");
    expect(await a.board(1)).toEqual({ price: 1, leader: "A", bidCount: 1 });
  });

  it("uses faabBudgetOverride and subtracts faabSpent", async () => {
    const a = await setupAuction({
      teams: { A: { faabBudgetOverride: 200, faabSpent: 50 }, B: {} },
    });
    await expect(a.bid("A", 1, 151)).rejects.toThrow("more than your $150 remaining");
    await a.bid("A", 1, 150);
  });

  it("ignores winning bids in closed cycles", async () => {
    const a = await setupAuction({ waiverFpids: [1] });
    const manual = await a.openManualCycle([2], 60);
    await a.bid("A", 2, 80);
    await a.closeNow(manual);
    // Closed-cycle wins no longer count. faabSpent only moves when the
    // platform syncs, so the full $100 is open again (see report).
    await a.bid("A", 1, 100);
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
