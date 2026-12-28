import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { HOUR, MINUTE, setupAuction, T0 } from "./infinileague/auction/auction.testkit";
import { deleteTeamRosterData, replaceRosterForTeamHandler } from "./rosterSync";

/**
 * Roster sync writes only what changed (story 145): a sync where nobody
 * moved leaves every rosterPlayers row alone, and the team's last sync
 * time lives in rosterSyncs, which infinileague's getRosterSyncStatus reads
 * to decide when rosters are stale.
 */

afterEach(() => {
  vi.useRealTimers();
});

type Setup = Awaited<ReturnType<typeof setupAuction>>;

// A time written by the mutation just run (convex-test's clock can sit a
// few ms ahead of the test's).
function nearNow() {
  const now = Date.now();
  return expect.toSatisfy((value: number) => value >= now && value < now + 1000);
}

async function rosterRows(a: Setup, team: string) {
  return await a.t.run(async (ctx) =>
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", a.teams[team]!))
      .collect(),
  );
}

// fpid -> the row's identity and write time, to tell an untouched row from
// a rewritten one.
async function rowsByFpid(a: Setup, team: string) {
  const rows = await rosterRows(a, team);
  return new Map(
    rows.map((row) => [
      row.fpid,
      { id: row._id, syncedAt: row.syncedAt, reserve: row.reserve === true },
    ]),
  );
}

async function syncStatus(a: Setup) {
  return await a.owner.query(api.infinileague.season.rosterPlayers.getRosterSyncStatus, {
    seasonId: a.seasonId,
  });
}

// One sync inside one transaction, returning what it read and wrote.
async function measuredSync(
  a: Setup,
  team: string,
  fpids: number[],
  reserveFpids: number[] = [],
  faabSpent = 0,
) {
  return await a.t.run(async (ctx) => {
    await replaceRosterForTeamHandler(ctx, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
      fpids,
      reserveFpids,
      faabSpent,
    });
    return await ctx.meta.getTransactionMetrics();
  });
}

describe("replaceRosterForTeam", () => {
  it("writes no roster rows when nothing changed", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11, 12], [12]);
    const before = await rowsByFpid(a, "A");

    vi.advanceTimersByTime(30 * MINUTE);
    const used = await measuredSync(a, "A", [10, 11, 12], [12]);

    // The team's rosterSyncs stamp is the only write.
    expect(used.documentsWritten.used).toBe(1);
    expect(await rowsByFpid(a, "A")).toEqual(before);
  });

  it("deletes dropped players, inserts added ones and patches a moved reserve flag", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11, 12, 13], [12]);
    const before = await rowsByFpid(a, "A");

    vi.advanceTimersByTime(30 * MINUTE);
    const now = Date.now();
    // 10 untouched, 11 dropped, 12 off IR, 13 onto IR, 14 added to IR.
    const used = await measuredSync(a, "A", [10, 12, 13, 14], [13, 14]);
    const after = await rowsByFpid(a, "A");

    expect([...after.keys()].sort()).toEqual([10, 12, 13, 14]);
    expect(after.get(10)).toEqual(before.get(10));
    expect(after.get(12)).toEqual({ id: before.get(12)!.id, syncedAt: now, reserve: false });
    expect(after.get(13)).toEqual({ id: before.get(13)!.id, syncedAt: now, reserve: true });
    expect(after.get(14)).toMatchObject({ syncedAt: now, reserve: true });
    // A cleared reserve flag is removed, not stored as false.
    const row12 = (await rosterRows(a, "A")).find((row) => row.fpid === 12)!;
    expect("reserve" in row12).toBe(false);
    // 1 delete + 2 patches + 1 insert, plus the rosterSyncs stamp.
    expect(used.documentsWritten.used).toBe(5);
  });

  it("empties a roster the provider now shows empty", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11]);
    await a.syncRoster("A", []);
    expect(await rosterRows(a, "A")).toEqual([]);
  });

  it("keeps one row per player when the provider or old data repeats one", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 10, 11]);
    expect((await rosterRows(a, "A")).map((row) => row.fpid).sort()).toEqual([10, 11]);

    // A stray duplicate left by older data is cleaned up on the next sync.
    await a.t.run(async (ctx) => {
      await ctx.db.insert("rosterPlayers", {
        seasonId: a.seasonId,
        teamId: a.teams.A!,
        fpid: 11,
        syncedAt: T0,
      });
    });
    await a.syncRoster("A", [10, 11]);
    expect((await rosterRows(a, "A")).map((row) => row.fpid).sort()).toEqual([10, 11]);
  });

  it("leaves other teams' rows alone", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11]);
    await a.syncRoster("B", [20, 21]);
    const bBefore = await rowsByFpid(a, "B");
    await a.syncRoster("A", [10]);
    expect(await rowsByFpid(a, "B")).toEqual(bBefore);
  });
});

