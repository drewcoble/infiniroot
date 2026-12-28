import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { GENERIC_LEAGUE_SETTINGS } from "../../genericLeague";
import { deliverAlert } from "../../lib/alerts";
import { setupAuction, T0 } from "./auction.testkit";

// Story 264: deleting a league clears InfiniFaab's other per-season rows -
// the roster sync status, move checks and users' alerts - and only that
// league's.

afterEach(() => {
  vi.useRealTimers();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;

// One of each row for `seasonId`, plus `alerts` alerts for the owner.
async function seedSeasonRows(a: Auction, seasonId: Id<"seasons">, alerts: number) {
  await a.t.run(async (ctx) => {
    await ctx.db.insert("faAuctionPlatformSync", {
      seasonId,
      lastAttemptAt: T0,
      lastSyncedAt: T0,
    });
    await ctx.db.insert("faAuctionMoveChecks", {
      seasonId,
      cycleId: a.weeklyCycleId!,
      fpid: 1,
      teamId: a.teams.A!,
      price: 5,
      closedAt: T0,
      deadlineAt: T0 + 1,
      status: "waiting",
      problems: [],
    });
    for (let i = 0; i < alerts; i += 1) {
      await ctx.db.insert("faAlerts", {
        userId: a.userId,
        seasonId,
        kind: "outbid",
        channel: "inApp",
        title: `Outbid ${i}`,
        body: "You were outbid.",
        urgent: true,
        link: { tab: "myBids" },
        key: `outbid:${seasonId}:${i}`,
        createdAt: T0 + i,
      });
    }
  });
}

// A second league of the same owner, which must keep its rows.
async function otherSeason(a: Auction): Promise<Id<"seasons">> {
  return await a.t.run(async (ctx) => {
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: a.userId,
      name: "Other league",
      createdAt: T0,
    });
    return await ctx.db.insert("seasons", {
      leagueId,
      year: "2026",
      teamCount: 3,
      salaryCap: GENERIC_LEAGUE_SETTINGS.salaryCap,
      scoring: GENERIC_LEAGUE_SETTINGS.scoring,
      rosterSlots: GENERIC_LEAGUE_SETTINGS.rosterSlots,
      flexPositions: GENERIC_LEAGUE_SETTINGS.flexPositions,
      superflexPositions: GENERIC_LEAGUE_SETTINGS.superflexPositions,
      createdAt: T0,
    });
  });
}

async function counts(a: Auction, seasonId: Id<"seasons">) {
  return await a.t.run(async (ctx) => ({
    sync: (
      await ctx.db
        .query("faAuctionPlatformSync")
        .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
        .collect()
    ).length,
    moveChecks: (
      await ctx.db
        .query("faAuctionMoveChecks")
        .withIndex("by_season_status", (q) => q.eq("seasonId", seasonId))
        .collect()
    ).length,
    alerts: (
      await ctx.db
        .query("faAlerts")
        .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
        .collect()
    ).length,
  }));
}

// Runs the background purge to the end, the way its own rescheduling would.
async function purge(a: Auction, seasonId: Id<"seasons">) {
  for (let i = 0; i < 20; i += 1) {
    await a.t.mutation(internal.leagues.purgeSeasonData, { seasonId });
  }
}

describe("deleting a league (story 264)", () => {
  it("deletes its sync status, move checks and alerts, and leaves other leagues' alone", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    const other = await otherSeason(a);
    // More alerts than one purge batch.
    await seedSeasonRows(a, a.seasonId, 501);
    await seedSeasonRows(a, other, 1);

    await a.owner.mutation(api.leagues.deleteLeague, { id: a.seasonId });
    // The sync status goes at once; the rest in the background purge.
    expect((await counts(a, a.seasonId)).sync).toBe(0);

    await purge(a, a.seasonId);
    expect(await counts(a, a.seasonId)).toEqual({ sync: 0, moveChecks: 0, alerts: 0 });
    expect(await counts(a, other)).toEqual({ sync: 1, moveChecks: 1, alerts: 1 });
  });

  it("hides a deleted league's alerts from the bell before the purge runs", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    const other = await otherSeason(a);
    await seedSeasonRows(a, a.seasonId, 2);
    await seedSeasonRows(a, other, 1);
    expect((await a.owner.query(api.infinileague.auction.alerts.getMyAlertSummary, {}))
      ?.unreadCount).toBe(3);

    await a.owner.mutation(api.leagues.deleteLeague, { id: a.seasonId });

    const summary = await a.owner.query(api.infinileague.auction.alerts.getMyAlertSummary, {});
    expect(summary?.unreadCount).toBe(1);
    expect(summary?.urgent.map((alert) => alert.seasonId)).toEqual([other]);
    const list = await a.owner.query(api.infinileague.auction.alerts.listMyAlerts, {});
    expect(list.map((alert) => [alert.seasonId, alert.leagueName])).toEqual([
      [other, "Other league"],
    ]);
  });

  it("a sync or alert that finishes after the delete leaves nothing behind", async () => {
    const a = await setupAuction({ settings: { enabled: true } });
    await a.owner.mutation(api.leagues.deleteLeague, { id: a.seasonId });

    await a.t.mutation(internal.infinileague.auction.platformSync.recordSyncResult, {
      seasonId: a.seasonId,
      ok: false,
      error: "Sleeper down",
    });
    const left = await a.t.run(async (ctx) => ({
      sync: await ctx.db
        .query("faAuctionPlatformSync")
        .withIndex("by_season", (q) => q.eq("seasonId", a.seasonId))
        .collect(),
      jobs: await ctx.db
        .query("faAuctionJobHealth")
        .withIndex("by_season_job", (q) => q.eq("seasonId", a.seasonId))
        .collect(),
    }));
    expect(left).toEqual({ sync: [], jobs: [] });

    const delivered = await a.t.run(async (ctx) =>
      deliverAlert(
        ctx,
        [a.userId],
        {
          seasonId: a.seasonId,
          kind: "results",
          title: "Results",
          body: "The run closed.",
          urgent: false,
          link: { tab: "results" },
          key: "results:late",
          mode: "once",
        },
        T0,
      ),
    );
    expect(delivered).toBe(0);
    expect((await counts(a, a.seasonId)).alerts).toBe(0);
  });
});
