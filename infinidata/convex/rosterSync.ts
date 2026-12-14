import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { Doc } from "./_generated/dataModel";
import { isLeagueAuthorized } from "./lib/access";
import { reconcilePlatformSpend } from "./lib/faabLedger";
import { syncDropListToRoster } from "./lib/dropList";

// Shared by every provider sync (convex/sleeper/league.ts's syncLeagueRoster,
// convex/infinidraft/yahoo/league.ts's syncYahooLeagueRoster and
// convex/espn/league.ts's syncEspnLeagueRoster), which both apps'
// season-roster-sync flows ultimately trigger - both need "confirm the
// caller owns this season" (via its league) before touching its
// rosterPlayers/faabSpent, and neither check has anything provider- or
// app-specific about it. Returns the league too since syncYahooLeagueRoster
// needs league.ownerId to look up the Yahoo token (Yahoo connections are
// per-app-user, not per-season). Kept shared at the root, not under either
// app's slice, since infinidraft's own sync (convex/sleeper/draftSync.ts,
// convex/infinidraft/yahoo/league.ts) and infinileague's both depend on it.
// Admits an invited co-manager (leagueCollaborators) the same as the literal
// owner, via isLeagueAuthorized - same convention as requireSeasonOwner
// (convex/lib/access.ts).
export const requireOwnedSeasonForSync = internalQuery({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<{ season: Doc<"seasons">; league: Doc<"leagues"> }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    const season = await ctx.db.get(args.seasonId);
    if (!season) {
      throw new Error("Season not found.");
    }
    const league = await ctx.db.get(season.leagueId);
    if (!league) {
      throw new Error("League not found.");
    }
    if (!(await isLeagueAuthorized(ctx, league, userId))) {
      throw new Error("Not authorized to sync this league.");
    }
    return { season, league };
  },
});

// Shared write path for every provider sync (convex/sleeper/league.ts's
// syncLeagueRoster, convex/infinidraft/yahoo/league.ts's syncYahooLeagueRoster
// and convex/espn/league.ts's syncEspnLeagueRoster) -
// replace-all-on-sync for one team's roster. See schema.ts's rosterPlayers
// comment for why this table (and this mutation) is provider-agnostic.
export const replaceRosterForTeam = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpids: v.array(v.number()),
    // The subset of fpids in a slot that doesn't count against the roster
    // limit (IR/taxi - schema.ts's rosterPlayers.reserve).
    reserveFpids: v.optional(v.array(v.number())),
    // Absent when the provider couldn't read the balance: the stored spent is
    // left alone rather than overwritten with a guess.
    faabSpent: v.optional(v.number()),
    // Genuinely absent for a FAAB league (not just 0). Records are written
    // league-wide by writeSeasonStandings below, not here.
    waiverPosition: v.optional(v.number()),
    // The team's current name on the provider, so a manager renaming their
    // team after the initial import shows up here on the next sync. Absent
    // when the provider response didn't include one - leaves the stored
    // name alone rather than clobbering it with a placeholder.
    name: v.optional(v.string()),
    // The team's logo URL (schema.ts's seasonTeams.logoUrl). null = the
    // provider has no usable logo for this team, so clear any stored one;
    // absent = this sync didn't read logos, so leave it alone.
    logoUrl: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    for (const row of existing) {
      await ctx.db.delete(row._id);
    }
    const syncedAt = Date.now();
    const reserve = new Set(args.reserveFpids ?? []);
    for (const fpid of args.fpids) {
      await ctx.db.insert("rosterPlayers", {
        seasonId: args.seasonId,
        teamId: args.teamId,
        fpid,
        syncedAt,
        ...(reserve.has(fpid) ? { reserve: true } : {}),
      });
    }
    // Settles InfiniFaab awards the platform's new spent covers, for a
    // league that mirrors FAAB there - against the spent stored so far.
    const team = await ctx.db.get(args.teamId);
    const faabSpent =
      team && args.faabSpent !== undefined
        ? await reconcilePlatformSpend(ctx, team, args.faabSpent, syncedAt)
        : args.faabSpent;
    const teamFields = {
      ...(faabSpent !== undefined ? { faabSpent } : {}),
      ...(args.waiverPosition !== undefined
        ? { waiverPosition: args.waiverPosition }
        : {}),
      ...(args.name ? { name: args.name } : {}),
      // Patching a field to undefined removes it.
      ...(args.logoUrl !== undefined ? { logoUrl: args.logoUrl ?? undefined } : {}),
    };
    // Skipped when nothing changed: InfiniFaab syncs every 30 minutes, and
    // a write to the team re-runs every screen that reads the league's teams.
    if (!team || changedFields(team, teamFields)) {
      await ctx.db.patch(args.teamId, teamFields);
    }
    // InfiniFaab: players gone from the team leave its drop list, and its
    // winning bids are re-checked for drops (an open spot may have
    // appeared, or a listed player may be gone).
    await syncDropListToRoster(ctx, args.seasonId, args.teamId, args.fpids);
  },
});

