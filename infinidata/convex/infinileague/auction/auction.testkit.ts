// Shared fixture for the bidding engine tests (bids.test.ts, cycles.test.ts).
// Multi-dot filename on purpose: the Convex CLI skips it, so it never deploys.
import { convexTest } from "convex-test";
import { vi } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { GENERIC_LEAGUE_SETTINGS } from "../../genericLeague";
import { openDedicatedCycleHandler } from "./cycles";

export const MINUTE = 60 * 1000;
// Active roster spots in GENERIC_LEAGUE_SETTINGS.rosterSlots.
export const ROSTER_SPOTS = Object.values(GENERIC_LEAGUE_SETTINGS.rosterSlots).reduce(
  (sum, count) => sum + count,
  0,
);
export const HOUR = 60 * MINUTE;
// Fixed wall clock so createdAt/closesAt are deterministic.
export const T0 = Date.UTC(2026, 9, 4, 17, 0, 0);

type Settings = Omit<
  Doc<"faAuctionSettings">,
  "_id" | "_creationTime" | "seasonId" | "tieBreakMode"
>;

export interface TeamSpec {
  // InfiniFaab's own waiver order (seasonTeams.auctionWaiverPosition).
  waiverPosition?: number;
  // The provider's synced waiver priority (seasonTeams.waiverPosition).
  providerWaiverPosition?: number;
  // FAAB already used before the test - one ledger entry, InfiniFaab's own
  // record (the default FAAB mode).
  faabUsed?: number;
  // The platform's synced spent (seasonTeams.faabSpent) - counted only when
  // the league mirrors FAAB on the platform.
  platformSpent?: number;
  faabBudgetOverride?: number;
}

export interface AuctionSetup {
  // Teams default to A (waiver #3), B (#1), C (#2), so the team that bids
  // first isn't also the best waiver spot.
  teams?: Record<string, TeamSpec>;
  // null skips the faAuctionSettings row, so the engine's own defaults apply.
  settings?: Partial<Settings> | null;
  faabBudget?: number;
  // Players on the platform's waiver list - eligible for the weekly cycle
  // (non-Sleeper seasons read waiverPlayers directly).
  waiverFpids?: number[];
  // Weekly cycle length; null skips opening one.
  weeklyMinutes?: number | null;
  // Per-transaction limits convex-test enforces: Convex's real ones by
  // default (32,000 documents read, 4,096 index reads, ...), or tighter
  // ones for a guard test that wants headroom.
  transactionLimits?: Parameters<typeof convexTest>[0] extends infer O
    ? O extends { transactionLimits?: infer L }
      ? L
      : never
    : never;
}

