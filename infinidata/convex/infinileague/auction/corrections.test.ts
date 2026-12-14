import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { HOUR, setupAuction, type AuctionSetup } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

// Story 97. The fixture's clock starts Sunday 2026-10-04 17:00 UTC, with a
// Wednesday weekly close, so a win voided right after the one-hour run
// closes goes into Monday's (2026-10-05) daily run.
async function setupCorrections(opts: AuctionSetup = {}) {
  const a = await setupAuction({ weeklyMinutes: 60, ...opts });
  const commissionerId = await a.t.run(async (ctx) => {
    const league = await ctx.db.get((await ctx.db.get(a.seasonId))!.leagueId);
    await ctx.db.patch(league!.ownerId, { name: "Drew" });
    return league!.ownerId;
  });

  async function preview(fpid: number, cycleId: Id<"faAuctionCycles"> = a.weeklyCycleId) {
    const result = await a.owner.query(api.infinileague.auction.corrections.previewVoidAward, {
      seasonId: a.seasonId,
      cycleId,
      fpid,
    });
    if (!result) throw new Error("No win to void");
    return result;
  }

  async function voidWin(
    fpid: number,
    team: string,
    note = "Won on a typo",
    cycleId: Id<"faAuctionCycles"> = a.weeklyCycleId,
  ) {
    vi.advanceTimersByTime(1000);
    await a.owner.mutation(api.infinileague.auction.corrections.voidAward, {
      seasonId: a.seasonId,
      cycleId,
      fpid,
      expectedTeamId: a.teams[team]!,
      note,
    });
  }

  async function remaining(team: string) {
    return (await a.owner.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
    }))!.remaining;
  }

  async function results() {
    return await a.owner.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
  }

  async function reports(viewer = a.owner) {
    return await viewer.query(api.infinileague.auction.cycles.listRunReports, {
      seasonId: a.seasonId,
    });
  }

  async function locks(fpid: number) {
    return await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", fpid))
        .collect(),
    );
  }

  async function setMode(faabMode: "infinifaab" | "mirrored") {
    await a.owner.mutation(api.infinileague.auction.settings.setFaabMode, {
      seasonId: a.seasonId,
      faabMode,
    });
  }

  async function sync(team: string, faabSpent: number) {
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      fpids: [],
      faabSpent,
    });
  }

  return {
    ...a,
    commissionerId,
    preview,
    voidWin,
    remaining,
    results,
    reports,
    locks,
    setMode,
    sync,
  };
}

// A wins player 1 at $13 over B's $12.
async function aWinsAt13(opts: AuctionSetup = {}) {
  const a = await setupCorrections(opts);
  await a.bid("A", 1, 20);
  await a.bid("B", 1, 12);
  await a.advance(HOUR);
  return a;
}

