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

  async function sync(team: string, faabSpent: number, fpids: number[] = []) {
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      fpids,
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

  // Story 238: A's win was never added on the platform, and B won the
  // player again in a later run.
  async function bWinsAgainInALaterRun() {
    const a = await aWinsAt13();
    const later = await a.openManualCycle([1], 60);
    await a.bid("B", 1, 5);
    await a.advance(HOUR);
    expect(await a.cycle(later)).toMatchObject({ status: "closed" });
    expect(await a.state(1, later)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
    return { ...a, later };
  }

  it("doesn't move a player another team has won since, while that win isn't on the platform", async () => {
    const a = await bWinsAgainInALaterRun();
    const laterState = await a.state(1, a.later);
    expect((await a.preview(1)).nextRun).toEqual({
      kind: "wonSince",
      teamName: "B",
      runClosedAt: laterState!.resolvedAt,
    });

    await a.voidWin(1, "A");

    expect(await a.locks(1)).toEqual([]);
    expect(await a.remaining("A")).toBe(100);
    // B's win stands.
    expect(await a.state(1, a.later)).toMatchObject({ resolvedWinnerTeamId: a.teams.B });
    const reports = await a.reports();
    const weeklyReport = reports.find((report) => report.cycleId === a.weeklyCycleId);
    expect(weeklyReport!.corrections).toEqual([
      expect.objectContaining({ kind: "voidAward", movedToRunDate: null }),
    ]);
  });

  it("moves the player as usual once the later win landed on the platform and he was dropped since", async () => {
    const a = await bWinsAgainInALaterRun();
    // The later win's move check saw B add him; he's on no roster now.
    await a.t.run(async (ctx) => {
      await ctx.db.insert("faAuctionMoveChecks", {
        seasonId: a.seasonId,
        cycleId: a.later,
        fpid: 1,
        teamId: a.teams.B!,
        price: 1,
        closedAt: Date.now(),
        deadlineAt: Date.now() + HOUR,
        status: "done",
        addedAt: Date.now(),
        problems: [],
      });
    });
    expect((await a.preview(1)).nextRun).toMatchObject({ kind: "nextRun" });
  });

  it("an earlier win on the player doesn't stop the move", async () => {
    // B won him first; A won him again later. Voiding A's (later) win
    // looks only at wins after it.
    const a = await setupCorrections();
    await a.bid("B", 1, 5);
    await a.advance(HOUR);
    const later = await a.openManualCycle([1], 60);
    await a.bid("A", 1, 7);
    await a.advance(HOUR);
    expect((await a.preview(1, later)).nextRun).toMatchObject({ kind: "nextRun" });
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
    // Story 238: a later rise of the same price, with no sign the platform
    // has the voided win (he's on no roster of A's, no add seen), isn't
    // matched to it - the commissioner sees a mismatch.
    vi.advanceTimersByTime(7 * 24 * HOUR);
    await a.sync("A", 21);
    expect(
      await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toHaveLength(1);
    const after = await a.ledger("A");
    expect(after[0]).toMatchObject({ kind: "award", platformStatus: "voided" });
    expect(after[1]!.platformStatus).toBeUndefined();
    expect(await a.remaining("A")).toBe(79);
  });

  // Story 238.
  it("an award the platform charged before a sync showed it becomes a refund to make", async () => {
    const a = await setupCorrections({ teams: { A: { platformSpent: 20 }, B: {} } });
    await a.setMode("mirrored");
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 14); // A wins at $15
    await a.advance(HOUR);
    expect((await a.preview(1)).faabEffect).toBe("pendingOnPlatform");
    await a.voidWin(1, "A");
    expect(await a.remaining("A")).toBe(80);

    // The platform had already charged it: the next sync shows +$15, with
    // the player on A's roster there.
    await a.sync("A", 35, [1]);
    const entries = await a.ledger("A");
    expect(entries[0]).toMatchObject({ kind: "award", platformStatus: "settled" });
    expect(entries[1]).toMatchObject({ kind: "awardVoid", amount: 15, platformStatus: "pending" });
    expect(await a.remaining("A")).toBe(80);
    expect(
      await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
    const ledger = await a.owner.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
    });
    expect(ledger!.entries.find((entry) => entry.kind === "award")).toMatchObject({
      voided: true,
    });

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

  it("matches a voided win whose add the move check saw, though he's off the roster now", async () => {
    const a = await setupCorrections({
      settings: { enabled: true },
      teams: { A: { platformSpent: 20 }, B: {} },
    });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
    await a.setMode("mirrored");
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 14); // A wins at $15
    await a.advance(HOUR);
    // The poll saw A add him on the platform before the void.
    await a.t.run(async (ctx) => {
      const [check] = await ctx.db.query("faAuctionMoveChecks").collect();
      await ctx.db.patch(check!._id, { addedAt: Date.now() });
    });
    await a.voidWin(1, "A");

    await a.sync("A", 35);
    const entries = await a.ledger("A");
    expect(entries[0]).toMatchObject({ kind: "award", platformStatus: "settled" });
    expect(entries[1]).toMatchObject({ kind: "awardVoid", platformStatus: "pending" });
    expect(await a.remaining("A")).toBe(80);
    expect(
      await a.owner.query(api.infinileague.auction.ledger.listFaabMismatches, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
  });

  it("a rise the pending awards explain settles them, not a voided award of the same price", async () => {
    const a = await setupCorrections({ teams: { A: { platformSpent: 20 }, B: {} } });
    await a.setMode("mirrored");
    await a.bid("A", 1, 5);
    await a.bid("A", 2, 5);
    await a.advance(HOUR);
    // A won players 1 and 2 at $1 each; void player 1's. Both show on
    // A's roster, so either award could explain the rise.
    await a.voidWin(1, "A");
    await a.sync("A", 21, [1, 2]);
    const entries = await a.ledger("A");
    const award = (fpid: number) =>
      entries.find((entry) => entry.kind === "award" && entry.fpid === fpid);
    expect(award(2)).toMatchObject({ platformStatus: "settled" });
    expect(award(1)).toMatchObject({ platformStatus: "voided" });
    expect(entries.find((entry) => entry.kind === "awardVoid")!.platformStatus).toBeUndefined();
    expect(await a.remaining("A")).toBe(79);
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
