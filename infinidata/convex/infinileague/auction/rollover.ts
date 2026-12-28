import { v } from "convex/values";
import { action, internalMutation, type ActionCtx, type MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { leagueTypeValidator, type LeagueType } from "../../leagueType";
import { resolveDraftType } from "../../draftType";
import { scoringConfigFromSeason } from "../../scoring";
import { refreshDraftValuesForLeague } from "../../draftValues";
import { ensureValueGapsCached } from "../../valueGaps";
import { insertSeasonTeams } from "../../lib/seasonTeams";
import { isLaterSeason, matchTeamsByManager } from "../../lib/seasonRollover";
import { withYahooToken } from "../../infinidraft/yahoo/oauth";
import {
  fetchYahooLeagueSettings,
  fetchYahooLeaguesForLogin,
  fetchYahooTeamsForLeague,
  priorLeagueKeyFromRenew,
} from "../../infinidraft/yahoo/league";
import { mapYahooWaiverType } from "../../infinidraft/yahoo/leagueSettingsMapping";
import { clearSeasonJobHealth } from "./jobHealth";

// Season rollover (story 114): starts a league's next season in InfiniFaab
// once its platform has renewed the league for the new year.
//
// What carries over, and what doesn't:
// - A new seasons row for the new year, linked to the platform's NEW league
//   (Yahoo mints a new league key every season; the new league's `renew`
//   field names the old one, which is how the link is checked). League
//   format (roster, scoring, cap, keepers) is copied from last season, the
//   same as infinidraft's createNextSeason - a later Yahoo draft sync
//   refreshes it if the league changed.
// - New seasonTeams from the platform's new teams. A team still run by
//   every person who ran it last season (same Yahoo manager accounts; an
//   added co-manager is fine - see lib/seasonRollover.ts's
//   matchTeamsByManager) carries its claims
//   (leagueTeamMembers) and its open invite link. Any other team starts
//   unclaimed, and the commissioner invites it as usual.
// - The FAAB ledger starts fresh on its own: every ledger row is per season,
//   and nothing is copied. Waiver order is reseeded when the auction is
//   turned on (waiverOrder.ts).
// - The auction settings are copied with the auction OFF. The commissioner
//   turns it on when setup is done (setAuctionEnabled - the setup flow,
//   story 88, should call it as its last step).
// - Last season is left as it was: its cycles, bids, ledger and results stay
//   readable. Only its auction is switched off, so its jobs stop syncing a
//   league that's over; a cycle that was still open closes on schedule.
//
// Yahoo only for now - Sleeper and ESPN rollover is a follow-up.

const DRAFT_PREP_WEEK = "0";

export interface RolloverTeamPlan {
  yahooTeamKey: string;
  name: string;
  managerName: string;
  isSelf: boolean;
  // Last season's team run by the same people, if any.
  carriedFromTeamId?: Id<"seasonTeams">;
  carriedFromTeamName?: string;
}

export interface RolloverPlan {
  year: string;
  yahooLeagueKey: string;
  leagueName: string;
  leagueType: LeagueType;
  waiverType: "faab" | "priority";
  logoUrl?: string;
  teams: RolloverTeamPlan[];
}

// Reads both seasons' leagues from Yahoo (with the league owner's Yahoo
// connection - the same one InfiniFaab's syncs use, so the owner has to be
// in the new league too) and works out the new season. With no
// yahooLeagueKey, looks through the owner's current Yahoo leagues for the
// one that renews last season's.
async function buildYahooRolloverPlan(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
  requestedLeagueKey: string | undefined,
): Promise<RolloverPlan> {
  const oldLeagueKey = season.yahooLeagueKey;
  if (!oldLeagueKey) {
    throw new Error(
      "Only Yahoo leagues can start a new season here for now. " +
        "Sleeper and ESPN leagues are coming later.",
    );
  }
  const oldTeams: Doc<"seasonTeams">[] = await ctx.runQuery(
    internal.seasonTeams.listSeasonTeamsInternal,
    { seasonId: season._id },
  );

  return await withYahooToken(ctx, league.ownerId, async (accessToken) => {
    const renews = (renew: string | undefined) =>
      renew !== undefined && priorLeagueKeyFromRenew(renew) === oldLeagueKey;

    let newLeagueKey: string | undefined;
    let settings: Awaited<ReturnType<typeof fetchYahooLeagueSettings>> | undefined;
    if (requestedLeagueKey !== undefined) {
      if (requestedLeagueKey === oldLeagueKey) {
        throw new Error("That's last season's Yahoo league. Pick the renewed league for the new season.");
      }
      settings = await fetchYahooLeagueSettings(accessToken, requestedLeagueKey);
      if (!renews(settings.renew)) {
        throw new Error(
          `That Yahoo league doesn't renew ${league.name}'s ${season.year} league. ` +
            "Pick the league Yahoo renewed for the new season.",
        );
      }
      newLeagueKey = requestedLeagueKey;
    } else {
      const candidates = await fetchYahooLeaguesForLogin(accessToken);
      for (const candidate of candidates) {
        if (candidate.leagueKey === oldLeagueKey) continue;
        const candidateSettings = await fetchYahooLeagueSettings(accessToken, candidate.leagueKey);
        if (renews(candidateSettings.renew)) {
          newLeagueKey = candidate.leagueKey;
          settings = candidateSettings;
          break;
        }
      }
      if (newLeagueKey === undefined || settings === undefined) {
        throw new Error(
          `Couldn't find a Yahoo league that renews ${league.name}'s ${season.year} league. ` +
            "Renew the league on Yahoo first.",
        );
      }
    }
    if (!isLaterSeason(settings.season, season.year)) {
      throw new Error(
        `The renewed Yahoo league is for ${settings.season}, which isn't after ${season.year}.`,
      );
    }

    const [newYahooTeams, oldYahooTeams] = await Promise.all([
      fetchYahooTeamsForLeague(accessToken, newLeagueKey),
      fetchYahooTeamsForLeague(accessToken, oldLeagueKey),
    ]);
    if (newYahooTeams.length === 0) {
      throw new Error("Yahoo didn't return any teams for the renewed league. Try again in a minute.");
    }
    const carried = matchTeamsByManager(
      oldYahooTeams.map((t) => ({ teamKey: t.teamKey, managerIds: t.managerGuids })),
      newYahooTeams.map((t) => ({ teamKey: t.teamKey, managerIds: t.managerGuids })),
    );
    const oldTeamByKey = new Map(
      oldTeams.flatMap((t) => (t.yahooTeamKey ? [[t.yahooTeamKey, t] as const] : [])),
    );

    const teams: RolloverTeamPlan[] = newYahooTeams.map((team) => {
      const oldKey = carried.get(team.teamKey);
      const oldTeam = oldKey !== undefined ? oldTeamByKey.get(oldKey) : undefined;
      return {
        yahooTeamKey: team.teamKey,
        name: team.teamName,
        managerName: team.managerName,
        isSelf: team.isCurrentUser,
        ...(oldTeam ? { carriedFromTeamId: oldTeam._id, carriedFromTeamName: oldTeam.name } : {}),
      };
    });
    // Exactly one team is the owner's own (seasonTeams.isSelf). Yahoo marks
    // it for the owner's connection; failing that, the team carried from
    // last season's own team, else the first.
    if (!teams.some((t) => t.isSelf)) {
      const oldSelfId = oldTeams.find((t) => t.isSelf)?._id;
      const fallback = teams.find((t) => t.carriedFromTeamId === oldSelfId) ?? teams[0];
      if (fallback) fallback.isSelf = true;
    } else {
      let seen = false;
      for (const team of teams) {
        if (team.isSelf && seen) team.isSelf = false;
        if (team.isSelf) seen = true;
      }
    }

    return {
      year: settings.season,
      yahooLeagueKey: newLeagueKey,
      leagueName: settings.name,
      // Yahoo flags guillotine but not dynasty, so a dynasty league stays
      // dynasty (story 477).
      leagueType: settings.isGuillotine
        ? "guillotine"
        : season.leagueType === "dynasty"
          ? "dynasty"
          : "redraft",
      waiverType: mapYahooWaiverType(settings.raw),
      ...(settings.logoUrl ? { logoUrl: settings.logoUrl } : {}),
      teams,
    };
  });
}

async function loadOwnedSeason(ctx: ActionCtx, seasonId: Id<"seasons">) {
  const { season, league }: { season: Doc<"seasons">; league: Doc<"leagues"> } =
    await ctx.runQuery(internal.rosterSync.requireOwnedSeasonForSync, { seasonId });
  return { season, league };
}

// What starting the next season would do, without changing anything: the
// renewed league, and which teams carry over. For the commissioner setup
// flow (story 88) to show before calling startNextSeason. Commissioner only.
export const previewNextSeason = action({
  args: { seasonId: v.id("seasons"), yahooLeagueKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<RolloverPlan> => {
    const { season, league } = await loadOwnedSeason(ctx, args.seasonId);
    return await buildYahooRolloverPlan(ctx, season, league, args.yahooLeagueKey);
  },
});

// Starts the next season from last season (seasonId). Commissioner only.
// Reads the platform again rather than trusting a preview the client sends
// back, so the link and the carried teams are always the platform's.
// Returns the new season's id.
export const startNextSeason = action({
  args: { seasonId: v.id("seasons"), yahooLeagueKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<Id<"seasons">> => {
    const { season, league } = await loadOwnedSeason(ctx, args.seasonId);
    const plan = await buildYahooRolloverPlan(ctx, season, league, args.yahooLeagueKey);
    return await ctx.runMutation(internal.infinileague.auction.rollover.applySeasonRollover, {
      sourceSeasonId: season._id,
      year: plan.year,
      yahooLeagueKey: plan.yahooLeagueKey,
      leagueType: plan.leagueType,
      waiverType: plan.waiverType,
      ...(plan.logoUrl ? { logoUrl: plan.logoUrl } : {}),
      teams: plan.teams.map((team) => ({
        yahooTeamKey: team.yahooTeamKey,
        name: team.name,
        isSelf: team.isSelf,
        ...(team.carriedFromTeamId ? { carriedFromTeamId: team.carriedFromTeamId } : {}),
      })),
    });
  },
});

// The rollover's one write: every row it adds goes in together, so a failure
// leaves nothing half made. Bounded by the league's team count (each team
// adds one seasonTeams row, its members and at most one invite), so it
// needs no batching. Throws if the league already has a season for `year`,
// so a retry or double click can't make two.
export const applySeasonRollover = internalMutation({
  args: {
    sourceSeasonId: v.id("seasons"),
    year: v.string(),
    yahooLeagueKey: v.string(),
    leagueType: leagueTypeValidator,
    waiverType: v.union(v.literal("faab"), v.literal("priority")),
    logoUrl: v.optional(v.string()),
    teams: v.array(
      v.object({
        yahooTeamKey: v.string(),
        name: v.string(),
        isSelf: v.boolean(),
        carriedFromTeamId: v.optional(v.id("seasonTeams")),
      }),
    ),
  },
  handler: async (ctx, args): Promise<Id<"seasons">> => {
    const source = await ctx.db.get(args.sourceSeasonId);
    if (!source) throw new Error("Season not found.");
    const league = await ctx.db.get(source.leagueId);
    if (!league) throw new Error("League not found.");
    if (!isLaterSeason(args.year, source.year)) {
      throw new Error(`The new season (${args.year}) has to come after ${source.year}.`);
    }
    const existingYear = await ctx.db
      .query("seasons")
      .withIndex("by_league_year", (q) => q.eq("leagueId", league._id).eq("year", args.year))
      .first();
    if (existingYear) {
      throw new Error(`This league already has a ${args.year} season.`);
    }
    const selfTeams = args.teams.filter((t) => t.isSelf);
    const self = selfTeams.length === 1 ? selfTeams[0] : undefined;
    if (!self) {
      throw new Error("The new season needs its teams, with exactly one marked as the owner's.");
    }
    const sourceTeamIds = new Set(
      (
        await ctx.db
          .query("seasonTeams")
          .withIndex("by_season", (q) => q.eq("seasonId", source._id))
          .collect()
      ).map((t) => t._id),
    );
    const carriedIds = args.teams.flatMap((t) => (t.carriedFromTeamId ? [t.carriedFromTeamId] : []));
    if (
      carriedIds.some((id) => !sourceTeamIds.has(id)) ||
      new Set(carriedIds).size !== carriedIds.length
    ) {
      throw new Error("A carried team doesn't belong to last season.");
    }

    const now = Date.now();
    const seasonId = await insertNextSeasonRow(
      ctx,
      source,
      { ...args, teamCount: args.teams.length },
      now,
    );
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: league.name,
      status: "pre_draft",
      createdAt: now,
    });

    const opponents = args.teams.filter((t) => !t.isSelf);
    await insertSeasonTeams(ctx, {
      seasonId,
      draftId,
      draftType: resolveDraftType(source),
      selfName: self.name,
      opponentNames: opponents.map((t) => t.name),
      selfYahooTeamKey: self.yahooTeamKey,
      opponentYahooTeamKeys: opponents.map((t) => t.yahooTeamKey),
    });

    const newTeams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
      .collect();
    const newTeamIdByKey = new Map(newTeams.map((t) => [t.yahooTeamKey, t._id]));
    for (const team of args.teams) {
      const newTeamId = newTeamIdByKey.get(team.yahooTeamKey);
      if (!team.carriedFromTeamId || !newTeamId) continue;
      await carryTeamAccess(ctx, team.carriedFromTeamId, seasonId, newTeamId, now);
    }

    await carryAuctionSettings(ctx, source._id, seasonId);

    // The new season's draft values, after this write - the same caches
    // infinidraft's createNextSeason fills, kept out of this transaction.
    await ctx.scheduler.runAfter(0, internal.infinileague.auction.rollover.seedNewSeasonCaches, {
      seasonId,
      draftId,
    });
    return seasonId;
  },
});

async function insertNextSeasonRow(
  ctx: MutationCtx,
  source: Doc<"seasons">,
  args: {
    year: string;
    yahooLeagueKey: string;
    leagueType: LeagueType;
    waiverType: "faab" | "priority";
    logoUrl?: string;
    teamCount: number;
  },
  now: number,
): Promise<Id<"seasons">> {
  return await ctx.db.insert("seasons", {
    leagueId: source.leagueId,
    year: args.year,
    teamCount: args.teamCount,
    salaryCap: source.salaryCap,
    scoring: source.scoring,
    rosterSlots: source.rosterSlots,
    flexPositions: source.flexPositions,
    superflexPositions: source.superflexPositions,
    yahooLeagueKey: args.yahooLeagueKey,
    leagueType: args.leagueType,
    waiverType: args.waiverType,
    createdAt: now,
    ...(args.logoUrl ? { logoUrl: args.logoUrl } : {}),
    ...(source.teScoring !== undefined ? { teScoring: source.teScoring } : {}),
    ...(source.sixPointPassTds !== undefined ? { sixPointPassTds: source.sixPointPassTds } : {}),
    ...(source.draftType !== undefined ? { draftType: source.draftType } : {}),
    ...(source.faabBudget !== undefined ? { faabBudget: source.faabBudget } : {}),
    ...(source.useKeepers !== undefined ? { useKeepers: source.useKeepers } : {}),
    // Keeper formulas carry over; each tier's players are picked fresh
    // every season (same as createNextSeason).
    ...(source.keeperRules
      ? {
          keeperRules: {
            ...source.keeperRules,
            tiers: source.keeperRules.tiers.map((tier) => ({ ...tier, fpids: [] })),
          },
        }
      : {}),
  });
}

// Copies last season's claims on one team to its new-season team, and moves
// its open invite link over: the link people already have now joins the
// new team. The old invite is marked revoked (its link can only point at
// one team), which changes nothing else about last season.
async function carryTeamAccess(
  ctx: MutationCtx,
  oldTeamId: Id<"seasonTeams">,
  seasonId: Id<"seasons">,
  newTeamId: Id<"seasonTeams">,
  now: number,
): Promise<void> {
  const members = await ctx.db
    .query("leagueTeamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", oldTeamId))
    .collect();
  for (const member of members) {
    await ctx.db.insert("leagueTeamMembers", {
      seasonId,
      teamId: newTeamId,
      userId: member.userId,
      joinedAt: now,
    });
  }

  const invites = await ctx.db
    .query("leagueTeamInvites")
    .withIndex("by_team", (q) => q.eq("teamId", oldTeamId))
    .collect();
  const active = invites.find((invite) => invite.revokedAt === undefined);
  if (active) {
    await ctx.db.patch(active._id, { revokedAt: now });
    await ctx.db.insert("leagueTeamInvites", {
      seasonId,
      teamId: newTeamId,
      token: active.token,
      createdByUserId: active.createdByUserId,
      createdAt: now,
    });
  }
}

