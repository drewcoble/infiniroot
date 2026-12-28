import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { FAAB_CHARGE_GRACE_MS, MOVE_LATE_AFTER_MS } from "../../lib/moveChecks";
import { HOUR, MINUTE, setupAuction, T0 } from "./auction.testkit";
import type { IncomingTransaction } from "./moveChecks";

afterEach(() => {
  vi.useRealTimers();
});

// A Yahoo-linked auction league (story 96): teams A, B and C are Yahoo
// teams t.1, t.2 and t.3. Turned on at the start of the test (T0).
async function setupYahoo(opts: Parameters<typeof setupAuction>[0] = {}) {
  const a = await setupAuction({
    weeklyMinutes: 60,
    ...opts,
    settings: { enabled: true, enabledAt: T0, ...(opts.settings ?? {}) },
  });
  await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    let n = 1;
    for (const teamId of Object.values(a.teams)) {
      await ctx.db.patch(teamId, { yahooTeamKey: `461.l.1.t.${n++}` });
    }
  });
  const teamKey = (team: string) => `461.l.1.t.${Object.keys(a.teams).indexOf(team) + 1}`;

  let txnCounter = 0;
  function txn(
    moves: Array<{
      fpid: number;
      kind: "add" | "drop";
      team: string;
      source?: "waivers" | "freeagents";
    }>,
    extra: { faabBid?: number; at?: number } = {},
  ): IncomingTransaction {
    // A move a minute on: the close itself commits a little after the
    // test's clock reading (convex-test ticks per commit).
    vi.advanceTimersByTime(MINUTE);
    return {
      transactionId: `yahoo:461.l.1.tr.${++txnCounter}`,
      at: extra.at ?? Date.now(),
      ...(extra.faabBid !== undefined ? { faabBid: extra.faabBid } : {}),
      moves: moves.map((m) => ({
        fpid: m.fpid,
        kind: m.kind,
        ...(m.source ? { source: m.source } : {}),
        platformTeamKey: teamKey(m.team),
      })),
    };
  }

  async function poll(transactions: IncomingTransaction[] = []) {
    return await a.t.mutation(internal.infinileague.auction.moveChecks.processPlatformMoves, {
      seasonId: a.seasonId,
      provider: "yahoo",
      transactions,
    });
  }

  async function checks() {
    return await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionMoveChecks")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId))
        .collect(),
    );
  }

  async function check(fpid: number) {
    const rows = (await checks()).filter((row) => row.fpid === fpid);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  async function claims() {
    return await a.owner.query(api.infinileague.auction.moveChecks.listPlatformClaims, {
      seasonId: a.seasonId,
    });
  }

  // Moves a player between synced rosters, as the 30-minute roster sync
  // would after the commissioner's move.
  async function rosterRow(fpid: number, team: string | null) {
    await a.t.run(async (ctx) => {
      const existing = await ctx.db
        .query("rosterPlayers")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", fpid))
        .first();
      if (existing) await ctx.db.delete(existing._id);
      if (team !== null) {
        await ctx.db.insert("rosterPlayers", {
          seasonId: a.seasonId,
          teamId: a.teams[team]!,
          fpid,
          syncedAt: Date.now(),
        });
      }
    });
  }

  async function offWaivers(fpid: number) {
    await a.t.run(async (ctx) => {
      const row = await ctx.db
        .query("waiverPlayers")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", a.seasonId).eq("fpid", fpid))
        .first();
      if (row) await ctx.db.delete(row._id);
    });
  }

  return { ...a, txn, poll, checks, check, claims, rosterRow, offWaivers };
}

