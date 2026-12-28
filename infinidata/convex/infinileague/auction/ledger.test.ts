import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { computeRemainingFaab, computeSpentFaab, matchPlatformSpend } from "../../lib/faabLedger";
import { HOUR, setupAuction, type AuctionSetup } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

describe("computeRemainingFaab", () => {
  const entries = [
    { kind: "award" as const, amount: -30, platformStatus: "settled" as const },
    { kind: "award" as const, amount: -15, platformStatus: "pending" as const },
    { kind: "award" as const, amount: -5 }, // from before the league mirrored
    { kind: "adjustment" as const, amount: 10 },
    { kind: "trade" as const, amount: -8 },
  ];

  it("InfiniFaab only: budget plus every entry, ignoring the platform", () => {
    expect(
      computeRemainingFaab({ mode: "infinifaab", budget: 100, platformSpent: 70, entries }),
    ).toBe(100 - 30 - 15 - 5 + 10 - 8);
  });

  it("mirrored: budget minus platform spent, pending awards and adjustments", () => {
    expect(
      computeRemainingFaab({ mode: "mirrored", budget: 100, platformSpent: 35, entries }),
    ).toBe(100 - 35 - 15 + 10);
  });
});

describe("computeSpentFaab", () => {
  const entries = [
    { kind: "award" as const, amount: -30, platformStatus: "settled" as const },
    { kind: "award" as const, amount: -15, platformStatus: "pending" as const },
    { kind: "award" as const, amount: -12 },
    { kind: "awardVoid" as const, amount: 12 },
    { kind: "adjustment" as const, amount: 10 },
    { kind: "trade" as const, amount: -8 },
  ];

  it("InfiniFaab only: every award less voids, never adjustments or trades", () => {
    expect(computeSpentFaab({ mode: "infinifaab", platformSpent: 70, entries })).toBe(45);
  });

  it("mirrored: the platform's spent plus awards it hasn't seen yet", () => {
    expect(computeSpentFaab({ mode: "mirrored", platformSpent: 35, entries })).toBe(50);
  });

  it("is 0, not -0, with nothing spent", () => {
    expect(Object.is(computeSpentFaab({ mode: "infinifaab", platformSpent: 0, entries: [] }), 0)).toBe(true);
  });
});

describe("matchPlatformSpend", () => {
  const pending = [{ price: 10 }, { price: 20 }, { price: 5 }];

  it("settles the oldest awards the rise covers exactly", () => {
    expect(matchPlatformSpend(10, pending)).toEqual([{ price: 10 }]);
    expect(matchPlatformSpend(30, pending)).toEqual([{ price: 10 }, { price: 20 }]);
  });

  it("matches awards entered on the platform out of order", () => {
    expect(matchPlatformSpend(20, pending)).toEqual([{ price: 20 }]);
    expect(matchPlatformSpend(25, pending)).toEqual([{ price: 20 }, { price: 5 }]);
  });

  it("prefers the older of two awards at the same price", () => {
    const a = { price: 7, id: "a" };
    const b = { price: 7, id: "b" };
    expect(matchPlatformSpend(7, [{ price: 3, id: "x" }, a, b])).toEqual([a]);
  });

  it("returns null for a rise nothing explains, or a drop", () => {
    expect(matchPlatformSpend(12, pending)).toBeNull();
    expect(matchPlatformSpend(4, [])).toBeNull();
    expect(matchPlatformSpend(-5, pending)).toBeNull();
    expect(matchPlatformSpend(0, pending)).toEqual([]);
  });
});