describe("voiding a win", () => {
  it("reverses the award's ledger entry, so the win costs nothing", async () => {
    const a = await aWinsAt13();
    expect(await a.remaining("A")).toBe(87);

    await a.voidWin(1, "A");

    expect(await a.remaining("A")).toBe(100);
    const entries = await a.ledger("A");
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      kind: "awardVoid",
      amount: 13,
      fpid: 1,
      cycleId: a.weeklyCycleId,
      reversesEntryId: entries[0]!._id,
      note: "Won on a typo",
      createdByUserId: a.commissionerId,
    });
    // The award row itself is kept, as written.
    expect(entries[0]).toMatchObject({ kind: "award", amount: -13 });
    expect(entries[0]!.platformStatus).toBeUndefined();

    const ledger = await a.owner.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
    });
    expect(ledger!.entries).toEqual([
      expect.objectContaining({ kind: "awardVoid", amount: 13, voided: false }),
      expect.objectContaining({ kind: "award", amount: -13, voided: true }),
    ]);
  });

  it("never gives the player to the runner-up", async () => {
    const a = await aWinsAt13();
    await a.voidWin(1, "A");

    const state = await a.state(1);
    expect(state?.resolvedWinnerTeamId).toBeUndefined();
    expect(state).toMatchObject({ resolvedVoidedTeamId: a.teams.A, resolvedPrice: 13 });
    expect(await a.ledger("B")).toEqual([]);
    expect(await a.remaining("B")).toBe(100);
    expect(await a.results()).toEqual([
      expect.objectContaining({
        fpid: 1,
        winnerTeamName: null,
        howWon: null,
        voidedTeamName: "A",
        dropPlayerName: null,
        usedOpenSpot: false,
      }),
    ]);
  });

  it("puts the player into the next run, where every team can bid again", async () => {
    const a = await aWinsAt13();
    const preview = await a.preview(1);
    expect(preview.nextRun).toEqual(
      expect.objectContaining({ kind: "nextRun", type: "daily", runDate: "2026-10-05" }),
    );

    await a.voidWin(1, "A");

    const [lock] = await a.locks(1);
    expect(lock).toMatchObject({ carriedOver: true });
    const run = await a.cycle(lock!.cycleId);
    expect(run).toMatchObject({ type: "daily", runDate: "2026-10-05", status: "open" });

    await a.bid("B", 1, 5);
    expect(await a.board(1, lock!.cycleId)).toMatchObject({ leader: "B" });

    const [report] = await a.reports();
    expect(report!.corrections).toEqual([
      expect.objectContaining({ kind: "voidAward", movedToRunDate: "2026-10-05" }),
    ]);
  });

  it("goes into the weekly run when the next day is the weekly run's day", async () => {
    // Tuesday-night run, Wednesday close: the next day is the weekly day.
    const a = await setupCorrections({ settings: { closeWeekday: 1 } });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const weekly = await a.owner.mutation(api.infinileague.auction.cycles.openAuctionCycleNow, {
      seasonId: a.seasonId,
      durationMinutes: 24 * 60,
    });

    await a.voidWin(1, "A");

    const [lock] = await a.locks(1);
    expect(lock).toMatchObject({ cycleId: weekly, carriedOver: true });
  });

  it("doesn't move a player who is on a roster on the platform now", async () => {
    const a = await aWinsAt13();
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.A!,
        fpid: 1,
        syncedAt: Date.now(),
      });
    });
    expect((await a.preview(1)).nextRun).toEqual({ kind: "rostered", teamName: "A" });

    await a.voidWin(1, "A");
    expect(await a.locks(1)).toEqual([]);
    expect(await a.remaining("A")).toBe(100);
  });

  it("charges nothing for a $0 win", async () => {
    const a = await setupCorrections({ settings: { startingBid: 0 } });
    await a.bid("A", 1, 0);
    await a.advance(HOUR);
    expect((await a.preview(1)).faabEffect).toBe("none");
    await a.voidWin(1, "A");
    const entries = await a.ledger("A");
    expect(entries[1]).toMatchObject({ kind: "awardVoid", amount: 0 });
    expect(Object.is(entries[1]!.amount, -0)).toBe(false);
    expect(await a.remaining("A")).toBe(100);
  });

  it("leaves the waiver order alone, and the review says the win moved it", async () => {
    const a = await setupCorrections();
    await a.bid("A", 1, 10);
    await a.bid("C", 1, 10);
    await a.applyWaiver("C", 1);
    await a.advance(HOUR);
    expect(await a.waiverOrder()).toEqual(["B", "A", "C"]);
    expect((await a.preview(1)).wonOnWaiver).toBe(true);

    await a.voidWin(1, "C");
    expect(await a.waiverOrder()).toEqual(["B", "A", "C"]);
  });

  it("closes the win's move check: there's no move to make now", async () => {
    const a = await setupCorrections({ settings: { enabled: true } });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const before = await a.t.run(async (ctx) => ctx.db.query("faAuctionMoveChecks").collect());
    expect(before).toEqual([expect.objectContaining({ fpid: 1, status: "waiting" })]);
    expect((await a.preview(1)).addedOnPlatform).toBe(false);

    await a.voidWin(1, "A");
    const after = await a.t.run(async (ctx) => ctx.db.query("faAuctionMoveChecks").collect());
    expect(after).toEqual([expect.objectContaining({ status: "closed", problems: [] })]);
  });

  it("shows the review's numbers before anything is saved", async () => {
    const a = await aWinsAt13();
    expect(await a.preview(1)).toMatchObject({
      teamName: "A",
      price: 13,
      faabEffect: "infinifaab",
      remainingBefore: 87,
      remainingAfter: 100,
      wonOnWaiver: false,
    });
    // Previewing changes nothing.
    expect(await a.remaining("A")).toBe(87);
    expect((await a.state(1))?.resolvedWinnerTeamId).toBe(a.teams.A);
  });

  it("saves nothing when the result changed since the review", async () => {
    const a = await aWinsAt13();
    await expect(
      a.owner.mutation(api.infinileague.auction.corrections.voidAward, {
        seasonId: a.seasonId,
        cycleId: a.weeklyCycleId,
        fpid: 1,
        expectedTeamId: a.teams.B!,
        note: "Stale",
      }),
    ).rejects.toThrow("changed since you reviewed it");
    expect(await a.ledger("A")).toHaveLength(1);
  });

  it("refuses a second void, a result with no win, and a missing note", async () => {
    const a = await aWinsAt13();
    await expect(a.voidWin(1, "A", "   ")).rejects.toThrow("Add a note");
    await a.voidWin(1, "A");
    await expect(a.voidWin(1, "A")).rejects.toThrow("already been voided");
    await expect(a.voidWin(2, "A")).rejects.toThrow("no win to void");
    // The review shows nothing to void rather than failing.
    expect(
      await a.owner.query(api.infinileague.auction.corrections.previewVoidAward, {
        seasonId: a.seasonId,
        cycleId: a.weeklyCycleId,
        fpid: 1,
      }),
    ).toBeNull();
  });

  it("refuses a run that's still open", async () => {
    const a = await setupCorrections();
    await a.bid("A", 1, 20);
    await expect(a.voidWin(1, "A")).rejects.toThrow("hasn't closed yet");
  });
});

