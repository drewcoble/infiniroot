import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import { internalQuery, query } from "../../_generated/server";
import { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner } from "../../lib/access";

// Team-scoped counterpart to convex/rosterSync.ts's
// requireOwnedSeasonForSync - for this file's own getTeamRosterForWeek
// (convex/infinileague/season/teamRoster.ts), which only has a teamId (not
// a seasonId) and, being an action, can't call the QueryCtx/MutationCtx-
// typed requireSeasonOwner directly either.
export const requireOwnedTeamForRead = internalQuery({
  args: { teamId: v.id("seasonTeams") },
  handler: async (
    ctx,
    args,
  ): Promise<{ team: Doc<"seasonTeams">; season: Doc<"seasons">; league: Doc<"leagues"> }> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    const team = await ctx.db.get(args.teamId);
    if (!team) {
      throw new Error("Team not found.");
    }
    const season = await ctx.db.get(team.seasonId);
    if (!season) {
      throw new Error("Season not found.");
    }
    const league = await ctx.db.get(season.leagueId);
    if (!league) {
      throw new Error("League not found.");
    }
    if (league.ownerId !== userId) {
      throw new Error("Not authorized to view this team.");
    }
    return { team, season, league };
  },
});

// Fallback data source for convex/infinileague/season/teamRoster.ts's
// getTeamRosterForWeek, when a team isn't Sleeper-linked (no per-week
// matchup data available at all) - the current synced roster.
export const listRosterFpidsForTeam = internalQuery({
  args: { teamId: v.id("seasonTeams") },
  handler: async (ctx, args): Promise<number[]> => {
    const rows = await ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    return rows.map((row) => row.fpid);
  },
});

// "When did each team's roster last get refreshed from its linked
// provider" - infinileague reads this to decide whether a league's roster
// data is stale enough to warrant an automatic re-sync (see
// convex/sleeper/league.ts's syncLeagueRoster) and to show a "Last synced"
// readout. Reads rosterSyncs (one row per team, stamped by every
// replaceRosterForTeam in convex/rosterSync.ts), not rosterPlayers: since
// story 145 a sync leaves unchanged roster rows alone, so their syncedAt
// no longer says when the team last synced.
//
// Seasons that haven't synced since rosterSyncs existed fall back to the
// old read (each team's newest rosterPlayers.syncedAt, which back then
// every sync rewrote) until their next sync writes rosterSyncs rows.
export const getRosterSyncStatus = query({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ teamId: Id<"seasonTeams">; syncedAt: number }>> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const syncs = await ctx.db
      .query("rosterSyncs")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    if (syncs.length > 0) {
      return syncs.map((row) => ({ teamId: row.teamId, syncedAt: row.syncedAt }));
    }
    const rows = await ctx.db
      .query("rosterPlayers")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    const byTeam = new Map<Id<"seasonTeams">, number>();
    for (const row of rows) {
      const existing = byTeam.get(row.teamId);
      if (existing === undefined || row.syncedAt > existing) {
        byTeam.set(row.teamId, row.syncedAt);
      }
    }
    return Array.from(byTeam, ([teamId, syncedAt]) => ({ teamId, syncedAt }));
  },
});
