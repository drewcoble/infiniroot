import { v } from "convex/values";
import { query, QueryCtx } from "../../_generated/server";
import { POSITIONS } from "../../positions";
import type { Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { getEligibleFpidSet, type CycleType } from "./eligibility";
import { loadSeasonRosVorRows } from "../../lib/leagueShape";
import { loadPlatformPositions } from "../../lib/platformPosition";

export type Position = (typeof POSITIONS)[number];

export interface PlayerDisplayInfo {
  name: string;
  team: string | null;
  position: Position;
  rosRank: number;
  positionRank: number;
  rosPpg: number;
  actualPpg: number;
  injury?: { status: string; statusShort: string };
}

// Shared "join fpid -> rank/PPG/injury" logic for any player-list display -
// getWaiverEligiblePlayers (Players tab) and getBidsBoard (bids.ts's Bids
// tab, which needs the same PlayerCard-shaped info for its own smaller set
// of actively-bid-on fpids) both build on this instead of duplicating the
// rosVor board/injuries join and position-rank computation a third time.
//
// The base source is the `players` table itself (always populated), NOT
// the rosVor board - a season whose shape has no board yet (rare now:
// boards are shared per league shape, and rosVor.ts's ensureSeasonRosVor
// builds a missing one on first sync) has nothing to rank by, which once
// showed up as a real bug: a brand-new league's Players tab was empty
// regardless of eligibility, because the ranking cache itself was empty,
// not because nothing was eligible. Rank/PPG are layered on top from the
// board when available and fall back to the same "0 = no rank, don't
// fabricate one" sentinel PlayerCard already treats specially.
//
// positionRank is always computed from the FULL league-wide board, not
// just `fpids` - "RB14" should mean 14th-best RB leaguewide, not 14th-best
// RB among only whatever subset the caller asked about.
export async function getPlayerDisplayInfoByFpid(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  fpids: Set<number>,
): Promise<Map<number, PlayerDisplayInfo>> {
  const [allPlayers, injuries, nflState, season] = await Promise.all([
    ctx.db.query("players").collect(),
    ctx.db.query("injuries").collect(),
    ctx.db.query("nflState").first(),
    ctx.db.get(seasonId),
  ]);
  const injuryByFpid = new Map(injuries.map((row) => [row.fpid, row]));
  // Labeled and ranked at the league platform's position (see schema.ts's
  // platformPositions); the board's own values stay on Sleeper's.
  const platformPositions = season
    ? await loadPlatformPositions(ctx, season)
    : new Map<number, Position>();

  const snapshotRows =
    nflState && season ? await loadSeasonRosVorRows(ctx, season, String(nflState.week)) : [];
  const snapshotByFpid = new Map(snapshotRows.map((row) => [row.fpid, row]));

  const byPosition = new Map<Position, typeof snapshotRows>();
  for (const row of snapshotRows) {
    const position = platformPositions.get(row.fpid) ?? row.position;
    const list = byPosition.get(position) ?? [];
    list.push(row);
    byPosition.set(position, list);
  }
  const positionRankByFpid = new Map<number, number>();
  for (const list of byPosition.values()) {
    [...list]
      .sort((a, b) => b.rosVor - a.rosVor)
      .forEach((row, index) => positionRankByFpid.set(row.fpid, index + 1));
  }

  const result = new Map<number, PlayerDisplayInfo>();
  for (const player of allPlayers) {
    if (!fpids.has(player.fpid)) continue;
    const snapshot = snapshotByFpid.get(player.fpid);
    const injury = injuryByFpid.get(player.fpid);
    result.set(player.fpid, {
      name: player.name,
      team: player.team,
      position: platformPositions.get(player.fpid) ?? player.position,
      rosRank: snapshot?.rosRank ?? 0,
      positionRank: positionRankByFpid.get(player.fpid) ?? 0,
      rosPpg: snapshot?.rosPpg ?? 0,
      actualPpg: snapshot?.actualPpg ?? 0,
      ...(injury ? { injury: { status: injury.status, statusShort: injury.statusShort } } : {}),
    });
  }
  return result;
}

export interface WaiverPlayerRow extends PlayerDisplayInfo {
  fpid: number;
  rosteredByTeamName: null;
  cycleType: CycleType;
  // Absent when cycleType is "weekly" but no weekly cycle happens to be
  // open right now (auction disabled, or the brief gap before
  // ensureAuctionCycles' next tick reopens one) - the row still shows, just
  // not bid-able yet (see eligibility.ts's EligibleCycleRef comment).
  // Always present for daily/manual rows and pinned drops.
  cycleId?: Id<"faAuctionCycles">;
  closesAt?: number;
}

// infinifaab's Players tab - every currently-unowned, waiver-eligible
// player (see eligibility.ts's getEligibleFpidSet), gated by
// requireSeasonParticipant instead of rosVor.ts's own getRosVorBoard
// (requireSeasonOwner) - an invited team owner needs to see this list, not
// just the commissioner.
export const getWaiverEligiblePlayers = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<WaiverPlayerRow[]> => {
    const { season } = await requireSeasonParticipant(ctx, args.seasonId);
    const eligibleFpids = await getEligibleFpidSet(ctx, season);
    const displayByFpid = await getPlayerDisplayInfoByFpid(
      ctx,
      args.seasonId,
      new Set(eligibleFpids.keys()),
    );

    const rows: WaiverPlayerRow[] = [...displayByFpid.entries()].map(([fpid, info]) => {
      const cycleRef = eligibleFpids.get(fpid)!;
      return {
        fpid,
        ...info,
        rosteredByTeamName: null,
        cycleType: cycleRef.cycleType,
        ...(cycleRef.cycleId !== undefined ? { cycleId: cycleRef.cycleId } : {}),
        ...(cycleRef.closesAt !== undefined ? { closesAt: cycleRef.closesAt } : {}),
      };
    });

    // Real rank when the cache has data (0 = "no rank" sentinel sorts
    // last); alphabetical fallback so the list still reads as a real,
    // scannable board before the cache has ever run for this season.
    const hasRankData = rows.some((row) => row.rosRank > 0);
    rows.sort((a, b) =>
      hasRankData ? (a.rosRank || Infinity) - (b.rosRank || Infinity) : a.name.localeCompare(b.name),
    );
    return rows;
  },
});