// The new season gets last season's auction settings with the auction off.
// Last season's auction is switched off too (its league is over). A season
// that never had a settings row gets none, so the usual defaults apply.
async function carryAuctionSettings(
  ctx: MutationCtx,
  oldSeasonId: Id<"seasons">,
  newSeasonId: Id<"seasons">,
): Promise<void> {
  const old = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", oldSeasonId))
    .unique();
  if (!old) return;
  await ctx.db.insert("faAuctionSettings", {
    seasonId: newSeasonId,
    enabled: false,
    closeWeekday: old.closeWeekday,
    closeHour: old.closeHour,
    closeMinute: old.closeMinute,
    timeZone: old.timeZone,
    minIncrement: old.minIncrement,
    startingBid: old.startingBid,
    antiSnipeMinutes: old.antiSnipeMinutes,
    ...(old.dropDelayDays !== undefined ? { dropDelayDays: old.dropDelayDays } : {}),
    ...(old.faabMode !== undefined ? { faabMode: old.faabMode } : {}),
    // Story 120: the eliminated-teams rule carries; the season calendar's
    // dates, the pause and last season's out teams don't.
    ...(old.eliminatedTeamsCanBid !== undefined
      ? { eliminatedTeamsCanBid: old.eliminatedTeamsCanBid }
      : {}),
  });
  if (old.enabled) {
    await ctx.db.patch(old._id, { enabled: false });
    // The same cleanup as turning the auction off in Settings (story 264):
    // no job runs for last season now, so a failing row would never clear.
    await clearSeasonJobHealth(ctx, oldSeasonId);
  }
}

export const seedNewSeasonCaches = internalMutation({
  args: { seasonId: v.id("seasons"), draftId: v.id("drafts") },
  handler: async (ctx, args): Promise<void> => {
    const season = await ctx.db.get(args.seasonId);
    if (!season) return;
    const scoringConfig = scoringConfigFromSeason(season);
    await refreshDraftValuesForLeague(ctx, {
      draftId: args.draftId,
      week: DRAFT_PREP_WEEK,
      scoringConfig,
    });
    await ensureValueGapsCached(ctx, {
      week: DRAFT_PREP_WEEK,
      scoringConfig,
      lastSeason: String(Number(season.year) - 1),
    });
  },
});
