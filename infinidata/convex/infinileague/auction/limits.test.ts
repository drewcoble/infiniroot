import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { MINUTE, ROSTER_SPOTS, setupAuction, T0 } from "./auction.testkit";
import { closeCycleHandler } from "./cycles";
import { recomputeAuctionState, readBidRules } from "./ranking";

/**
 * Guards the bidding engine against Convex's per-transaction limits
 * (story 133). Convex caps one query or mutation at 32,000 documents read,
 * 4,096 index reads (each db.get or db.query), 16,000 documents written and
 * 16 MiB either way. These tests build a league bigger than the launch one
 * (14 teams, full rosters, a busy weekly run with a daily run open beside
 * it, a season's worth of ledger history) and run the heaviest calls under
 * a QUARTER of the document limit and HALF of the index-read limit, so a
 * change that creeps toward the real limit fails here first.
 *
 * Fixture rows are inserted directly in small batches (each batch is its
 * own transaction under the same limits), then each auction's board row is
 * computed by the engine's own recomputeAuctionState.
 */

const GUARD_LIMITS = { documentsRead: 8_000, databaseQueries: 2_048 };

// The guard limits above already fail the test if crossed; this also keeps
// the bytes read and documents written well under Convex's 16 MiB / 16,000.
function expectWithinGuard(used: {
  documentsRead: { used: number };
  databaseQueries: { used: number };
  bytesRead: { used: number };
  documentsWritten: { used: number };
}) {
  expect(used.documentsRead.used).toBeLessThan(GUARD_LIMITS.documentsRead);
  expect(used.databaseQueries.used).toBeLessThan(GUARD_LIMITS.databaseQueries);
  expect(used.bytesRead.used).toBeLessThan(4 * 1024 * 1024);
  expect(used.documentsWritten.used).toBeLessThan(4_000);
}

const TEAM_COUNT = 14;
const WEEKLY_PLAYERS = 250;
const DAILY_PLAYERS = 20;
const BIDS_PER_PLAYER = 4;
const RESERVE_SPOTS = 3;
const PAST_LEDGER_ENTRIES = 40;
const BATCH = 25;

afterEach(() => {
  vi.useRealTimers();
});

function teamNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `T${i}`);
}

function rosterFor(teamIndex: number): { active: number[]; reserve: number[] } {
  const base = 10_000 + teamIndex * 100;
  return {
    active: Array.from({ length: ROSTER_SPOTS }, (_, i) => base + i),
    reserve: Array.from({ length: RESERVE_SPOTS }, (_, i) => base + 50 + i),
  };
}