describe("getRosterSyncStatus", () => {
  it("moves forward on a sync that changed no player, so the roster isn't stale", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11]);
    const [first] = await syncStatus(a);
    expect(first).toEqual({ teamId: a.teams.A, syncedAt: nearNow() });
    const rowStamp = (await rosterRows(a, "A"))[0]!.syncedAt;

    vi.advanceTimersByTime(20 * MINUTE);
    await a.syncRoster("A", [10, 11]);
    const [second] = await syncStatus(a);
    expect(second).toEqual({ teamId: a.teams.A, syncedAt: nearNow() });
    expect(second!.syncedAt - first!.syncedAt).toBeGreaterThan(19 * MINUTE);
    // The rows themselves weren't rewritten.
    expect((await rosterRows(a, "A"))[0]!.syncedAt).toBe(rowStamp);
  });

  it("lists every synced team, an empty roster included", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10]);
    await a.syncRoster("B", []);
    const status = await syncStatus(a);
    expect(status).toHaveLength(2);
    expect(status).toEqual(
      expect.arrayContaining([
        { teamId: a.teams.A, syncedAt: nearNow() },
        { teamId: a.teams.B, syncedAt: nearNow() },
      ]),
    );
  });

  it("is empty before any sync, so the page syncs on entry", async () => {
    const a = await setupAuction();
    expect(await syncStatus(a)).toEqual([]);
  });

  it("falls back to roster rows for a season synced before rosterSyncs existed", async () => {
    const a = await setupAuction();
    await a.t.run(async (ctx) => {
      for (const [team, fpid, syncedAt] of [
        ["A", 10, T0 - HOUR],
        ["A", 11, T0 - 2 * HOUR],
        ["B", 20, T0 - 3 * HOUR],
      ] as const) {
        await ctx.db.insert("rosterPlayers", {
          seasonId: a.seasonId,
          teamId: a.teams[team]!,
          fpid,
          syncedAt,
        });
      }
    });
    const status = await syncStatus(a);
    expect(status).toEqual(
      expect.arrayContaining([
        { teamId: a.teams.A, syncedAt: T0 - HOUR },
        { teamId: a.teams.B, syncedAt: T0 - 3 * HOUR },
      ]),
    );
    expect(status).toHaveLength(2);

    // The first sync since switches the season over to rosterSyncs.
    await a.syncRoster("A", [10]);
    expect(await syncStatus(a)).toEqual([{ teamId: a.teams.A, syncedAt: nearNow() }]);
  });

  it("is cleared with the team", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10, 11]);
    await a.t.run(async (ctx) => {
      await deleteTeamRosterData(ctx, a.teams.A!);
    });
    expect(await rosterRows(a, "A")).toEqual([]);
    expect(await syncStatus(a)).toEqual([]);
  });

  it("goes away when the league is deleted", async () => {
    const a = await setupAuction();
    await a.syncRoster("A", [10]);
    await a.owner.mutation(api.leagues.deleteLeague, { id: a.seasonId });
    const left = await a.t.run(async (ctx) => ctx.db.query("rosterSyncs").collect());
    expect(left).toEqual([]);
  });
});

describe("FAAB on an unchanged roster", () => {
  async function setMode(a: Setup, faabMode: "infinifaab" | "mirrored") {
    await a.owner.mutation(api.infinileague.auction.settings.setFaabMode, {
      seasonId: a.seasonId,
      faabMode,
    });
  }

  async function team(a: Setup, name: string) {
    return await a.t.run(async (ctx) => ctx.db.get(a.teams[name]! as Id<"seasonTeams">));
  }

  it("InfiniFaab mode: stores the platform's new spent, rows untouched", async () => {
    const a = await setupAuction({ teams: { A: { platformSpent: 10 }, B: {} } });
    await setMode(a, "infinifaab");
    await a.syncRoster("A", [10, 11]);
    const before = await rowsByFpid(a, "A");

    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      fpids: [10, 11],
      faabSpent: 25,
    });
    expect((await team(a, "A"))!.faabSpent).toBe(25);
    expect(await rowsByFpid(a, "A")).toEqual(before);
  });

  it("mirrored mode: settles the award the platform caught up on, rows untouched", async () => {
    const a = await setupAuction({
      weeklyMinutes: 60,
      teams: { A: { platformSpent: 20 }, B: { platformSpent: 0 } },
    });
    await setMode(a, "mirrored");
    // Open spots, so A's win needs no drop.
    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      fpids: [1001, 1002],
      faabSpent: 20,
    });
    await a.bid("A", 1, 60);
    await a.bid("B", 1, 14); // A wins at $15
    await a.advance(HOUR);
    const before = await rowsByFpid(a, "A");

    await a.t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: a.seasonId,
      teamId: a.teams.A!,
      fpids: [1001, 1002],
      faabSpent: 35,
    });
    expect((await team(a, "A"))!.faabSpent).toBe(35);
    const award = (await a.ledger("A")).find((entry) => entry.kind === "award");
    expect(award).toMatchObject({ amount: -15, platformStatus: "settled" });
    expect(await rowsByFpid(a, "A")).toEqual(before);
  });
});