export interface ManualCycleCandidateRow extends PlayerDisplayInfo {
  fpid: number;
}

// Commissioner-only (mechanism 3's player picker, cycles.ts's
// startManualAuctionCycle): every unrostered, not-already-locked Sleeper
// player - deliberately WIDER than getWaiverEligiblePlayers above, which
// hides anyone whose current-week game hasn't kicked off yet (rule 1's
// "hide until eligible" rule only governs the regular weekly board, not
// what a commissioner may hand-pick into a dedicated cycle).
export const listManualCycleCandidates = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<ManualCycleCandidateRow[]> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    if (season.sleeperLeagueId === undefined) return [];

    const [allPlayers, rosteredRows, lockRows] = await Promise.all([
      ctx.db.query("players").collect(),
      ctx.db
        .query("rosterPlayers")
        .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
        .collect(),
      ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", args.seasonId))
        .collect(),
    ]);
    const unavailable = new Set([
      ...rosteredRows.map((r) => r.fpid),
      ...lockRows.map((r) => r.fpid),
    ]);
    const candidateFpids = new Set(
      allPlayers.map((p) => p.fpid).filter((fpid) => !unavailable.has(fpid)),
    );

    const displayByFpid = await getPlayerDisplayInfoByFpid(ctx, args.seasonId, candidateFpids);
    const rows: ManualCycleCandidateRow[] = [...displayByFpid.entries()].map(([fpid, info]) => ({
      fpid,
      ...info,
    }));
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return rows;
  },
});