async function setupLedger(opts: AuctionSetup = {}) {
  const a = await setupAuction(opts);

  async function ledger(team: string) {
    return await a.owner.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
    });
  }

  async function remaining(team: string) {
    return (await ledger(team))!.remaining;
  }

  async function dashboard(team: string) {
    const rows = await a.owner.query(api.infinileague.auction.bids.getAuctionDashboard, {
      seasonId: a.seasonId,
    });
    return rows.find((row) => row.teamId === a.teams[team])!.faabRemaining;
  }

  async function setMode(faabMode: "infinifaab" | "mirrored") {
    await a.owner.mutation(api.infinileague.auction.settings.setFaabMode, {
      seasonId: a.seasonId,
      faabMode,
    });
  }

  async function adjust(team: string, amount: number, note: string) {
    await a.owner.mutation(api.infinileague.auction.ledger.adjustFaab, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      amount,
      note,
    });
  }

  // A provider roster sync writing the platform's spent for one team.
  async function sync(team: string, faabSpent: number) {
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      fpids: [],
      faabSpent,
    });
  }

  async function mismatches() {
    return await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
      seasonId: a.seasonId,
    });
  }

  // A signed-in manager of one team (not the commissioner).
  async function member(team: string) {
    const userId = await a.t.run(async (ctx) => {
      const id = await ctx.db.insert("users", {});
      await ctx.db.insert("leagueTeamMembers", {
        seasonId: a.seasonId,
        teamId: a.teams[team]!,
        userId: id,
        joinedAt: Date.now(),
      });
      return id;
    });
    return a.t.withIdentity({ subject: `${userId}|session` });
  }

  return { ...a, ledger, remaining, dashboard, setMode, adjust, sync, mismatches, member };
}

describe("awards", () => {
  it("writes a ledger entry for each win: team, player, price, run", async () => {
    const a = await setupLedger({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.bid("C", 2, 5);
    await a.advance(HOUR);

    const entries = await a.t.run(async (ctx) => ctx.db.query("faAuctionLedger").collect());
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          teamId: a.teams.A,
          kind: "award",
          fpid: 1,
          amount: -13,
          cycleId: a.weeklyCycleId,
          cycleType: "weekly",
        }),
        expect.objectContaining({ teamId: a.teams.C, kind: "award", fpid: 2, amount: -1 }),
      ]),
    );
    // InfiniFaab only: nothing waits on the platform.
    expect(entries.every((entry) => entry.platformStatus === undefined)).toBe(true);
    expect(await a.remaining("A")).toBe(87);
    expect(await a.remaining("C")).toBe(99);
  });

  it("writes nothing for a voided result", async () => {
    const a = await setupLedger({ weeklyMinutes: 60 });
    await a.bid("A", 1, 20);
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.C!,
        fpid: 1,
        syncedAt: Date.now(),
      });
    });
    await a.advance(HOUR);
    expect(await a.t.run(async (ctx) => ctx.db.query("faAuctionLedger").collect())).toEqual([]);
    expect(await a.remaining("A")).toBe(100);
  });

  it("records a $0 win", async () => {
    const a = await setupLedger({ weeklyMinutes: 60, settings: { startingBid: 0 } });
    await a.bid("A", 1, 0);
    await a.advance(HOUR);
    const entries = await a.t.run(async (ctx) => ctx.db.query("faAuctionLedger").collect());
    expect(entries).toEqual([expect.objectContaining({ kind: "award", amount: 0, fpid: 1 })]);
    expect(Object.is(entries[0]!.amount, -0)).toBe(false);
  });
});

