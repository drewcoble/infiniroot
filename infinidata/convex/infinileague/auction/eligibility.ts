import type { QueryCtx, MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { normalizeTank01Team } from "../../tank01/client";

export type CycleType = "weekly" | "daily" | "playerDrop" | "manual";

// cycleId/closesAt are only absent for a "weekly"-tagged row when no weekly
// cycle happens to be open right now (auction disabled, or the brief gap
// before ensureAuctionCycles' next tick reopens one) - the player still
// shows up as eligible (matches this app's long-standing "show the waiver
// board even with no live cycle, just disable bidding" UX), it's just not
// bid-able yet. A locked row (daily/manual, or pinned to the weekly cycle)
// always has both, since a faAuctionFpidCycles lock row only ever exists
// while its cycle is open.
export interface EligibleCycleRef {
  cycleType: CycleType;
  cycleId?: Id<"faAuctionCycles">;
  closesAt?: number;
}

/**
 * Single source of truth for "is this fpid biddable right now, and under
 * which cycle" - used by players.ts (the Players tab list), bids.ts
 * (placeBid) and cycles.ts (closeCycle's re-check), which must never
 * disagree: a player rejected by placeBid must never have been shown as
 * biddable in the first place.
 *
 * Every provider: a locked fpid (convex/schema.ts's faAuctionFpidCycles) is
 * biddable in exactly the cycle it's locked to, while unrostered, with no
 * kickoff gate - a dropped player's daily run, or the weekly cycle he was
 * pinned to (both drops.ts), or a commissioner's manual cycle (cycles.ts's
 * startManualAuctionCycle). Never counted under a second cycle - the whole
 * point of that table is one open cycle per fpid at a time.
 *
 * Unlocked players fall to the weekly cycle by provider:
 * - Sleeper, game-start gated: an unrostered player joins the always-open
 *   weekly cycle once their CURRENT NFL WEEK game has kicked off
 *   (getCurrentWeekKickoffByFpid below), staying eligible until that
 *   cycle's own close. Before kickoff they're hidden entirely.
 * - Yahoo: a real, live signal from the platform itself (`;status=W`,
 *   convex/infinidraft/yahoo/waivers.ts), not derived.
 * - ESPN: no weekly pool of its own - only pinned drops.
 */

async function getCurrentWeekKickoffByTeam(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Map<string, number>> {
  const nflState = await ctx.db.query("nflState").first();
  if (!nflState) return new Map();

  const games = await ctx.db
    .query("nflGames")
    .withIndex("by_season_week", (q) =>
      q.eq("season", season.year).eq("week", String(nflState.week)),
    )
    .collect();

  const kickoffByTeam = new Map<string, number>();
  for (const game of games) {
    kickoffByTeam.set(normalizeTank01Team(game.homeTeam), game.kickoffAt);
    kickoffByTeam.set(normalizeTank01Team(game.awayTeam), game.kickoffAt);
  }
  return kickoffByTeam;
}

// Every player's current-week kickoff at once, for the Players tab's whole
// pool (getEligibleFpidSet). Reads the full players table, so checks about
// one player use getCurrentWeekKickoffForFpid below instead - both read the
// same week's slate, so they never disagree.
export async function getCurrentWeekKickoffByFpid(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Map<number, number>> {
  const [kickoffByTeam, players] = await Promise.all([
    getCurrentWeekKickoffByTeam(ctx, season),
    ctx.db.query("players").collect(),
  ]);
  const kickoffByFpid = new Map<number, number>();
  for (const player of players) {
    if (!player.team) continue;
    const kickoffAt = kickoffByTeam.get(player.team);
    if (kickoffAt !== undefined) kickoffByFpid.set(player.fpid, kickoffAt);
  }
  return kickoffByFpid;
}

// Every fpid currently locked to an open cycle, tagged
// with that cycle's own type/closesAt - by invariant (schema.ts's
// faAuctionFpidCycles comment) a lock row only exists while its cycle is
// open, so this never needs to filter out stale/closed cycles defensively.
async function getLockedFpidCycles(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Map<number, EligibleCycleRef>> {
  const lockRows = await ctx.db
    .query("faAuctionFpidCycles")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
    .collect();

  const result = new Map<number, EligibleCycleRef>();
  for (const row of lockRows) {
    const cycle = await ctx.db.get(row.cycleId);
    if (!cycle) continue;
    result.set(row.fpid, {
      cycleType: cycle.type ?? "weekly",
      cycleId: cycle._id,
      closesAt: cycle.closesAt,
    });
  }
  return result;
}

async function getOpenWeeklyCycle(
  ctx: QueryCtx | MutationCtx,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionCycles"> | null> {
  return await ctx.db
    .query("faAuctionCycles")
    .withIndex("by_season_type_status", (q) =>
      q.eq("seasonId", seasonId).eq("type", "weekly").eq("status", "open"),
    )
    .first();
}

export async function getEligibleFpidSet(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Map<number, EligibleCycleRef>> {
  if (season.sleeperLeagueId !== undefined) {
    const [allPlayers, rosteredRows, kickoffByFpid, lockedFpidCycles, weeklyCycle] =
      await Promise.all([
        ctx.db.query("players").collect(),
        ctx.db
          .query("rosterPlayers")
          .withIndex("by_season", (q) => q.eq("seasonId", season._id))
          .collect(),
        getCurrentWeekKickoffByFpid(ctx, season),
        getLockedFpidCycles(ctx, season),
        getOpenWeeklyCycle(ctx, season._id),
      ]);
    const rosteredFpids = new Set(rosteredRows.map((r) => r.fpid));
    const now = Date.now();

    const result = new Map<number, EligibleCycleRef>();
    for (const player of allPlayers) {
      if (rosteredFpids.has(player.fpid)) continue;
      // Owned by its own dedicated cycle instead - never double-counted
      // under the weekly cycle at the same time.
      if (lockedFpidCycles.has(player.fpid)) continue;
      const kickoffAt = kickoffByFpid.get(player.fpid);
      if (kickoffAt === undefined || kickoffAt > now) continue;
      result.set(player.fpid, {
        cycleType: "weekly",
        ...(weeklyCycle ? { cycleId: weeklyCycle._id, closesAt: weeklyCycle.closesAt } : {}),
      });
    }
    for (const [fpid, ref] of lockedFpidCycles) {
      if (!rosteredFpids.has(fpid)) result.set(fpid, ref);
    }
    return result;
  }

  const now = Date.now();
  const [waiverRows, rosteredRows, lockedFpidCycles, weeklyCycle] = await Promise.all([
    ctx.db
      .query("waiverPlayers")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
      .collect(),
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_season", (q) => q.eq("seasonId", season._id))
      .collect(),
    getLockedFpidCycles(ctx, season),
    getOpenWeeklyCycle(ctx, season._id),
  ]);
  const result = new Map<number, EligibleCycleRef>();
  for (const row of waiverRows) {
    if (row.clearsAt !== undefined && row.clearsAt <= now) continue;
    if (lockedFpidCycles.has(row.fpid)) continue;
    result.set(row.fpid, {
      cycleType: "weekly",
      ...(weeklyCycle ? { cycleId: weeklyCycle._id, closesAt: weeklyCycle.closesAt } : {}),
    });
  }
  const rosteredFpids = new Set(rosteredRows.map((r) => r.fpid));
  for (const [fpid, ref] of lockedFpidCycles) {
    if (!rosteredFpids.has(fpid)) result.set(fpid, ref);
  }
  return result;
}

// Manual cycles (cycles.ts's startManualAuctionCycle, story 90): which
// players a commissioner may hand-pick into one. Never a rostered player or
// one already locked to an open cycle. Then by provider:
// - Sleeper: any other player - wider than the weekly board, since the
//   kickoff gate only governs the weekly cycle.
// - Yahoo: only players on Yahoo's waiver list (waiverPlayers, the same
//   live signal the weekly board reads). Free agents stay free to add on
//   Yahoo; only waiver players go through InfiniFaab.
// - ESPN, or a league with no platform: none yet (no weekly pool there).
// Once picked, a player is locked to the manual cycle and biddable there
// under the locked-player rule above (decideEligibility), like any other
// locked player.
export type ManualCyclePlatform = "sleeper" | "yahoo";

export function manualCyclePlatform(season: Doc<"seasons">): ManualCyclePlatform | null {
  if (season.sleeperLeagueId !== undefined) return "sleeper";
  if (season.yahooLeagueKey !== undefined) return "yahoo";
  return null;
}

export type ManualPickProblem = "rostered" | "locked" | "notOnWaivers";

// The rule the picker list and the start check share, on facts already
// read, so a player the picker offers is never refused at start.
function manualPickProblem(
  platform: ManualCyclePlatform,
  facts: { rostered: boolean; locked: boolean; waiverRow: { clearsAt?: number } | null },
  now: number,
): ManualPickProblem | null {
  if (facts.rostered) return "rostered";
  if (facts.locked) return "locked";
  if (
    platform === "yahoo" &&
    (facts.waiverRow === null ||
      (facts.waiverRow.clearsAt !== undefined && facts.waiverRow.clearsAt <= now))
  ) {
    return "notOnWaivers";
  }
  return null;
}

// Every player the commissioner may pick right now - the picker's list.
// Yahoo reads the league's waiver list, rosters and locks (a few hundred
// rows, all by season index). Sleeper reads the full players table, as the
// picker always has.
export async function getManualCycleCandidateFpids(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Set<number>> {
  const platform = manualCyclePlatform(season);
  if (platform === null) return new Set();
  // Each possible pick, with his waiver-list row on Yahoo (whose pool is
  // the waiver list itself).
  const readPool = async (): Promise<Array<{ fpid: number; waiverRow: Doc<"waiverPlayers"> | null }>> =>
    platform === "yahoo"
      ? (
          await ctx.db
            .query("waiverPlayers")
            .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
            .collect()
        ).map((row) => ({ fpid: row.fpid, waiverRow: row }))
      : (await ctx.db.query("players").collect()).map((row) => ({ fpid: row.fpid, waiverRow: null }));
  const [pool, rosterRows, lockRows] = await Promise.all([
    readPool(),
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_season", (q) => q.eq("seasonId", season._id))
      .collect(),
    ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
      .collect(),
  ]);
  const rostered = new Set(rosterRows.map((row) => row.fpid));
  const locked = new Set(lockRows.map((row) => row.fpid));
  const now = Date.now();
  const result = new Set<number>();
  for (const row of pool) {
    const problem = manualPickProblem(
      platform,
      { rostered: rostered.has(row.fpid), locked: locked.has(row.fpid), waiverRow: row.waiverRow },
      now,
    );
    if (problem === null) result.add(row.fpid);
  }
  return result;
}

// The start check for the commissioner's picks: each problem pick, one
// indexed read per fact per player (never a whole table - picks are few).
export async function findManualPickProblems(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
  platform: ManualCyclePlatform,
  fpids: number[],
): Promise<Map<number, ManualPickProblem>> {
  const now = Date.now();
  const problems = new Map<number, ManualPickProblem>();
  for (const fpid of fpids) {
    const [rostered, lock, waiverRow] = await Promise.all([
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
        .first(),
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
        .first(),
      platform === "yahoo"
        ? ctx.db
            .query("waiverPlayers")
            .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
            .first()
        : Promise.resolve(null),
    ]);
    const problem = manualPickProblem(
      platform,
      { rostered: rostered !== null, locked: lock !== null, waiverRow },
      now,
    );
    if (problem !== null) problems.set(fpid, problem);
  }
  return problems;
}

// One player's current-week kickoff, read from just his own team's game
// (players by_fpid, then that week's slate) - the per-player version of
// getCurrentWeekKickoffByFpid above, for checks that ask about one fpid at
// a time (isFpidEligible, drops.ts). The whole-map version reads the full
// players table, which a close running it once per auction can't afford
// (Convex caps a transaction at 32,000 documents read).
export async function getCurrentWeekKickoffForFpid(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
  fpid: number,
): Promise<number | undefined> {
  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
    .first();
  if (!player?.team) return undefined;
  const kickoffByTeam = await getCurrentWeekKickoffByTeam(ctx, season);
  return kickoffByTeam.get(player.team);
}

// The rule both checks below share, on facts already read, so the
// single-player check and the close's batch check can never disagree.
function decideEligibility(
  season: Doc<"seasons">,
  cycle: Doc<"faAuctionCycles">,
  facts: {
    rostered: boolean;
    lockCycleId: Id<"faAuctionCycles"> | undefined;
    // Sleeper only: the player's current-week kickoff.
    kickoffAt: number | undefined;
    // Yahoo/ESPN only: his waiver-list row.
    waiverRow: { clearsAt?: number } | null;
  },
  now: number,
): boolean {
  if (facts.rostered) return false;
  // Locked: biddable in his own cycle only, no kickoff gate - see this
  // file's header comment. Also voids a stale weekly bid placed before a
  // daily run or manual cycle scooped him up.
  if (facts.lockCycleId !== undefined) return facts.lockCycleId === cycle._id;
  // Daily/manual cycles hold only locked players.
  if ((cycle.type ?? "weekly") !== "weekly") return false;
  if (season.sleeperLeagueId !== undefined) {
    return facts.kickoffAt !== undefined && facts.kickoffAt <= now;
  }
  return (
    facts.waiverRow !== null &&
    (facts.waiverRow.clearsAt === undefined || facts.waiverRow.clearsAt > now)
  );
}

// One player, every read one indexed row (or one week's slate), never a
// whole table - placeBid and the bid sheet's checks.
export async function isFpidEligible(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
  cycle: Doc<"faAuctionCycles">,
  fpid: number,
): Promise<boolean> {
  const [rostered, lock] = await Promise.all([
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
      .first(),
    ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
      .unique(),
  ]);
  const needsWeeklyFacts = !rostered && !lock && (cycle.type ?? "weekly") === "weekly";
  const sleeper = season.sleeperLeagueId !== undefined;
  const kickoffAt =
    needsWeeklyFacts && sleeper
      ? await getCurrentWeekKickoffForFpid(ctx, season, fpid)
      : undefined;
  const waiverRow =
    needsWeeklyFacts && !sleeper
      ? await ctx.db
          .query("waiverPlayers")
          .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id).eq("fpid", fpid))
          .unique()
      : null;
  return decideEligibility(
    season,
    cycle,
    { rostered: rostered !== null, lockCycleId: lock?.cycleId, kickoffAt, waiverRow },
    Date.now(),
  );
}

// closeCycle's per-auction check (called like a function), plus
// clearedOnPlatform: on Yahoo, the player is off every roster and no
// longer on Yahoo's waiver list - the player cleared waivers there and is a
// free agent (story 89). False when InfiniFaab can't tell: another platform,
// or an empty waiver list, which is far more likely a bad sync than a league
// with nobody on waivers (same rule as waiverPlayersData.ts).
export interface EligibilityChecker {
  (cycle: Doc<"faAuctionCycles">, fpid: number): Promise<boolean>;
  clearedOnPlatform(fpid: number): boolean;
}

// closeCycle's re-check of every auction in a run, in one transaction: the
// league's rosters, locks and waiver list are read once up front (a few
// hundred rows), not once per auction - Convex caps a transaction at 4,096
// index reads, and a busy run has hundreds of auctions. Sleeper still reads
// each player's own row for his team, with the week's slate read once.
// Rosters, locks and the waiver list don't change while the close runs.
export async function createEligibilityChecker(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<EligibilityChecker> {
  const sleeper = season.sleeperLeagueId !== undefined;
  const [rosterRows, lockRows, waiverRows, kickoffByTeam] = await Promise.all([
    ctx.db
      .query("rosterPlayers")
      .withIndex("by_season", (q) => q.eq("seasonId", season._id))
      .collect(),
    ctx.db
      .query("faAuctionFpidCycles")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
      .collect(),
    sleeper
      ? Promise.resolve([])
      : ctx.db
          .query("waiverPlayers")
          .withIndex("by_season_fpid", (q) => q.eq("seasonId", season._id))
          .collect(),
    sleeper ? getCurrentWeekKickoffByTeam(ctx, season) : Promise.resolve(new Map<string, number>()),
  ]);
  const rostered = new Set(rosterRows.map((row) => row.fpid));
  const lockByFpid = new Map(lockRows.map((row) => [row.fpid, row.cycleId]));
  const waiverByFpid = new Map(waiverRows.map((row) => [row.fpid, row]));
  const now = Date.now();
  const yahooListKnown = season.yahooLeagueKey !== undefined && waiverRows.length > 0;

  const check = async (cycle: Doc<"faAuctionCycles">, fpid: number): Promise<boolean> => {
    let kickoffAt: number | undefined;
    if (sleeper && !rostered.has(fpid) && !lockByFpid.has(fpid)) {
      const player = await ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
        .first();
      kickoffAt = player?.team ? kickoffByTeam.get(player.team) : undefined;
    }
    return decideEligibility(
      season,
      cycle,
      {
        rostered: rostered.has(fpid),
        lockCycleId: lockByFpid.get(fpid),
        kickoffAt,
        waiverRow: waiverByFpid.get(fpid) ?? null,
      },
      now,
    );
  };
  return Object.assign(check, {
    clearedOnPlatform: (fpid: number) =>
      yahooListKnown && !rostered.has(fpid) && !waiverByFpid.has(fpid),
  });
}
