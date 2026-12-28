import { v } from "convex/values";
import {
  internalMutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import { positionValidator, POSITIONS } from "../../positions";
import { RELEVANT_ADP_CEILING } from "./tiers";
import { sameJson } from "../../lib/sameJson";

// The draft room's player data (story 456). Before this, every draft-room
// screen subscribed to projections.getAllProjections, rankings.getAllRankings
// and players.getRookieFpids: whole tables, every row's stats blob included,
// sent to every open tab, and read again from the database whenever any of
// those rows changed. Now the room reads three things instead:
//
// - getDraftRoomPlayers: the week's draftRoomPlayerSets document (see its
//   schema comment) - one document, only the fields the room shows, only
//   draft-relevant players, plus ADP and rookie flags.
// - getCustomDraftPlayers: custom players (always-negative fpids, see
//   customPlayers.ts), an indexed range that's empty for almost every week.
// - getDraftRoomPlayersByFpids: the few drafted or nominated players who
//   aren't in the set (a deep pick or keeper past the ADP ceiling), by
//   index, passed in by the client from the picks it already has. Its args
//   only change when such a player is drafted, so it's usually skipped.
//
// infinidraft's src/hooks/useDraftRoomPlayers.ts merges the three.

type Position = (typeof POSITIONS)[number];

export type DraftRoomPlayer = Doc<"draftRoomPlayerSets">["players"][number];
export type DraftRoomAdp = Doc<"draftRoomPlayerSets">["adp"][number];

// The only two stats any draft-room screen reads off a projection: the
// inputs to the TE-premium and six-point passing TD bonuses (scoring.ts's
// bonusPoints and its client twin in shared/relevantPlayers.ts).
const BONUS_STATS = ["rec", "pass_td"] as const;

function slimStats(stats: Record<string, number>): Record<string, number> {
  const slim: Record<string, number> = {};
  for (const key of BONUS_STATS) {
    const value = stats[key];
    if (value !== undefined) slim[key] = value;
  }
  return slim;
}

export function toDraftRoomPlayer(
  row: Doc<"projections">,
  isRookie: boolean,
): DraftRoomPlayer {
  return {
    fpid: row.fpid,
    name: row.name,
    team: row.team,
    position: row.position,
    pointsStd: row.pointsStd,
    pointsHalf: row.pointsHalf,
    pointsPpr: row.pointsPpr,
    stats: slimStats(row.stats),
    isRookie,
  };
}

function hasRelevantAdp(row: { adpStd: number; adpHalf: number; adpPpr: number }) {
  return Math.min(row.adpStd, row.adpHalf, row.adpPpr) < RELEVANT_ADP_CEILING;
}

// Whether a player can pass filterRelevantPlayers (shared/
// relevantPlayers.ts) for some league: the set has to hold everyone any
// league's filter could keep, so each client still filters to its own
// league and gets exactly the rows it got from the full tables. DST always
// passes; K passes when its points are above 0 in some format, where the
// only bonus that can apply to a K is the six-point passing TD's +2 (the
// reception bonus is TE-only); everyone else needs an ADP under the ceiling
// in the league's format.
export function isDraftRelevant(
  row: Doc<"projections">,
  adp: { adpStd: number; adpHalf: number; adpPpr: number } | undefined,
): boolean {
  if (row.position === "DST") return true;
  if (row.position === "K") {
    const maxBonus = (row.stats.pass_td ?? 0) * 2;
    return Math.max(row.pointsStd, row.pointsHalf, row.pointsPpr) + maxBonus > 0;
  }
  return adp !== undefined && hasRelevantAdp(adp);
}

async function rookieFpidSet(ctx: QueryCtx | MutationCtx): Promise<Set<number>> {
  const rookies = await ctx.db
    .query("players")
    .withIndex("by_years_exp", (q) => q.eq("yearsExp", 0))
    .collect();
  return new Set(rookies.map((player) => player.fpid));
}

// Sleeper ADP for every player with a real ADP in some format - every
// draft-room consumer (filterRelevantPlayers, valueRank.ts, tiers.ts) drops
// an ADP at or past the ceiling for the league's own format, so leaving the
// rest out changes nothing they compute.
async function computeAdp(
  ctx: QueryCtx | MutationCtx,
  week: string,
): Promise<DraftRoomAdp[]> {
  const adp: DraftRoomAdp[] = [];
  for (const position of POSITIONS) {
    const rows = await ctx.db
      .query("rankings")
      .withIndex("by_position_week_fpid", (q) =>
        q.eq("position", position).eq("week", week),
      )
      .collect();
    for (const row of rows) {
      if (!hasRelevantAdp(row)) continue;
      adp.push({
        fpid: row.fpid,
        adpStd: row.adpStd,
        adpHalf: row.adpHalf,
        adpPpr: row.adpPpr,
      });
    }
  }
  return adp.sort((a, b) => a.fpid - b.fpid);
}

// The full computation behind a draftRoomPlayerSets document: the week's
// projections and rankings, once each, plus the rookies. Real players only
// (fpid > 0) - custom players have their own read, so adding one never
// rewrites this shared document.
export async function computeDraftRoomPlayerSet(
  ctx: QueryCtx | MutationCtx,
  week: string,
): Promise<{ players: DraftRoomPlayer[]; adp: DraftRoomAdp[] }> {
  const adp = await computeAdp(ctx, week);
  const adpByFpid = new Map(adp.map((row) => [row.fpid, row]));
  const rookies = await rookieFpidSet(ctx);

  const players: DraftRoomPlayer[] = [];
  for (const position of POSITIONS) {
    const rows = await ctx.db
      .query("projections")
      .withIndex("by_position_week_fpid", (q) =>
        q.eq("position", position).eq("week", week).gt("fpid", 0),
      )
      .collect();
    for (const row of rows) {
      if (!isDraftRelevant(row, adpByFpid.get(row.fpid))) continue;
      players.push(toDraftRoomPlayer(row, rookies.has(row.fpid)));
    }
  }
  players.sort((a, b) => a.fpid - b.fpid);
  return { players, adp };
}

async function getDraftRoomPlayerSet(
  ctx: QueryCtx | MutationCtx,
  week: string,
): Promise<Doc<"draftRoomPlayerSets"> | null> {
  return await ctx.db
    .query("draftRoomPlayerSets")
    .withIndex("by_week", (q) => q.eq("week", week))
    .unique();
}

// ADP alone, for draft/board.ts's tiers: the stored set's copy when there
// is one (one document instead of every rankings row), otherwise the same
// rankings read the board did before.
export async function loadDraftRoomAdp(
  ctx: QueryCtx,
  week: string,
): Promise<DraftRoomAdp[]> {
  const set = await getDraftRoomPlayerSet(ctx, week);
  return set ? set.adp : await computeAdp(ctx, week);
}

export const getDraftRoomPlayers = query({
  args: { week: v.string() },
  handler: async (ctx, args) => {
    const set = await getDraftRoomPlayerSet(ctx, args.week);
    // A week the refresh hasn't covered yet (a new deployment, or before
    // the first fetch) still works, at the old full-read cost, until it
    // has.
    if (!set) return await computeDraftRoomPlayerSet(ctx, args.week);
    return { players: set.players, adp: set.adp };
  },
});

export const getCustomDraftPlayers = query({
  args: { week: v.string() },
  handler: async (ctx, args) => {
    const players: DraftRoomPlayer[] = [];
    for (const position of POSITIONS) {
      const rows = await ctx.db
        .query("projections")
        .withIndex("by_position_week_fpid", (q) =>
          q.eq("position", position).eq("week", args.week).lt("fpid", 0),
        )
        .collect();
      // Custom players never have a Sleeper years_exp, so never a rookie
      // flag (same as getRookieFpids, which only matches yearsExp 0).
      for (const row of rows) players.push(toDraftRoomPlayer(row, false));
    }
    return players;
  },
});

// More than any real draft's pick count; keeps one call's reads bounded.
const MAX_LOOKUPS = 500;

export const getDraftRoomPlayersByFpids = query({
  args: {
    week: v.string(),
    players: v.array(v.object({ fpid: v.number(), position: positionValidator })),
  },
  handler: async (ctx, args) => {
    if (args.players.length > MAX_LOOKUPS) {
      throw new Error(`At most ${MAX_LOOKUPS} players per lookup.`);
    }
    const seen = new Set<number>();
    const players: DraftRoomPlayer[] = [];
    for (const { fpid, position } of args.players) {
      if (seen.has(fpid)) continue;
      seen.add(fpid);
      const row = await findProjection(ctx, args.week, fpid, position);
      if (!row) continue;
      const player = await ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
        .first();
      players.push(toDraftRoomPlayer(row, player?.yearsExp === 0));
    }
    return players;
  },
});

// A pick's stored position is normally the projection's own, but a
// platform's position can differ from Sleeper's (see schema.ts's
// platformPositions), so fall back to the other positions before giving up.
async function findProjection(
  ctx: QueryCtx,
  week: string,
  fpid: number,
  position: Position,
): Promise<Doc<"projections"> | null> {
  const lookup = (pos: Position) =>
    ctx.db
      .query("projections")
      .withIndex("by_position_week_fpid", (q) =>
        q.eq("position", pos).eq("week", week).eq("fpid", fpid),
      )
      .first();
  const direct = await lookup(position);
  if (direct) return direct;
  for (const other of POSITIONS) {
    if (other === position) continue;
    const row = await lookup(other);
    if (row) return row;
  }
  return null;
}

// Rebuilds one week's draftRoomPlayerSets document, and leaves it alone
// when nothing in it changed, so open draft rooms aren't sent a copy of
// what they already have. Called after each projections fetch for the
// draft week (fetchAllData.ts) and from refreshCaches.
export async function refreshDraftRoomPlayerSet(
  ctx: MutationCtx,
  week: string,
): Promise<{ written: boolean; players: number; adp: number }> {
  const computed = await computeDraftRoomPlayerSet(ctx, week);
  const existing = await getDraftRoomPlayerSet(ctx, week);
  const summary = { players: computed.players.length, adp: computed.adp.length };
  if (
    existing &&
    sameJson(existing.players, computed.players) &&
    sameJson(existing.adp, computed.adp)
  ) {
    return { written: false, ...summary };
  }
  const doc = { week, ...computed, computedAt: Date.now() };
  if (existing) {
    await ctx.db.replace(existing._id, doc);
  } else {
    await ctx.db.insert("draftRoomPlayerSets", doc);
  }
  return { written: true, ...summary };
}

export const refreshDraftRoomPlayers = internalMutation({
  args: { week: v.string() },
  handler: async (ctx, args) => await refreshDraftRoomPlayerSet(ctx, args.week),
});