describe("cross-run double spend", () => {
  it("a daily run's win can't be spent again in the weekly run", async () => {
    const a = await setupLedger({ waiverFpids: [1] });
    const daily = await a.openDailyCycle([7], 60);
    await a.bid("A", 7, 70);
    await a.bid("B", 7, 59); // A leads at $60
    // Open together, the cap already spans both runs.
    await expect(a.bid("A", 1, 31)).rejects.toThrow("commit $101 total");

    await a.closeNow(daily);
    // Won at $60: $40 left, not the $100 the platform still shows.
    await expect(a.bid("A", 1, 41)).rejects.toThrow("more than your $40 remaining");
    await a.bid("A", 1, 40);
    expect(await a.board(1)).toMatchObject({ leader: "A" });
  });

  it("a weekly run's win can't be spent again in the next daily run", async () => {
    const a = await setupLedger({ weeklyMinutes: 60 });
    await a.bid("A", 1, 90);
    await a.bid("B", 1, 49); // A leads at $50
    await a.advance(HOUR);

    const daily = await a.openDailyCycle([7], 60);
    await expect(a.bid("A", 7, 51)).rejects.toThrow("more than your $50 remaining");
    await a.bid("A", 7, 50);
    expect(await a.board(7, daily)).toMatchObject({ leader: "A" });
  });

  it("two back-to-back daily wins both come off", async () => {
    const a = await setupLedger({ weeklyMinutes: null });
    const first = await a.openDailyCycle([7], 60);
    await a.bid("A", 7, 100);
    await a.bid("B", 7, 39); // $40
    await a.closeNow(first);
    const second = await a.openDailyCycle([8], 60);
    await a.bid("A", 8, 60);
    await a.bid("C", 8, 34); // $35
    await a.closeNow(second);

    expect(await a.remaining("A")).toBe(25);
    const third = await a.openDailyCycle([9], 60);
    await expect(a.bid("A", 9, 26)).rejects.toThrow("more than your $25 remaining");
    await a.bid("A", 9, 25);
    expect(await a.board(9, third)).toMatchObject({ leader: "A" });
  });
});

describe("dashboard", () => {
  it("shows the ledger number", async () => {
    const a = await setupLedger({ weeklyMinutes: 60, teams: { A: { faabUsed: 10 }, B: {} } });
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 19);
    await a.advance(HOUR);
    expect(await a.dashboard("A")).toBe(70);
    expect(await a.dashboard("B")).toBe(100);
  });

  it("shows each team's spent and waiver spot, which never move with bids", async () => {
    const a = await setupLedger({ weeklyMinutes: 60 });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.teams.A!, { auctionWaiverPosition: 2 });
      // A team with no InfiniFaab waiver spot yet shows none.
      await ctx.db.patch(a.teams.B!, { auctionWaiverPosition: undefined });
    });
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 19);
    await a.advance(HOUR);
    await a.openDailyCycle([7], 60);
    await a.bid("A", 7, 50);

    const rows = await a.owner.query(api.infinileague.auction.bids.getAuctionDashboard, {
      seasonId: a.seasonId,
    });
    expect(rows.find((row) => row.teamId === a.teams.A)).toMatchObject({
      faabRemaining: 80,
      faabSpent: 20,
      activeWinningBids: 1,
      waiverPosition: 2,
    });
    expect(rows.find((row) => row.teamId === a.teams.B)).toMatchObject({
      faabSpent: 0,
      waiverPosition: null,
    });
  });

  it("never moves as bids come in while a run is open", async () => {
    const a = await setupLedger();
    const before = await a.dashboard("A");
    await a.bid("A", 1, 40);
    await a.bid("A", 2, 25);
    await a.bid("B", 2, 30);
    expect(await a.dashboard("A")).toBe(before);
    expect(await a.remaining("A")).toBe(before);
  });
});

describe("adjustments", () => {
  it("moves the balance the cap and the dashboard use, with a note", async () => {
    const a = await setupLedger();
    await a.adjust("A", 15, "Won the weekly side bet");
    expect(await a.dashboard("A")).toBe(115);
    await expect(a.bid("A", 1, 116)).rejects.toThrow("more than your $115 remaining");
    await a.bid("A", 1, 115);

    await a.adjust("B", -40, "Late payment");
    expect(await a.remaining("B")).toBe(60);
    const ledger = await a.ledger("B");
    expect(ledger?.entries[0]).toMatchObject({
      kind: "adjustment",
      amount: -40,
      note: "Late payment",
    });
  });

  it("refuses $0, fractions, a missing note, and going below $0", async () => {
    const a = await setupLedger({ teams: { A: { faabUsed: 90 }, B: {} } });
    await expect(a.adjust("A", 0, "x")).rejects.toThrow("other than $0");
    await expect(a.adjust("A", 2.5, "x")).rejects.toThrow("whole dollar");
    await expect(a.adjust("A", 5, "   ")).rejects.toThrow("Add a note");
    await expect(a.adjust("A", -11, "x")).rejects.toThrow("has $10 left");
    await a.adjust("A", -10, "Down to zero");
    expect(await a.remaining("A")).toBe(0);
  });

  it("is commissioner-only", async () => {
    const a = await setupLedger();
    const manager = await a.member("A");
    await expect(
      manager.mutation(api.infinileague.auction.ledger.adjustFaab, {
        seasonId: a.seasonId,
        teamId: a.teams.A!,
        amount: 10,
        note: "Nice try",
      }),
    ).rejects.toThrow("Not authorized");
  });

  it("counts while mirrored too", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 20 }, B: {} } });
    await a.setMode("mirrored");
    await a.adjust("A", 5, "Platform glitch");
    expect(await a.remaining("A")).toBe(85);
  });
});

