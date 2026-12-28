import { v } from "convex/values";
import { query, type MutationCtx, type QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { requireDraftOwner } from "../../lib/access";
import { resolveLeagueType } from "../../leagueType";
import { invalidateDraftValues } from "../../draftValues";
import { scoringConfigFromSeason } from "../../scoring";

// A dynasty league's carried-over rosters (story 477): every player a team
// already has going into this season's draft. They come from the season's
// rosterPlayers rows - what a Sleeper/Yahoo/ESPN connect or roster sync
// wrote (convex/rosterSync.ts), or what createNextSeason carried from last
// season (convex/infinidraft/draft/history.ts) for a league set up here -
// less anyone drafted in this season's draft: a roster sync after the draft
// starts brings this draft's own picks into rosterPlayers too, and those
// stay picks.
//
// Carried players aren't draft picks: they don't use a roster spot, a
// round or budget in this draft (sizing the rookie draft is story 478),
// they're just off the board. Redraft, keeper and guillotine leagues have
// no carried players, whatever rosterPlayers holds for in-season tools.

export interface CarriedPlayer {
  teamId: Id<"seasonTeams">;
  fpid: number;
  // On the taxi squad (schema.ts's rosterPlayers.taxi).
  taxi: boolean;
  // On IR or another reserve slot that isn't taxi.
  reserve: boolean;
}

// Only for a dynasty season - every other league type returns [] without
// reading anything. One indexed read of the rosters, then one point read
// per rostered player against this draft's picks (by_draft_fpid), so the
// result only changes when one of those players is drafted or undrafted,
// not on every pick.
export async function loadCarriedPlayers(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<CarriedPlayer[]> {
  if (resolveLeagueType(season) !== "dynasty") return [];
  const rows = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_season", (q) => q.eq("seasonId", season._id))
    .collect();
  if (rows.length === 0) return [];
  const draft = await ctx.db
    .query("drafts")
    .withIndex("by_season_kind", (q) => q.eq("seasonId", season._id).eq("kind", "real"))
    .first();
  const undrafted = [];
  for (const row of rows) {
    const pick = draft
      ? await ctx.db
          .query("draftPicks")
          .withIndex("by_draft_fpid", (q) => q.eq("draftId", draft._id).eq("fpid", row.fpid))
          .first()
      : null;
    if (!pick) undrafted.push(row);
  }
  return undrafted.map((row) => ({
    teamId: row.teamId,
    fpid: row.fpid,
    taxi: row.taxi === true,
    reserve: row.reserve === true && row.taxi !== true,
  }));
}

export async function loadCarriedFpids(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
): Promise<Set<number>> {
  return new Set((await loadCarriedPlayers(ctx, season)).map((p) => p.fpid));
}

// Every pick write path calls this (nominate, snake/linear pick, keeper),
// after its own already-drafted check: a player a dynasty team already has
// can't be drafted again.
export async function assertNotCarried(
  ctx: QueryCtx | MutationCtx,
  season: Doc<"seasons">,
  fpid: number,
): Promise<void> {
  if (resolveLeagueType(season) !== "dynasty") return;
  const row = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_season_fpid", (q) =>
      q.eq("seasonId", season._id).eq("fpid", fpid),
    )
    .first();
  if (row) {
    throw new Error("This player is already on a team's dynasty roster.");
  }
}

// The real draft's cached values leave carried players out of the pool
// and follow the dynasty pull (draftValues.ts's computeDraftValues), so
// they're cleared whenever a dynasty roster, the league type or the pull
// changes - and rebuilt right after, in their own transaction, so open
// draft rooms don't each recompute the board until the daily refresh.
export async function invalidateSeasonDraftValues(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<void> {
  const draft = await ctx.db
    .query("drafts")
    .withIndex("by_season_kind", (q) =>
      q.eq("seasonId", seasonId).eq("kind", "real"),
    )
    .first();
  const season = await ctx.db.get(seasonId);
  if (!draft || !season) return;
  await invalidateDraftValues(ctx, draft._id);
  await ctx.scheduler.runAfter(0, internal.draftValues.refreshDraftValues, {
    draftId: draft._id,
    // The pre-season week, the only one the draft room reads (see
    // fetchAllData.ts's refreshCachedComputations).
    week: "0",
    scoringConfig: scoringConfigFromSeason(season),
  });
}

// The My Team and League tabs' view of every team's carried roster, named
// (dynasty rosters run deep, past the draft room's player set). Empty for
// any league that isn't dynasty, without reading anything more. Only those
// two tabs subscribe, so the draft board's own load reads none of this.
export const listCarriedPlayers = query({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<
    (CarriedPlayer & { name: string; position: Doc<"players">["position"]; team: string | null })[]
  > => {
    const { season } = await requireDraftOwner(ctx, args.seasonId);
    const carried = await loadCarriedPlayers(ctx, season);
    const named = [];
    for (const player of carried) {
      const row = await ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", player.fpid))
        .first();
      if (!row) continue;
      named.push({ ...player, name: row.name, position: row.position, team: row.team ?? null });
    }
    return named;
  },
});

// The roster each team ends a season with, for carrying a dynasty league
// forward. A provider-linked league's synced rosters already hold its draft
// picks and every move since, so they stand alone when there are any. A
// league set up here holds the roster it carried in plus this season's
// picks, keepers included. Taxi and IR flags only come from rosterPlayers.
export function endOfSeasonRosters(
  rosterRows: Pick<Doc<"rosterPlayers">, "teamId" | "fpid" | "reserve" | "taxi">[],
  picks: Pick<Doc<"draftPicks">, "teamId" | "fpid">[],
  providerLinked: boolean,
): Map<Id<"seasonTeams">, { fpid: number; reserve: boolean; taxi: boolean }[]> {
  const byTeam = new Map<
    Id<"seasonTeams">,
    { fpid: number; reserve: boolean; taxi: boolean }[]
  >();
  const add = (teamId: Id<"seasonTeams">, fpid: number, reserve: boolean, taxi: boolean) => {
    const list = byTeam.get(teamId) ?? [];
    if (list.some((p) => p.fpid === fpid)) return;
    list.push({ fpid, reserve, taxi });
    byTeam.set(teamId, list);
  };
  for (const row of rosterRows) {
    add(row.teamId, row.fpid, row.reserve === true, row.taxi === true);
  }
  if (!providerLinked || rosterRows.length === 0) {
    for (const pick of picks) add(pick.teamId, pick.fpid, false, false);
  }
  return byTeam;
}

// createNextSeason's roster carry-over for a dynasty league (story 477):
// every team keeps last season's roster in the new season, matched to its
// new team by the old team's id. One read of the old rosters (or old
// picks), then the inserts, all in the caller's transaction - a dynasty
// roster is ~25-30 players, so even 14 teams stay far under Convex's
// per-transaction write limit.
export async function carryDynastyRosters(
  ctx: MutationCtx,
  args: {
    source: Doc<"seasons">;
    sourceDraftId: Id<"drafts">;
    newSeasonId: Id<"seasons">;
    newTeamIdByOldId: Map<Id<"seasonTeams">, Id<"seasonTeams">>;
    now: number;
  },
): Promise<number> {
  if (resolveLeagueType(args.source) !== "dynasty") return 0;
  const rosterRows = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_season", (q) => q.eq("seasonId", args.source._id))
    .collect();
  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", args.sourceDraftId))
    .collect();
  const providerLinked = Boolean(
    args.source.sleeperLeagueId || args.source.yahooLeagueKey || args.source.espnLeagueId,
  );
  let carried = 0;
  for (const [oldTeamId, players] of endOfSeasonRosters(rosterRows, picks, providerLinked)) {
    const teamId = args.newTeamIdByOldId.get(oldTeamId);
    if (!teamId) continue;
    for (const player of players) {
      await ctx.db.insert("rosterPlayers", {
        seasonId: args.newSeasonId,
        teamId,
        fpid: player.fpid,
        syncedAt: args.now,
        ...(player.reserve || player.taxi ? { reserve: true } : {}),
        ...(player.taxi ? { taxi: true } : {}),
      });
      carried++;
    }
  }
  return carried;
}

// Just the carried fpids, for the draft room's player search to skip them:
// one indexed read for a dynasty league, none for any other.
export const listCarriedFpids = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<number[]> => {
    const { season } = await requireDraftOwner(ctx, args.seasonId);
    return [...(await loadCarriedFpids(ctx, season))];
  },
});