export async function setupAuction(opts: AuctionSetup = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(T0);

  const t = convexTest({ schema, modules, transactionLimits: opts.transactionLimits ?? true });
  const teamSpecs = opts.teams ?? {
    A: { waiverPosition: 3 },
    B: { waiverPosition: 1 },
    C: { waiverPosition: 2 },
  };

  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "Test league",
      createdAt: T0,
    });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2026",
      teamCount: Object.keys(teamSpecs).length,
      salaryCap: GENERIC_LEAGUE_SETTINGS.salaryCap,
      scoring: GENERIC_LEAGUE_SETTINGS.scoring,
      rosterSlots: GENERIC_LEAGUE_SETTINGS.rosterSlots,
      flexPositions: GENERIC_LEAGUE_SETTINGS.flexPositions,
      superflexPositions: GENERIC_LEAGUE_SETTINGS.superflexPositions,
      faabBudget: opts.faabBudget ?? 100,
      createdAt: T0,
    });
    const teams: Record<string, Id<"seasonTeams">> = {};
    let order = 0;
    for (const [name, spec] of Object.entries(teamSpecs)) {
      const { waiverPosition, providerWaiverPosition, faabUsed, platformSpent, ...rest } = spec;
      const teamId = await ctx.db.insert("seasonTeams", {
        seasonId,
        name,
        isSelf: order === 0,
        order: order++,
        createdAt: T0,
        ...rest,
        ...(waiverPosition !== undefined ? { auctionWaiverPosition: waiverPosition } : {}),
        ...(providerWaiverPosition !== undefined ? { waiverPosition: providerWaiverPosition } : {}),
        ...(platformSpent !== undefined ? { faabSpent: platformSpent } : {}),
      });
      teams[name] = teamId;
      if (faabUsed !== undefined) {
        await ctx.db.insert("faAuctionLedger", {
          seasonId,
          teamId,
          kind: "adjustment",
          amount: -faabUsed,
          createdAt: T0,
          note: "Used before the test",
        });
      }
    }
    if (opts.settings !== null) {
      await ctx.db.insert("faAuctionSettings", {
        seasonId,
        enabled: false,
        closeWeekday: 3,
        closeHour: 12,
        closeMinute: 0,
        timeZone: "America/New_York",
        minIncrement: 1,
        startingBid: 1,
        antiSnipeMinutes: 5,
        ...opts.settings,
      });
    }
    for (const fpid of opts.waiverFpids ?? [1, 2, 3, 4, 5]) {
      await ctx.db.insert("waiverPlayers", { seasonId, fpid, syncedAt: T0 });
    }
    return { userId, seasonId, teams };
  });

  // The commissioner may bid as any team in their league, so one identity
  // drives every team (requireTeamAccess).
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  const { seasonId, teams } = ids;

  const weeklyMinutes = opts.weeklyMinutes === undefined ? 24 * 60 : opts.weeklyMinutes;
  const weeklyCycleId =
    weeklyMinutes === null
      ? null
      : await owner.mutation(api.infinileague.auction.cycles.openAuctionCycleNow, {
          seasonId,
          durationMinutes: weeklyMinutes,
        });

  // Every bid advances the clock a second first, so createdAt always
  // orders bids the way the test wrote them.
  function teamId(team: string) {
    const id = teams[team];
    if (!id) throw new Error(`No team ${team} in fixture`);
    return id;
  }

  // The team's open bid on this player, in whichever open run has it.
  async function openBid(team: string, fpid: number) {
    return await t.run(async (ctx) => {
      const rows = await ctx.db
        .query("faAuctionBids")
        .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId(team)))
        .collect();
      for (const row of rows.filter((r) => r.fpid === fpid)) {
        const cycle = await ctx.db.get(row.cycleId);
        if (cycle?.status === "open") return row;
      }
      return null;
    });
  }

  // `drops` is the bid's own drop list; `add` adds players to the team's
  // other open bids' lists in the same call (by player bid on). With no
  // `drops`, a new bid starts with the team's test default (setDropList)
  // and a raise keeps its list.
  async function bid(
    team: string,
    fpid: number,
    maxBid: number,
    options: { drops?: number[]; add?: Record<number, number[]>; manager?: boolean } = {},
  ) {
    vi.advanceTimersByTime(1000);
    const defaults = defaultDrops.get(team);
    const dropFpids =
      options.drops ??
      (defaults !== undefined && !(await openBid(team, fpid)) ? defaults : undefined);
    const caller = options.manager ? await manager(team) : owner;
    return await caller.mutation(api.infinileague.auction.bids.placeBid, {
      seasonId,
      teamId: teamId(team),
      fpid,
      maxBid,
      ...(dropFpids !== undefined ? { dropFpids } : {}),
      ...(options.add
        ? {
            addDrops: Object.entries(options.add).map(([bidFpid, fpids]) => ({
              fpid: Number(bidFpid),
              fpids,
            })),
          }
        : {}),
    });
  }

  // `drops`, `add` and `manager` work as they do for bid().
  async function matchAndApplyWaiver(
    team: string,
    fpid: number,
    maxBid: number,
    options: { drops?: number[]; add?: Record<number, number[]>; manager?: boolean } = {},
  ) {
    vi.advanceTimersByTime(1000);
    const caller = options.manager ? await manager(team) : owner;
    return await caller.mutation(api.infinileague.auction.bids.matchAndApplyWaiver, {
      seasonId,
      teamId: teamId(team),
      fpid,
      maxBid,
      ...(options.drops !== undefined ? { dropFpids: options.drops } : {}),
      ...(options.add
        ? {
            addDrops: Object.entries(options.add).map(([bidFpid, fpids]) => ({
              fpid: Number(bidFpid),
              fpids,
            })),
          }
        : {}),
    });
  }

  async function allInOption(team: string, fpid: number) {
    return await owner.query(api.infinileague.auction.bids.getAllInOption, {
      seasonId,
      teamId: teamId(team),
      fpid,
    });
  }

  async function applyWaiver(team: string, fpid: number) {
    vi.advanceTimersByTime(1000);
    await owner.mutation(api.infinileague.auction.bids.applyWaiver, {
      seasonId,
      teamId: teamId(team),
      fpid,
    });
  }

  async function tieStatus(team: string, fpid: number) {
    return await owner.query(api.infinileague.auction.bids.getTieStatus, {
      seasonId,
      teamId: teamId(team),
      fpid,
    });
  }

  async function cancel(team: string, fpid: number) {
    vi.advanceTimersByTime(1000);
    await owner.mutation(api.infinileague.auction.bids.cancelBid, {
      seasonId,
      teamId: teamId(team),
      fpid,
    });
  }

  // InfiniFaab's waiver order as team letters, first to last (teams with no
  // position left out).
  async function waiverOrder() {
    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("seasonTeams")
        .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
        .collect(),
    );
    return rows
      .filter((row) => row.auctionWaiverPosition !== undefined)
      .sort((a, b) => a.auctionWaiverPosition! - b.auctionWaiverPosition!)
      .map((row) => row.name);
  }

  async function state(fpid: number, cycleId = weeklyCycleId) {
    return await t.run(async (ctx) =>
      cycleId === null
        ? null
        : await ctx.db
            .query("faAuctionState")
            .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycleId).eq("fpid", fpid))
            .unique(),
    );
  }

  // Leader by team letter (or null), for readable assertions.
  async function board(fpid: number, cycleId = weeklyCycleId) {
    const s = await state(fpid, cycleId);
    if (!s) return null;
    const leader = Object.entries(teams).find(([, id]) => id === s.leadingTeamId)?.[0];
    return { price: s.currentPrice, leader: leader ?? null, bidCount: s.bidCount };
  }

  // Whether the leader holds it on an applied waiver.
  async function onWaiver(fpid: number, cycleId = weeklyCycleId) {
    return (await state(fpid, cycleId))?.leaderOnWaiver ?? false;
  }

  async function cycle(cycleId: Id<"faAuctionCycles">) {
    const doc = await t.run(async (ctx) => await ctx.db.get(cycleId));
    if (!doc) throw new Error("Cycle not found");
    return doc;
  }

  async function scheduledJob(jobId: Id<"_scheduled_functions">) {
    return await t.run(async (ctx) => await ctx.db.system.get(jobId));
  }

  async function openManualCycle(fpids: number[], minutes: number) {
    return await t.run(
      async (ctx) =>
        await openDedicatedCycleHandler(ctx, {
          seasonId,
          type: "manual",
          fpids,
          durationMs: minutes * MINUTE,
        }),
    );
  }

  // A daily run for dropped players (drops.ts), with its locked players.
  async function openDailyCycle(fpids: number[], minutes: number) {
    return await t.run(async (ctx) => {
      const closesAt = Date.now() + minutes * MINUTE;
      const cycleId = await ctx.db.insert("faAuctionCycles", {
        seasonId,
        type: "daily",
        runDate: new Date(closesAt).toISOString().slice(0, 10),
        opensAt: Date.now(),
        closesAt,
        status: "open",
      });
      for (const fpid of fpids) {
        await ctx.db.insert("faAuctionFpidCycles", { seasonId, fpid, cycleId });
      }
      const jobId = await ctx.scheduler.runAt(
        closesAt,
        internal.infinileague.auction.cycles.closeCycle,
        { cycleId },
      );
      await ctx.db.patch(cycleId, { closeJobId: jobId });
      return cycleId;
    });
  }

  // Advances the fake clock and lets any close jobs that came due run.
  async function advance(ms: number) {
    vi.advanceTimersByTime(ms);
    await t.finishInProgressScheduledFunctions();
  }

  async function closeNow(cycleId: Id<"faAuctionCycles">) {
    await t.mutation(internal.infinileague.auction.cycles.closeCycle, { cycleId });
  }

  // A signed-in manager of one team (not the commissioner).
  async function member(team: string) {
    const userId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", {});
      await ctx.db.insert("leagueTeamMembers", {
        seasonId,
        teamId: teamId(team),
        userId: id,
        joinedAt: Date.now(),
      });
      return id;
    });
    return t.withIdentity({ subject: `${userId}|session` });
  }

  // A provider roster sync for one team (rosterSync.ts), `reserve` being
  // the players in IR/taxi spots.
  async function syncRoster(team: string, fpids: number[], reserve: number[] = []) {
    await t.mutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId,
      teamId: teamId(team),
      fpids,
      reserveFpids: reserve,
      faabSpent: 0,
    });
  }

  // Fills every active spot: `listable` players (the ones a test puts on
  // the drop list) plus filler from 1000 up, distinct per team.
  async function fillRoster(team: string, listable: number[] = []) {
    const base = 1000 + Object.keys(teams).indexOf(team) * 100;
    const filler = Array.from({ length: ROSTER_SPOTS - listable.length }, (_, i) => base + i);
    await syncRoster(team, [...listable, ...filler]);
  }

  // Each team's own manager, created on first use - the commissioner can't
  // read or change another team's drop list.
  const managers = new Map<string, Awaited<ReturnType<typeof member>>>();
  async function manager(team: string) {
    let m = managers.get(team);
    if (!m) {
      m = await member(team);
      managers.set(team, m);
    }
    return m;
  }

  // One bid's own drop list (story 301), as the team's own manager.
  async function setBidDrops(team: string, fpid: number, fpids: number[]) {
    vi.advanceTimersByTime(1000);
    return await (await manager(team)).mutation(
      api.infinileague.auction.dropList.setBidDropList,
      { seasonId, teamId: teamId(team), fpid, fpids },
    );
  }

  // A test shortcut for the one-list-per-team setups from before story
  // 301: every open bid of the team gets this list, and new bids start
  // with it.
  const defaultDrops = new Map<string, number[]>();
  async function setDropList(team: string, fpids: number[]) {
    defaultDrops.set(team, fpids);
    const lists = await t.run(async (ctx) =>
      ctx.db
        .query("faAuctionBids")
        .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId(team)))
        .collect(),
    );
    for (const row of lists) {
      const cycle = await t.run(async (ctx) => await ctx.db.get(row.cycleId));
      if (cycle?.status === "open") await setBidDrops(team, row.fpid, fpids);
    }
  }

  // A bid's list put in this order first, the rest after (the old
  // per-bid order of the team list).
  async function setDropOrder(team: string, fpid: number, order: number[]) {
    const current = (await openBid(team, fpid))?.dropFpids ?? [];
    return await setBidDrops(team, fpid, [
      ...order,
      ...current.filter((drop) => !order.includes(drop)),
    ]);
  }

  // A bid's stored drop list.
  async function bidDrops(team: string, fpid: number) {
    return (await openBid(team, fpid))?.dropFpids ?? null;
  }

  async function previewDrops(
    team: string,
    fpid: number,
    maxBid: number,
    drops: number[],
    add?: Record<number, number[]>,
  ) {
    return await (await manager(team)).query(api.infinileague.auction.dropList.previewBidDrops, {
      seasonId,
      teamId: teamId(team),
      fpid,
      maxBid,
      dropFpids: drops,
      ...(add
        ? {
            addDrops: Object.entries(add).map(([bidFpid, fpids]) => ({
              fpid: Number(bidFpid),
              fpids,
            })),
          }
        : {}),
    });
  }

  async function myDropList(team: string) {
    const [list] = await (await manager(team)).query(
      api.infinileague.auction.dropList.getMyDropList,
      { seasonId },
    );
    return list!;
  }

  // Whether a team's bid on this player is flagged short a drop.
  async function shortDrop(team: string, fpid: number, cycleId = weeklyCycleId) {
    const row = await t.run(async (ctx) =>
      cycleId === null
        ? null
        : await ctx.db
            .query("faAuctionBids")
            .withIndex("by_cycle_fpid_team", (q) =>
              q.eq("cycleId", cycleId).eq("fpid", fpid).eq("teamId", teamId(team)),
            )
            .unique(),
    );
    return row?.shortDropAt !== undefined;
  }


  async function ledger(team: string) {
    return await t.run(async (ctx) =>
      ctx.db
        .query("faAuctionLedger")
        .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId(team)))
        .collect(),
    );
  }

  async function addPlayers(players: Record<number, string>) {
    await t.run(async (ctx) => {
      for (const [fpid, name] of Object.entries(players)) {
        await ctx.db.insert("players", {
          fpid: Number(fpid),
          name,
          position: "WR",
          team: null,
          updatedAt: T0,
        });
      }
    });
  }

  return {
    t,
    owner,
    // The owner's user id (the league's commissioner).
    userId: ids.userId,
    seasonId,
    teams,
    teamId,
    weeklyCycleId: weeklyCycleId as Id<"faAuctionCycles">,
    bid,
    applyWaiver,
    matchAndApplyWaiver,
    allInOption,
    tieStatus,
    onWaiver,
    cancel,
    waiverOrder,
    state,
    board,
    cycle,
    scheduledJob,
    openManualCycle,
    openDailyCycle,
    advance,
    closeNow,
    member,
    manager,
    syncRoster,
    fillRoster,
    setDropList,
    setDropOrder,
    setBidDrops,
    bidDrops,
    openBid,
    previewDrops,
    myDropList,
    shortDrop,
    ledger,
    addPlayers,
  };
}