describe("InfiniFaab only", () => {
  it("still stores a lower spent without flagging it", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.sync("A", 10);
    expect(await a.mismatches()).toEqual([]);
    expect(await a.t.run(async (ctx) => (await ctx.db.get(a.teams.A!))?.faabSpent)).toBe(10);
    expect(await a.remaining("A")).toBe(100);
  });

  it("is the default and ignores the platform's spent", async () => {
    const a = await setupLedger({ weeklyMinutes: 60, teams: { A: { platformSpent: 30 }, B: {} } });
    expect(
      (await a.owner.query(api.infinileague.auction.settings.getAuctionSettings, {
        seasonId: a.seasonId,
      })).faabMode,
    ).toBe("infinifaab");
    expect(await a.remaining("A")).toBe(100);

    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    await a.sync("A", 45);
    expect(await a.remaining("A")).toBe(99);
    expect(await a.mismatches()).toEqual([]);
  });
});

describe("mirrored", () => {
  async function mirroredWin(price: number, platformSpent = 20) {
    const a = await setupLedger({
      weeklyMinutes: 60,
      teams: { A: { platformSpent }, B: { platformSpent: 0 } },
    });
    await a.setMode("mirrored");
    await a.bid("A", 1, 60);
    await a.bid("B", 1, price - 1); // A wins at `price`
    await a.advance(HOUR);
    return a;
  }

  it("counts the platform's spent plus awards it hasn't seen yet", async () => {
    const a = await mirroredWin(15);
    expect(await a.remaining("A")).toBe(100 - 20 - 15);
    expect(await a.dashboard("A")).toBe(65);
    expect((await a.ledger("A"))?.entries[0]).toMatchObject({
      kind: "award",
      amount: -15,
      platformStatus: "pending",
    });
    await a.openDailyCycle([7], 60);
    await expect(a.bid("A", 7, 66)).rejects.toThrow("more than your $65 remaining");
  });

  it("settles an award once the platform catches up, never counting it twice", async () => {
    const a = await mirroredWin(15);
    await a.sync("A", 35);
    expect(await a.remaining("A")).toBe(65);
    expect((await a.ledger("A"))?.entries[0]).toMatchObject({ platformStatus: "settled" });
    expect(await a.mismatches()).toEqual([]);

    // A later, unrelated sync with the same spent changes nothing.
    await a.sync("A", 35);
    expect(await a.remaining("A")).toBe(65);
  });

  it("settles only the awards a partial catch-up covers", async () => {
    const a = await setupLedger({ weeklyMinutes: 60, teams: { A: { platformSpent: 0 }, B: {} } });
    await a.setMode("mirrored");
    await a.bid("A", 1, 50);
    await a.bid("B", 1, 9); // $10
    await a.bid("A", 2, 50);
    await a.bid("B", 2, 19); // $20
    await a.advance(HOUR);
    expect(await a.remaining("A")).toBe(70);

    // The commissioner entered the $20 one first.
    await a.sync("A", 20);
    const statuses = (await a.ledger("A"))!.entries.map((e) => [e.amount, e.platformStatus]);
    expect(statuses).toEqual(
      expect.arrayContaining([
        [-20, "settled"],
        [-10, "pending"],
      ]),
    );
    expect(await a.remaining("A")).toBe(70);

    await a.sync("A", 30);
    expect(await a.remaining("A")).toBe(70);
    expect(await a.mismatches()).toEqual([]);
  });

  it("flags a change it can't match and keeps counting the award until settled", async () => {
    const a = await mirroredWin(15);
    await a.sync("A", 38); // +18, not the $15 award
    expect(await a.remaining("A")).toBe(100 - 38 - 15);
    const flags = await a.mismatches();
    expect(flags).toEqual([
      expect.objectContaining({
        teamId: a.teams.A,
        platformSpentBefore: 20,
        platformSpentAfter: 38,
        pendingTotal: 15,
      }),
    ]);

    const awardId = (await a.ledger("A"))!.entries[0]!.id;
    await a.owner.mutation(api.infinileague.auction.ledger.markAwardOnPlatform, {
      seasonId: a.seasonId,
      entryId: awardId,
    });
    expect(await a.remaining("A")).toBe(62);

    await a.owner.mutation(api.infinileague.auction.ledger.dismissFaabMismatch, {
      seasonId: a.seasonId,
      mismatchId: flags[0]!.id,
    });
    expect(await a.mismatches()).toEqual([]);
  });

  it("flags platform spend with nothing pending, and a drop in spent", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 10 }, B: { platformSpent: 10 } } });
    await a.setMode("mirrored");
    await a.sync("A", 25);
    await a.sync("B", 5);
    const flags = await a.mismatches();
    expect(flags.map((f) => [f.teamName, f.platformSpentAfter]).sort()).toEqual([
      ["A", 25],
      ["B", 5],
    ]);
    expect(await a.remaining("A")).toBe(75);
    // The drop doesn't raise B's remaining FAAB.
    expect(await a.remaining("B")).toBe(90);
  });

  async function storedSpent(a: Awaited<ReturnType<typeof setupLedger>>, team: string) {
    return await a.t.run(async (ctx) => (await ctx.db.get(a.teams[team]!))?.faabSpent);
  }

  it("a failed read (no faabSpent) leaves spent and remaining alone", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      fpids: [],
    });
    expect(await storedSpent(a, "A")).toBe(30);
    expect(await a.remaining("A")).toBe(70);
    expect(await a.mismatches()).toEqual([]);
  });

  it("holds the old spent on a drop until the commissioner accepts it", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    await a.sync("A", 0);
    expect(await storedSpent(a, "A")).toBe(30);
    expect(await a.remaining("A")).toBe(70);
    const flags = await a.mismatches();
    expect(flags).toEqual([expect.objectContaining({ kind: "drop", platformSpentAfter: 0 })]);

    // A real correction: accept the lower value.
    await a.sync("A", 25);
    await a.owner.mutation(api.infinileague.auction.ledger.acceptFaabDrop, {
      seasonId: a.seasonId,
      mismatchId: flags[0]!.id,
    });
    expect(await storedSpent(a, "A")).toBe(25);
    expect(await a.remaining("A")).toBe(75);
    expect(await a.mismatches()).toEqual([]);
    await a.sync("A", 25);
    expect(await a.mismatches()).toEqual([]);
  });

  it("closes the drop flag when a later reading is no longer lower", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    await a.sync("A", 0); // bad read
    const flags = await a.mismatches();
    expect(flags).toHaveLength(1);
    await a.sync("A", 40); // the real value
    // Only the ordinary unexplained-rise flag is left; the drop flag is closed.
    expect((await a.mismatches()).map((f) => f.kind)).toEqual([undefined]);
    expect(await storedSpent(a, "A")).toBe(40);

    // The old flag can't lower spent anymore.
    await a.owner.mutation(api.infinileague.auction.ledger.acceptFaabDrop, {
      seasonId: a.seasonId,
      mismatchId: flags[0]!.id,
    });
    expect(await storedSpent(a, "A")).toBe(40);
    expect(await a.remaining("A")).toBe(60);
  });

  it("closes the drop flag when the read returns to the stored value", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    await a.sync("A", 0);
    await a.sync("A", 30);
    expect(await a.mismatches()).toEqual([]);
  });

  it("accepting a flag that's already closed or out of date changes nothing", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    await a.sync("A", 0);
    const id = (await a.mismatches())[0]!.id;
    // Stored spent moved on without the sync path closing the flag.
    await a.t.run(async (ctx) => ctx.db.patch(a.teams.A!, { faabSpent: 45 }));
    await a.owner.mutation(api.infinileague.auction.ledger.acceptFaabDrop, {
      seasonId: a.seasonId,
      mismatchId: id,
    });
    expect(await storedSpent(a, "A")).toBe(45);
    // Closed now: a second accept is a no-op too.
    await a.owner.mutation(api.infinileague.auction.ledger.acceptFaabDrop, {
      seasonId: a.seasonId,
      mismatchId: id,
    });
    expect(await storedSpent(a, "A")).toBe(45);
    expect(await a.mismatches()).toEqual([]);
  });

  it("keeps one open drop flag when the read flips between 0 and the real value", async () => {
    const a = await setupLedger({ teams: { A: { platformSpent: 30 }, B: {} } });
    await a.setMode("mirrored");
    for (const spent of [0, 30, 0, 30, 0]) await a.sync("A", spent);
    expect(await a.mismatches()).toHaveLength(1);
    expect(await a.remaining("A")).toBe(70);
  });

  it("takes a team's first sync as its starting point", async () => {
    const a = await setupLedger({ teams: { A: {}, B: {} } });
    await a.setMode("mirrored");
    await a.sync("A", 40);
    expect(await a.mismatches()).toEqual([]);
    expect(await a.remaining("A")).toBe(60);
  });

  it("doesn't wait on the platform for a $0 win", async () => {
    const a = await setupLedger({
      weeklyMinutes: 60,
      settings: { startingBid: 0 },
      teams: { A: { platformSpent: 0 }, B: {} },
    });
    await a.setMode("mirrored");
    await a.bid("A", 1, 0);
    await a.advance(HOUR);
    expect((await a.ledger("A"))?.entries[0]).toMatchObject({ platformStatus: "settled" });
  });

  it("stops counting awards from before the switch to mirrored", async () => {
    const a = await setupLedger({ weeklyMinutes: 60, teams: { A: { platformSpent: 0 }, B: {} } });
    await a.bid("A", 1, 30); // InfiniFaab only, $1
    await a.advance(HOUR);
    expect(await a.remaining("A")).toBe(99);
    await a.setMode("mirrored");
    expect(await a.remaining("A")).toBe(100);
  });
});