describe("voiding while the league mirrors FAAB", () => {
  it("an award the platform hasn't charged never reaches it", async () => {
    const a = await setupCorrections({ teams: { A: { platformSpent: 20 }, B: {} } });
    await a.setMode("mirrored");
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    expect(await a.remaining("A")).toBe(100 - 20 - 1);
    expect((await a.preview(1)).faabEffect).toBe("pendingOnPlatform");

    await a.voidWin(1, "A");

    const entries = await a.ledger("A");
    expect(entries[0]).toMatchObject({ kind: "award", platformStatus: "voided" });
    expect(entries[1]!.platformStatus).toBeUndefined();
    expect(await a.remaining("A")).toBe(80);
    // A later rise on the platform isn't matched to the voided award.
    await a.sync("A", 21);
    expect(
      await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toHaveLength(1);
  });

  it("an award the platform charged counts as refunded until the platform shows it", async () => {
    const a = await setupCorrections({ teams: { A: { platformSpent: 20 }, B: {} } });
    await a.setMode("mirrored");
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 14); // A wins at $15
    await a.advance(HOUR);
    await a.sync("A", 35);
    expect(await a.remaining("A")).toBe(65);
    expect((await a.preview(1)).faabEffect).toBe("chargedOnPlatform");

    await a.voidWin(1, "A");
    expect((await a.ledger("A"))[1]).toMatchObject({ kind: "awardVoid", platformStatus: "pending" });
    expect(await a.remaining("A")).toBe(80);

    // The commissioner refunds it on the platform: it settles, no flag.
    await a.sync("A", 20);
    expect((await a.ledger("A"))[1]).toMatchObject({ platformStatus: "settled" });
    expect(await a.remaining("A")).toBe(80);
    expect(
      await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
  });
});

describe("adjusting FAAB from a run", () => {
  it("writes the ledger entry and the run's history", async () => {
    const a = await aWinsAt13();
    vi.advanceTimersByTime(1000);
    const at = Date.now();
    await a.owner.mutation(api.infinileague.auction.ledger.adjustFaab, {
      seasonId: a.seasonId,
      teamId: a.teams.B!,
      amount: 5,
      note: "Bid entered wrong",
      cycleId: a.weeklyCycleId,
    });
    expect(await a.remaining("B")).toBe(105);
    expect(await a.ledger("B")).toEqual([
      expect.objectContaining({ kind: "adjustment", amount: 5, cycleId: a.weeklyCycleId }),
    ]);
    const [report] = await a.reports();
    expect(report!.corrections).toEqual([
      expect.objectContaining({
        kind: "faabAdjustment",
        teamName: "B",
        amount: 5,
        note: "Bid entered wrong",
        byName: "Drew",
      }),
    ]);
    expect(report!.corrections[0]!.createdAt).toBeGreaterThanOrEqual(at);
  });

  it("an adjustment from the ledger has no run, but is still recorded", async () => {
    const a = await setupCorrections();
    await a.owner.mutation(api.infinileague.auction.ledger.adjustFaab, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      amount: -3,
      note: "Late fee",
    });
    const all = await a.owner.query(api.infinileague.auction.corrections.listCorrections, {
      seasonId: a.seasonId,
    });
    expect(all).toEqual([
      expect.objectContaining({ kind: "faabAdjustment", cycleId: null, amount: -3 }),
    ]);
  });
});