async function buildBigLeague(opts: { sleeper?: boolean } = {}) {
  const names = teamNames(TEAM_COUNT);
  const weeklyFpids = Array.from({ length: WEEKLY_PLAYERS }, (_, i) => 1 + i);
  const dailyFpids = Array.from({ length: DAILY_PLAYERS }, (_, i) => 5_000 + i);
  const a = await setupAuction({
    // Z bids nowhere in the fixture and has an empty roster: the
    // challenger in the anti-snipe test.
    teams: {
      ...Object.fromEntries(names.map((name, i) => [name, { waiverPosition: i + 1 }])),
      Z: { waiverPosition: TEAM_COUNT + 1 },
    },
    // A Sleeper league reads no waiver list; its pool is everyone unrostered
    // whose game kicked off.
    waiverFpids: opts.sleeper ? [] : weeklyFpids,
    faabBudget: 1000,
    transactionLimits: GUARD_LIMITS,
  });
  const teamIds = names.map((name) => a.teams[name]!);

  // Full rosters with a few reserve players, through the real sync.
  for (let i = 0; i < TEAM_COUNT; i++) {
    const { active, reserve } = rosterFor(i);
    await a.syncRoster(names[i]!, [...active, ...reserve], reserve);
  }

  await a.t.run(async (ctx) => {
    for (let i = 0; i < TEAM_COUNT; i++) {
      // A drop list covering part of the roster, so some wins take a drop
      // and the rest fail for want of one.
      await ctx.db.insert("faAuctionDropLists", {
        seasonId: a.seasonId,
        teamId: teamIds[i]!,
        fpids: rosterFor(i).active.slice(0, 6),
        updatedAt: T0,
      });
    }
  });

  // A season's worth of FAAB history per team, all older than the window
  // the drop check looks at.
  for (let i = 0; i < TEAM_COUNT; i++) {
    await a.t.run(async (ctx) => {
      for (let n = 0; n < PAST_LEDGER_ENTRIES; n++) {
        await ctx.db.insert("faAuctionLedger", {
          seasonId: a.seasonId,
          teamId: teamIds[i]!,
          kind: "award",
          amount: -1,
          createdAt: T0 - (30 + n) * 24 * 60 * MINUTE,
          fpid: 90_000 + n,
        });
      }
    });
  }

  if (opts.sleeper) {
    // Every player in the pool plays for a team whose game already kicked
    // off, alongside a full-size players table.
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { sleeperLeagueId: "big-league" });
      await ctx.db.insert("nflState", {
        season: "2026",
        week: "5",
        seasonType: "regular",
        updatedAt: T0,
      });
      await ctx.db.insert("nflGames", {
        season: "2026",
        week: "5",
        homeTeam: "KC",
        awayTeam: "BUF",
        kickoffAt: T0 - 60 * MINUTE,
        estimatedEndAt: T0 + 120 * MINUTE,
      });
    });
    for (let start = 0; start < 3_000; start += 500) {
      await a.t.run(async (ctx) => {
        for (let fpid = start + 1; fpid <= start + 500; fpid++) {
          await ctx.db.insert("players", {
            fpid,
            name: `Player ${fpid}`,
            position: "WR",
            team: fpid <= WEEKLY_PLAYERS ? "KC" : null,
            updatedAt: T0,
          });
        }
      });
    }
  }

  const dailyCycleId = await a.openDailyCycle(dailyFpids, 6 * 60);

  // Bids from four teams on every player, each auction ranked by the
  // engine itself.
  async function addBids(cycleId: Id<"faAuctionCycles">, fpids: number[]) {
    for (let start = 0; start < fpids.length; start += BATCH) {
      await a.t.run(async (ctx) => {
        const cycle = (await ctx.db.get(cycleId))!;
        const rules = await readBidRules(ctx, a.seasonId);
        for (const fpid of fpids.slice(start, start + BATCH)) {
          for (let b = 0; b < BIDS_PER_PLAYER; b++) {
            const teamId = teamIds[(fpid + b) % TEAM_COUNT]!;
            await ctx.db.insert("faAuctionBids", {
              cycleId,
              seasonId: a.seasonId,
              fpid,
              teamId,
              bidderUserId: (await ctx.db.query("users").first())!._id,
              maxBid: 1 + ((fpid * 7 + b * 3) % 40),
              createdAt: T0 + b,
              updatedAt: T0 + b,
              maxPlacedAt: T0 + b,
            });
          }
          await recomputeAuctionState(ctx, cycle, fpid, rules, T0);
        }
      });
    }
  }
  await addBids(a.weeklyCycleId, weeklyFpids);
  await addBids(dailyCycleId, dailyFpids);

  return { a, names, teamIds, weeklyFpids, dailyFpids, dailyCycleId };
}

describe("transaction limits on a big league", () => {
  it("closes a busy weekly run within a quarter of Convex's limits", async () => {
    const { a } = await buildBigLeague();
    const used = await a.t.run(async (ctx) => {
      await closeCycleHandler(ctx, a.weeklyCycleId);
      return await ctx.meta.getTransactionMetrics();
    });
    expectWithinGuard(used);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("closed");
    // Some wins resolve, some fail for want of a drop.
    const resolved = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", a.weeklyCycleId))
        .collect(),
    );
    expect(resolved.some((s) => s.resolvedWinnerTeamId !== undefined)).toBe(true);
    expect(resolved.some((s) => s.resolvedFailure === "noDrop")).toBe(true);
  });

  it("closes a Sleeper run without reading the players table per auction", async () => {
    const { a } = await buildBigLeague({ sleeper: true });
    const used = await a.t.run(async (ctx) => {
      await closeCycleHandler(ctx, a.weeklyCycleId);
      return await ctx.meta.getTransactionMetrics();
    });
    expectWithinGuard(used);
    const resolved = await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionState")
        .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", a.weeklyCycleId))
        .collect(),
    );
    // Eligible (kicked off, unrostered), so every auction has a result.
    expect(resolved.every((s) => s.resolvedAt !== undefined)).toBe(true);
    expect(resolved.some((s) => s.resolvedWinnerTeamId !== undefined)).toBe(true);
  });

  it("takes a challenger's last-minute bid with two runs open", async () => {
    const { a, weeklyFpids } = await buildBigLeague();
    // Inside the anti-snipe window: the bid extends the close and every
    // leader in the run gets its drops re-checked.
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.weeklyCycleId, { closesAt: Date.now() + 2 * MINUTE });
    });
    const fpid = weeklyFpids[0]!;
    const before = (await a.state(fpid))!;
    const result = await a.bid("Z", fpid, before.currentPrice + 100);
    expect(result.leading).toBe(true);
    expect((await a.cycle(a.weeklyCycleId)).closesAt).toBe(Date.now() + 5 * MINUTE);
  });
});