describe("ledger history", () => {
  it("shows a team its own entries, newest first, with prices and never maxes", async () => {
    const a = await setupLedger({ weeklyMinutes: 60 });
    await a.adjust("A", 5, "Commish bonus");
    await a.bid("A", 1, 44);
    await a.bid("B", 1, 20); // A wins at $21, max $44
    await a.advance(HOUR);

    const manager = await a.member("A");
    const own = await manager.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
    });
    expect(own).toMatchObject({ teamId: a.teams.A, budget: 100, remaining: 84 });
    expect(own!.entries.map((e) => [e.kind, e.amount])).toEqual([
      ["award", -21],
      ["adjustment", 5],
    ]);
    expect(own!.entries[0]).toMatchObject({ cycleType: "weekly", platformStatus: null });
    for (const entry of own!.entries) expect(entry).not.toHaveProperty("maxBid");
  });

  it("hides other teams' ledgers from a manager, not from the commissioner", async () => {
    const a = await setupLedger();
    const manager = await a.member("A");
    await expect(
      manager.query(api.infinileague.auction.ledger.getFaabLedger, {
        seasonId: a.seasonId,
        teamId: a.teams.B! as Id<"seasonTeams">,
      }),
    ).rejects.toThrow("only see your own");
    expect((await a.ledger("B"))?.teamName).toBe("B");
    expect(
      await manager.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
  });
});
