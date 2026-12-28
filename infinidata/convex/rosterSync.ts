import { v, type ObjectType } from "convex/values";
import { getCurrentUserId } from "./lib/currentUser";
import { internalMutation, internalQuery, MutationCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { isLeagueAuthorized } from "./lib/access";
import { reconcilePlatformSpend } from "./lib/faabLedger";
import { syncDropListToRoster } from "./lib/dropList";
import { invalidateSeasonDraftValues } from "./infinidraft/draft/carried";
import { resolveLeagueType } from "./leagueType";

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
    const userId = await getCurrentUserId(ctx);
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
// and convex/espn/league.ts's syncEspnLeagueRoster) - brings one team's
// stored roster in line with the provider's. See schema.ts's rosterPlayers
// comment for why this table (and this mutation) is provider-agnostic.
// Writes only what changed (story 145): a sync where nobody moved writes no
// rosterPlayers row, just the team's rosterSyncs time.
const replaceRosterArgs = {
  seasonId: v.id("seasons"),
  teamId: v.id("seasonTeams"),
  fpids: v.array(v.number()),
  // The subset of fpids in a slot that doesn't count against the roster
  // limit (IR/taxi - schema.ts's rosterPlayers.reserve).
  reserveFpids: v.optional(v.array(v.number())),
  // The subset of reserveFpids on the taxi squad rather than IR (schema.ts's
  // rosterPlayers.taxi). Sleeper only.
  taxiFpids: v.optional(v.array(v.number())),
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
};

export const replaceRosterForTeam = internalMutation({
  args: replaceRosterArgs,
  handler: (ctx, args) => replaceRosterForTeamHandler(ctx, args),
});

// replaceRosterForTeam's body, exported so tests can run it inside one
// transaction and read what it wrote (ctx.meta.getTransactionMetrics).
export async function replaceRosterForTeamHandler(
  ctx: MutationCtx,
  args: ObjectType<typeof replaceRosterArgs>,
): Promise<void> {
  const syncedAt = Date.now();
  const changed = await syncRosterRows(ctx, args, syncedAt);
  // A dynasty league's rosters are its carried-over players, which the
  // draft's cached values leave out (story 477).
  if (changed.inserted + changed.deleted > 0) {
    const season = await ctx.db.get(args.seasonId);
    if (season && resolveLeagueType(season) === "dynasty") {
      await invalidateSeasonDraftValues(ctx, args.seasonId);
    }
  }
  await recordRosterSync(ctx, args.seasonId, args.teamId, syncedAt);
  // Settles InfiniFaab awards the platform's new spent covers, for a
  // league that mirrors FAAB there - against the spent stored so far.
  const team = await ctx.db.get(args.teamId);
  const faabSpent =
    team && args.faabSpent !== undefined
      ? await reconcilePlatformSpend(
          ctx,
          team,
          args.faabSpent,
          syncedAt,
          new Set([...args.fpids, ...(args.reserveFpids ?? [])]),
        )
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
}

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
    // Sleeper-only - set when Sleeper marks the league guillotine or
    // dynasty (see sleeper/league.ts's sleeperLeagueType), absent otherwise,
    // so a sync never turns a league back into redraft.
    leagueType: v.optional(v.union(v.literal("guillotine"), v.literal("dynasty"))),
    // Sleeper-only taxi squad size (schema.ts's seasons.taxiSlots).
    taxiSlots: v.optional(v.number()),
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
      ...(args.taxiSlots !== undefined ? { taxiSlots: args.taxiSlots } : {}),
      ...(args.logoUrl !== undefined ? { logoUrl: args.logoUrl ?? undefined } : {}),
    };
    // Re-sent on every sync but almost never different - and every
    // InfiniFaab screen reads the season, so an unchanged write re-runs all
    // of them.
    const season = await ctx.db.get(args.seasonId);
    if (!season || changedFields(season, fields)) {
      await ctx.db.patch(args.seasonId, fields);
    }
    // Turning dynasty brings its rosters off the draft board (story 477).
    if (
      season &&
      args.leagueType === "dynasty" &&
      resolveLeagueType(season) !== "dynasty"
    ) {
      await invalidateSeasonDraftValues(ctx, args.seasonId);
    }
  },
});