// Every team's current-season record in one transaction (see
// convex/infinileague/season/standings.ts), so a read mid-sync never sees
// some teams with this week's result and others without it - the per-team
// roster writes above run one mutation each.
export const writeSeasonStandings = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    teams: v.array(
      v.object({
        teamId: v.id("seasonTeams"),
        wins: v.number(),
        losses: v.number(),
        ties: v.number(),
        pointsFor: v.number(),
        pointsAgainst: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    for (const { teamId, ...record } of args.teams) {
      const team = await ctx.db.get(teamId);
      if (team?.seasonId !== args.seasonId) continue;
      // Same record as stored (most syncs mid-week): no write.
      if (changedFields(team, record)) await ctx.db.patch(teamId, record);
    }
  },
});

// Companion to replaceRosterForTeam - season-level (not per-team) waiver
// settings, re-written on every sync rather than only at connect time (see
// convex/sleeper/league.ts's syncLeagueRoster for why). Provider-agnostic
// shape (just patches season fields), called by every provider sync - same
// convention as replaceRosterForTeam.
export const updateSeasonWaiverSettings = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    waiverType: v.union(v.literal("faab"), v.literal("priority")),
    faabBudget: v.optional(v.number()),
    // Sleeper-only waiver-clearing config (see schema.ts's seasons.
    // waiverDayOfWeek comment) - absent when called from a non-Sleeper
    // sync, which just leaves these fields as whatever they were.
    waiverDayOfWeek: v.optional(v.number()),
    waiverClearDays: v.optional(v.number()),
    dailyWaivers: v.optional(v.boolean()),
    dailyWaiversHour: v.optional(v.number()),
    // Sleeper-only - set when Sleeper marks the league guillotine (see
    // sleeper/league.ts's isSleeperGuillotine), absent otherwise.
    leagueType: v.optional(v.literal("guillotine")),
    // The league's image (schema.ts's seasons.logoUrl). null = the provider
    // has none, which clears a stale one; absent = this provider doesn't
    // offer one (ESPN), leaving the field as is.
    logoUrl: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const fields = {
      waiverType: args.waiverType,
      ...(args.faabBudget !== undefined ? { faabBudget: args.faabBudget } : {}),
      ...(args.waiverDayOfWeek !== undefined
        ? { waiverDayOfWeek: args.waiverDayOfWeek }
        : {}),
      ...(args.waiverClearDays !== undefined
        ? { waiverClearDays: args.waiverClearDays }
        : {}),
      ...(args.dailyWaivers !== undefined
        ? { dailyWaivers: args.dailyWaivers }
        : {}),
      ...(args.dailyWaiversHour !== undefined
        ? { dailyWaiversHour: args.dailyWaiversHour }
        : {}),
      ...(args.leagueType !== undefined ? { leagueType: args.leagueType } : {}),
      ...(args.logoUrl !== undefined ? { logoUrl: args.logoUrl ?? undefined } : {}),
    };
    // Re-sent on every sync but almost never different - and every
    // InfiniFaab screen reads the season, so an unchanged write re-runs all
    // of them.
    const season = await ctx.db.get(args.seasonId);
    if (!season || changedFields(season, fields)) {
      await ctx.db.patch(args.seasonId, fields);
    }
  },
});

// Whether patching `fields` onto `doc` would change anything (an undefined
// field means "remove it", so it's a change only if the doc has one).
// Values here are numbers, strings and booleans, so === is enough.
export function changedFields(doc: object, fields: Record<string, unknown>): boolean {
  const current = doc as Record<string, unknown>;
  return Object.entries(fields).some(([key, value]) => current[key] !== value);
}