describe("move checks (story 96)", () => {
  it("writes a waiting check for each Yahoo win at close", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.bid("C", 2, 5);
    await a.advance(HOUR);

    expect(await a.check(1)).toMatchObject({
      teamId: a.teams.A,
      price: 13,
      openSpot: true,
      status: "waiting",
      problems: [],
    });
    const ledger = await a.ledger("A");
    expect((await a.check(1)).ledgerEntryId).toBe(ledger[0]!._id);
    expect((await a.check(2)).teamId).toBe(a.teams.C);
  });

  it("writes no check on a league that isn't on Yahoo", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const rows = await a.t.run(async (ctx) => ctx.db.query("faAuctionMoveChecks").collect());
    expect(rows).toEqual([]);
  });

  it("marks the move done when Yahoo shows the add and the win's drop", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    expect(await a.check(1)).toMatchObject({ dropFpid: 901, status: "waiting" });

    vi.advanceTimersByTime(10 * MINUTE);
    await a.poll([
      a.txn([
        { fpid: 1, kind: "add", team: "A", source: "waivers" },
        { fpid: 901, kind: "drop", team: "A" },
      ]),
    ]);
    const done = await a.check(1);
    expect(done).toMatchObject({ status: "done", problems: [] });
    expect(done.addTransactionId).toBeDefined();
    expect(done.dropDoneAt).toBeDefined();
    // The InfiniFaab move itself is never listed as a Yahoo claim.
    expect(await a.claims()).toEqual([]);
  });

  it("waits for the drop when it comes in a later move", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 20);
    await a.advance(HOUR);

    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect(await a.check(1)).toMatchObject({ status: "waiting" });
    expect((await a.check(1)).addedAt).toBeDefined();

    await a.poll([a.txn([{ fpid: 901, kind: "drop", team: "A" }])]);
    expect(await a.check(1)).toMatchObject({ status: "done" });
  });

  it("flags a move that dropped the wrong player", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    await a.advance(HOUR);

    await a.poll([
      a.txn([
        { fpid: 1, kind: "add", team: "A", source: "waivers" },
        { fpid: 902, kind: "drop", team: "A" },
      ]),
    ]);
    const row = await a.check(1);
    expect(row.status).toBe("waiting");
    expect(row.problems).toMatchObject([{ kind: "wrongDrop", fpid: 902 }]);

    // The right drop later finishes the move; the wrong drop stays on it.
    await a.poll([a.txn([{ fpid: 901, kind: "drop", team: "A" }])]);
    expect(await a.check(1)).toMatchObject({
      status: "done",
      problems: [{ kind: "wrongDrop", fpid: 902 }],
    });
  });

  it("flags a price that differs from what Yahoo charged", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.advance(HOUR);

    await a.poll([
      a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }], { faabBid: 20 }),
    ]);
    expect(await a.check(1)).toMatchObject({
      status: "done",
      problems: [{ kind: "priceDiffers", platformPrice: 20 }],
    });
  });

  it("flags a won player claimed by another team on Yahoo - once, on the win", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);

    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "B", source: "waivers" }])]);
    expect((await a.check(1)).problems).toMatchObject([
      { kind: "otherTeam", teamId: a.teams.B, viaWaiverClaim: true },
    ]);
    expect(await a.claims()).toEqual([]);

    // The commissioner reverses it and adds him to A: done, problem gone.
    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });
  });

  it("lists a Yahoo waiver claim no result explains, and leaves free agent adds alone", async () => {
    const a = await setupYahoo();
    await a.addPlayers({ 7: "Claimed Guy" });
    await a.poll([
      a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }], { faabBid: 4 }),
      a.txn([{ fpid: 8, kind: "add", team: "C", source: "freeagents" }]),
    ]);
    expect(await a.claims()).toMatchObject([
      { playerName: "Claimed Guy", teamName: "B", faabBid: 4 },
    ]);

    const [claim] = await a.claims();
    await a.owner.mutation(api.infinileague.auction.moveChecks.dismissPlatformClaim, {
      seasonId: a.seasonId,
      claimId: claim!.id,
    });
    expect(await a.claims()).toEqual([]);
  });

  it("reads each transaction once", async () => {
    const a = await setupYahoo();
    const claim = a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }]);
    expect(await a.poll([claim])).toMatchObject({ transactions: 1 });
    expect(await a.poll([claim])).toMatchObject({ transactions: 0 });
    expect(
      await a.t.query(internal.infinileague.auction.moveChecks.listUnprocessedTransactions, {
        seasonId: a.seasonId,
        transactionIds: [claim.transactionId, "yahoo:new"],
      }),
    ).toEqual({ fresh: ["yahoo:new"], retry: [], gone: [] });
    expect(await a.claims()).toHaveLength(1);
  });

  it("an older win on the same player doesn't explain a later claim", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect((await a.check(1)).status).toBe("done");

    // Weeks later A drops him and claims him back on Yahoo.
    vi.advanceTimersByTime(14 * 24 * HOUR);
    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect(await a.claims()).toHaveLength(1);
  });

  it("the synced roster backs up a move the transactions didn't show", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    vi.advanceTimersByTime(30 * MINUTE);

    await a.rosterRow(1, "A");
    await a.rosterRow(901, null);
    await a.poll();
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });

    // The add then shows up in the transactions: it's the move, not a claim.
    await a.poll([
      a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }], {
        at: Date.now() - 5 * MINUTE,
      }),
    ]);
    expect(await a.claims()).toEqual([]);
  });

  it("warns when the player cleared Yahoo waivers before the move", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    await a.poll();
    expect((await a.check(1)).problems).toEqual([]);

    await a.offWaivers(1);
    await a.poll();
    expect((await a.check(1)).problems).toMatchObject([{ kind: "clearedWaivers" }]);

    // Someone picked him up as a free agent.
    await a.rosterRow(1, "C");
    await a.poll();
    expect((await a.check(1)).problems).toMatchObject([{ kind: "otherTeam", teamId: a.teams.C }]);
  });

  it("flags a move still not done after the deadline", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    vi.advanceTimersByTime(MOVE_LATE_AFTER_MS - MINUTE);
    await a.poll();
    expect((await a.check(1)).problems).toEqual([]);
    vi.advanceTimersByTime(2 * MINUTE);
    await a.poll();
    expect((await a.check(1)).problems).toMatchObject([{ kind: "late" }]);

    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });
  });

  it("mirrored FAAB: done only once Yahoo's FAB shows the price", async () => {
    const a = await setupYahoo({ settings: { faabMode: "mirrored" } });
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.advance(HOUR);

    await a.poll([a.txn([{ fpid: 1, kind: "add", team: "A", source: "waivers" }])]);
    expect(await a.check(1)).toMatchObject({ status: "waiting", problems: [] });
    vi.advanceTimersByTime(FAAB_CHARGE_GRACE_MS);
    await a.poll();
    expect((await a.check(1)).problems).toMatchObject([{ kind: "faabNotCharged" }]);

    // A roster sync shows the $13 on Yahoo: the award settles.
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teamId("A"),
      fpids: [1],
      reserveFpids: [],
      faabSpent: 13,
    });
    await a.poll();
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });
  });

  it("shows the checks and claims to the commissioner only", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    await a.poll([a.txn([{ fpid: 5, kind: "add", team: "C", source: "waivers" }])]);

    const rows = await a.owner.query(api.infinileague.auction.moveChecks.listMoveChecks, {
      seasonId: a.seasonId,
    });
    expect(rows).toMatchObject([{ fpid: 1, status: "waiting", added: false, openSpot: true }]);

    const manager = await a.member("B");
    expect(
      await manager.query(api.infinileague.auction.moveChecks.listMoveChecks, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
    expect(
      await manager.query(api.infinileague.auction.moveChecks.listPlatformClaims, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
    await expect(
      manager.mutation(api.infinileague.auction.moveChecks.closeMoveCheck, {
        seasonId: a.seasonId,
        checkId: rows[0]!.id as Id<"faAuctionMoveChecks">,
      }),
    ).rejects.toThrow();
  });

  it("the commissioner can close a check handled by hand", async () => {
    const a = await setupYahoo();
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    vi.advanceTimersByTime(MOVE_LATE_AFTER_MS + MINUTE);
    await a.poll();
    const [row] = await a.owner.query(api.infinileague.auction.moveChecks.listMoveChecks, {
      seasonId: a.seasonId,
    });
    expect(row!.problems).toMatchObject([{ kind: "late" }]);

    await a.owner.mutation(api.infinileague.auction.moveChecks.closeMoveCheck, {
      seasonId: a.seasonId,
      checkId: row!.id,
    });
    expect(await a.check(1)).toMatchObject({ status: "closed", problems: [] });
    // Closed checks aren't re-checked.
    await a.poll();
    expect(await a.check(1)).toMatchObject({ status: "closed", problems: [] });
  });

  it("doesn't list claims from before the auction was turned on (story 210)", async () => {
    const a = await setupYahoo();
    await a.addPlayers({ 7: "Preseason Guy", 8: "Later Guy" });
    await a.poll([
      a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }], { at: T0 - 24 * HOUR }),
      a.txn([{ fpid: 8, kind: "add", team: "C", source: "waivers" }]),
    ]);
    expect(await a.claims()).toMatchObject([{ playerName: "Later Guy" }]);
  });

  it("doesn't list claims from before bidding opens on the season calendar", async () => {
    const a = await setupYahoo({ settings: { biddingOpensAt: T0 + 24 * HOUR } });
    await a.poll([a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }])]);
    expect(await a.claims()).toEqual([]);
  });

  it("a league turned on before enabledAt existed: the first poll only logs the feed", async () => {
    const a = await setupYahoo();
    await a.t.run(async (ctx) => {
      const settings = await ctx.db
        .query("faAuctionSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .unique();
      await ctx.db.patch(settings!._id, { enabledAt: undefined });
    });
    const old = a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }]);
    expect(await a.poll([old])).toMatchObject({ transactions: 1 });
    expect(await a.claims()).toEqual([]);

    // From the next poll on, a new claim is listed.
    await a.poll([old, a.txn([{ fpid: 8, kind: "add", team: "C", source: "waivers" }])]);
    expect(await a.claims()).toHaveLength(1);
  });

  it("stamps when the auction is turned on, each time it goes from off to on", async () => {
    const a = await setupYahoo({ settings: { enabled: false } });
    await a.t.run(async (ctx) => {
      const settings = await ctx.db
        .query("faAuctionSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .unique();
      await ctx.db.patch(settings!._id, { enabledAt: undefined });
    });
    const enabledAt = async () =>
      (
        await a.t.run(async (ctx) =>
          ctx.db
            .query("faAuctionSettings")
            .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
            .unique(),
        )
      )?.enabledAt;
    const setEnabled = (enabled: boolean) =>
      a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
        seasonId: a.seasonId,
        enabled,
      });

    await setEnabled(true);
    const first = await enabledAt();
    expect(first).toBeDefined();
    vi.advanceTimersByTime(HOUR);
    await setEnabled(true);
    expect(await enabledAt()).toBe(first);
    await setEnabled(false);
    vi.advanceTimersByTime(HOUR);
    await setEnabled(true);
    expect(await enabledAt()).toBeGreaterThan(first!);
  });

  it("a team's two wins with their drops swapped both finish, with no wrong drop", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    await a.bid("A", 2, 10);
    await a.advance(HOUR);
    const one = await a.check(1);
    const two = await a.check(2);
    expect(new Set([one.dropFpid, two.dropFpid])).toEqual(new Set([901, 902]));

    // Each add paired with the other win's drop.
    await a.poll([
      a.txn([
        { fpid: 1, kind: "add", team: "A", source: "waivers" },
        { fpid: two.dropFpid!, kind: "drop", team: "A" },
      ]),
      a.txn([
        { fpid: 2, kind: "add", team: "A", source: "waivers" },
        { fpid: one.dropFpid!, kind: "drop", team: "A" },
      ]),
    ]);
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });
    expect(await a.check(2)).toMatchObject({ status: "done", problems: [] });
  });

  it("still checks price and drop when the roster showed the move first", async () => {
    const a = await setupYahoo();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901, 902]);
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 12);
    await a.advance(HOUR);
    vi.advanceTimersByTime(30 * MINUTE);

    await a.rosterRow(1, "A");
    await a.rosterRow(901, null);
    await a.poll();
    expect(await a.check(1)).toMatchObject({ status: "done", problems: [] });

    // The add arrives in the feed: Yahoo charged $20 and the move also
    // dropped 902.
    await a.poll([
      a.txn(
        [
          { fpid: 1, kind: "add", team: "A", source: "waivers" },
          { fpid: 901, kind: "drop", team: "A" },
          { fpid: 902, kind: "drop", team: "A" },
        ],
        { at: Date.now() - 5 * MINUTE, faabBid: 20 },
      ),
    ]);
    const row = await a.check(1);
    expect(row).toMatchObject({
      status: "done",
      problems: [
        { kind: "priceDiffers", platformPrice: 20 },
        { kind: "wrongDrop", fpid: 902 },
      ],
    });
    expect(row.addTransactionId).toBeDefined();
    expect(await a.claims()).toEqual([]);
  });

  it("does nothing while the auction is off", async () => {
    const a = await setupYahoo({ settings: { enabled: false } });
    expect(
      await a.poll([a.txn([{ fpid: 7, kind: "add", team: "B", source: "waivers" }])]),
    ).toEqual({ transactions: 0, checks: 0 });
  });
});