// Diffs one team's stored rosterPlayers rows against the provider's
// current roster: deletes players gone from the team, inserts new ones,
// patches a row whose reserve flag moved, and leaves the rest untouched
// (an unchanged row keeps its _id and syncedAt). One read of the team's
// rows by index, and at most one write per player that changed - a full
// roster is ~20 rows, far under Convex's per-transaction limits.
export async function syncRosterRows(
  ctx: MutationCtx,
  args: {
    seasonId: Id<"seasons">;
    teamId: Id<"seasonTeams">;
    fpids: number[];
    reserveFpids?: number[];
    taxiFpids?: number[];
  },
  now: number,
): Promise<{ inserted: number; patched: number; deleted: number }> {
  const existing = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
    .collect();
  const reserve = new Set(args.reserveFpids ?? []);
  // A taxi player is always reserve too (schema.ts's rosterPlayers.taxi).
  const taxi = new Set((args.taxiFpids ?? []).filter((fpid) => reserve.has(fpid)));
  // A provider listing a player twice still gets one row, as the team
  // only has him once.
  const wanted = new Set(args.fpids);
  const counts = { inserted: 0, patched: 0, deleted: 0 };

  const kept = new Set<number>();
  for (const row of existing) {
    // Gone from the team, a stray duplicate, or (defensively) a row filed
    // under another season - none of these belong.
    if (!wanted.has(row.fpid) || kept.has(row.fpid) || row.seasonId !== args.seasonId) {
      await ctx.db.delete(row._id);
      counts.deleted++;
      continue;
    }
    kept.add(row.fpid);
    if (
      (row.reserve === true) !== reserve.has(row.fpid) ||
      (row.taxi === true) !== taxi.has(row.fpid)
    ) {
      // Patching a field to undefined removes it - same "absent means an
      // active spot" shape the insert below writes.
      await ctx.db.patch(row._id, {
        reserve: reserve.has(row.fpid) ? true : undefined,
        taxi: taxi.has(row.fpid) ? true : undefined,
        syncedAt: now,
      });
      counts.patched++;
    }
  }

  for (const fpid of wanted) {
    if (kept.has(fpid)) continue;
    await ctx.db.insert("rosterPlayers", {
      seasonId: args.seasonId,
      teamId: args.teamId,
      fpid,
      syncedAt: now,
      ...(reserve.has(fpid) ? { reserve: true } : {}),
      ...(taxi.has(fpid) ? { taxi: true } : {}),
    });
    counts.inserted++;
  }
  return counts;
}

// Stamps the team's last roster sync (schema.ts's rosterSyncs), the time
// infinileague's getRosterSyncStatus reads - written on every sync, even
// one that changed no player, so the roster never looks stale.
async function recordRosterSync(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  syncedAt: number,
): Promise<void> {
  const rows = await ctx.db
    .query("rosterSyncs")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect();
  const [row, ...extras] = rows;
  for (const extra of extras) await ctx.db.delete(extra._id);
  if (row) {
    await ctx.db.patch(row._id, { seasonId, syncedAt });
  } else {
    await ctx.db.insert("rosterSyncs", { seasonId, teamId, syncedAt });
  }
}

// Removes a team's stored roster and its sync time - for the cascades that
// delete a team (convex/leagues.ts's deleteOneSeason, convex/infinidraft/
// draft/teams.ts's team delete).
export async function deleteTeamRosterData(
  ctx: MutationCtx,
  teamId: Id<"seasonTeams">,
): Promise<void> {
  for (const row of await ctx.db
    .query("rosterPlayers")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect()) {
    await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db
    .query("rosterSyncs")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect()) {
    await ctx.db.delete(row._id);
  }
}

// Whether patching `fields` onto `doc` would change anything (an undefined
// field means "remove it", so it's a change only if the doc has one).
// Values here are numbers, strings and booleans, so === is enough.
export function changedFields(doc: object, fields: Record<string, unknown>): boolean {
  const current = doc as Record<string, unknown>;
  return Object.entries(fields).some(([key, value]) => current[key] !== value);
}