describe("history", () => {
  it("records who made each correction and when", async () => {
    const a = await aWinsAt13();
    const at = Date.now();
    await a.voidWin(1, "A", "Duplicate claim");
    const [report] = await a.reports();
    expect(report!.cycleId).toBe(a.weeklyCycleId);
    expect(report!.corrections).toEqual([
      expect.objectContaining({
        kind: "voidAward",
        teamName: "A",
        playerName: "Player #1",
        amount: 13,
        note: "Duplicate claim",
        byName: "Drew",
      }),
    ]);
    expect(report!.corrections[0]!.createdAt).toBeGreaterThan(at);
  });

  it("managers see every void, and only their own teams' adjustments", async () => {
    const a = await aWinsAt13();
    await a.voidWin(1, "A");
    await a.owner.mutation(api.infinileague.auction.ledger.adjustFaab, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      amount: 2,
      note: "Sorry",
      cycleId: a.weeklyCycleId,
    });
    const kinds = async (team: string) =>
      (await a.reports(await a.member(team)))[0]!.corrections.map((row) => row.kind);
    expect(await kinds("A")).toEqual(["voidAward", "faabAdjustment"]);
    expect(await kinds("C")).toEqual(["voidAward"]);
  });

  it("reveals no max bid: a void's amount is the price paid", async () => {
    const a = await aWinsAt13(); // A's max was $20
    await a.voidWin(1, "A");
    const [report] = await a.reports(await a.member("C"));
    expect(report!.corrections[0]!.amount).toBe(13);
  });
});

describe("only the commissioner corrects", () => {
  it("refuses a manager's void, preview and adjustment", async () => {
    const a = await aWinsAt13();
    const manager = await a.member("B");
    await expect(
      manager.mutation(api.infinileague.auction.corrections.voidAward, {
        seasonId: a.seasonId,
        cycleId: a.weeklyCycleId,
        fpid: 1,
        expectedTeamId: a.teams.A!,
        note: "Mine now",
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      manager.query(api.infinileague.auction.corrections.previewVoidAward, {
        seasonId: a.seasonId,
        cycleId: a.weeklyCycleId,
        fpid: 1,
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      manager.mutation(api.infinileague.auction.ledger.adjustFaab, {
        seasonId: a.seasonId,
        teamId: a.teams.B!,
        amount: 50,
        note: "Free money",
        cycleId: a.weeklyCycleId,
      }),
    ).rejects.toThrow("Not authorized");
    expect((await a.state(1))?.resolvedWinnerTeamId).toBe(a.teams.A);
    expect(await a.ledger("B")).toEqual([]);
  });
});
