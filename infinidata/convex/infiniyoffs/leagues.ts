import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireSeasonOwner, requireSeasonViewer } from "../lib/access";
import { resolveLeagueType } from "../leagueType";

export interface YoffsSeason {
  _id: Id<"seasons">;
  leagueId: Id<"leagues">;
  year: string;
  name: string;
  // The league's image on its platform - absent shows its initials.
  logoUrl?: string;
  teamCount: number;
  scoring: Doc<"seasons">["scoring"];
  provider: "sleeper" | "yahoo" | "espn";
  isCommissioner: boolean;
  // Put on infiniyoffs by its commissioner (see inYoffs below) - the home
  // screen lists these, and offers the commissioner's others to connect.
  inYoffs: boolean;
  // On infiniyoffs but its setup flow isn't finished - members don't see
  // it yet, and the commissioner is sent back to setup.
  needsSetup: boolean;
}

// The commissioner's say, else on if it has custom rules or anyone joined
// through its league link. Setting up: put on infiniyoffs, no rules saved
// and setup not finished.
async function yoffsState(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  joinedHere: boolean,
): Promise<{ inYoffs: boolean; needsSetup: boolean }> {
  const settings = await ctx.db
    .query("playoffSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  return {
    inYoffs: settings?.inYoffs ?? (joinedHere || settings?.format !== undefined),
    needsSetup:
      settings?.inYoffs === true &&
      settings.format === undefined &&
      settings.setupCompletedAt === undefined,
  };
}

function provider(season: Doc<"seasons">): YoffsSeason["provider"] | null {
  if (season.sleeperLeagueId !== undefined) return "sleeper";
  if (season.yahooLeagueKey !== undefined) return "yahoo";
  if (season.espnLeagueId !== undefined) return "espn";
  return null;
}

function toYoffsSeason(
  season: Doc<"seasons">,
  league: Doc<"leagues">,
  isCommissioner: boolean,
  state: { inYoffs: boolean; needsSetup: boolean },
): YoffsSeason | null {
  const linked = provider(season);
  if (linked === null) return null;
  return {
    _id: season._id,
    leagueId: league._id,
    year: season.year,
    name: league.name,
    ...(season.logoUrl ? { logoUrl: season.logoUrl } : {}),
    teamCount: season.teamCount,
    scoring: season.scoring,
    provider: linked,
    isCommissioner,
    ...state,
  };
}

async function leagueSeasons(ctx: QueryCtx, leagueId: Id<"leagues">) {
  return await ctx.db
    .query("seasons")
    .withIndex("by_league_year", (q) => q.eq("leagueId", leagueId))
    .collect();
}

// infiniyoffs' dashboard and league switcher: every provider-linked season
// the caller commissions (owner or co-manager), holds a team membership
// in, or joined through the league link - the same people
// requireSeasonViewer lets in.
export const listMySeasons = query({
  args: {},
  handler: async (ctx): Promise<YoffsSeason[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    const result: YoffsSeason[] = [];
    const seen = new Set<Id<"seasons">>();
    // A member only sees leagues on infiniyoffs; the commissioner sees all
    // of theirs, to connect the rest. joinedHere: through the league link.
    const add = async (
      season: Doc<"seasons">,
      league: Doc<"leagues">,
      isCommissioner: boolean,
      joinedHere = false,
    ) => {
      if (seen.has(season._id)) return;
      const state = await yoffsState(ctx, season._id, joinedHere);
      if (!isCommissioner && (!state.inYoffs || state.needsSetup)) return;
      // A guillotine league has no playoffs to customize - never offered.
      if (!state.inYoffs && resolveLeagueType(season) === "guillotine") return;
      const row = toYoffsSeason(season, league, isCommissioner, state);
      if (!row) return;
      seen.add(season._id);
      result.push(row);
    };

    const owned = await ctx.db
      .query("leagues")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .collect();
    for (const league of owned) {
      for (const season of await leagueSeasons(ctx, league._id)) await add(season, league, true);
    }
    const collaborations = await ctx.db
      .query("leagueCollaborators")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const { leagueId } of collaborations) {
      const league = await ctx.db.get(leagueId);
      if (!league) continue;
      for (const season of await leagueSeasons(ctx, league._id)) await add(season, league, true);
    }
    const memberships = await ctx.db
      .query("leagueTeamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const { seasonId } of memberships) {
      const season = await ctx.db.get(seasonId);
      const league = season ? await ctx.db.get(season.leagueId) : null;
      if (season && league) await add(season, league, false);
    }
    const yoffsMemberships = await ctx.db
      .query("yoffsMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const { seasonId } of yoffsMemberships) {
      const season = await ctx.db.get(seasonId);
      const league = season ? await ctx.db.get(season.leagueId) : null;
      if (season && league) await add(season, league, false, true);
    }
    return result;
  },
});

// Whether the caller is an anonymous visitor to a public league - they can
// only view public leagues, never anything that needs an account.
export const getAccount = query({
  args: {},
  handler: async (ctx): Promise<{ isAnonymous: boolean } | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    return { isAnonymous: user?.isAnonymous === true };
  },
});

export interface YoffsViewer {
  isCommissioner: boolean;
  teamIds: Id<"seasonTeams">[];
  // In only because the league is public - the browser keeps it as a
  // watched league (infiniyoffs/src/lib/watchedLeagues.ts).
  watching: boolean;
  isPublic: boolean;
}

// "Who am I in this league" - gates the commissioner-only controls
// (rules, invites, drafting for another team) and highlights my team.
export const getMyViewer = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<YoffsViewer> => {
    const { isCommissioner, teamIds, watching } = await requireSeasonViewer(ctx, args.seasonId);
    const settings = await ctx.db
      .query("playoffSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    return { isCommissioner, teamIds, watching, isPublic: settings?.isPublic === true };
  },
});

// Commissioner only: anyone with a link to the league can view it, no
// sign-in needed - or not.
export const setPublic = mutation({
  args: { seasonId: v.id("seasons"), isPublic: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const settings = await ctx.db
      .query("playoffSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (settings) await ctx.db.patch(settings._id, { isPublic: args.isPublic });
    else await ctx.db.insert("playoffSettings", { seasonId: args.seasonId, isPublic: args.isPublic });
  },
});

// The public ones of these seasons, signed in or not - whether a signed-out
// visitor can open a league, and the browser's watched leagues' cards. Ids
// come from the browser, so anything that isn't a season is skipped.
export const getPublicSeasons = query({
  args: { seasonIds: v.array(v.string()) },
  handler: async (ctx, args): Promise<YoffsSeason[]> => {
    const result: YoffsSeason[] = [];
    for (const raw of args.seasonIds.slice(0, 50)) {
      const seasonId = ctx.db.normalizeId("seasons", raw);
      const season = seasonId ? await ctx.db.get(seasonId) : null;
      const league = season ? await ctx.db.get(season.leagueId) : null;
      if (!season || !league) continue;
      const settings = await ctx.db
        .query("playoffSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", season._id))
        .unique();
      if (settings?.isPublic !== true) continue;
      const row = toYoffsSeason(season, league, false, { inYoffs: true, needsSetup: false });
      if (row) result.push(row);
    }
    return result;
  },
});

// One-off: empties the deprecated public-link tables (schema.ts's
// yoffsPublicLinks, yoffsMembers.publicLinkId) so the schema can drop them.
export const dropPublicLinks = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    let deleted = 0;
    for (const link of await ctx.db.query("yoffsPublicLinks").collect()) {
      await ctx.db.delete(link._id);
      deleted++;
    }
    for (const member of await ctx.db.query("yoffsMembers").collect()) {
      if (member.publicLinkId) {
        await ctx.db.delete(member._id);
        deleted++;
      }
    }
    return deleted;
  },
});

// Commissioner only: puts the league on infiniyoffs or takes it off (its
// rules and groups are kept either way). Never a guillotine league.
export const setInYoffs = mutation({
  args: { seasonId: v.id("seasons"), inYoffs: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    if (args.inYoffs && resolveLeagueType(season) === "guillotine") {
      throw new Error("Guillotine leagues don't have playoffs to customize.");
    }
    const settings = await ctx.db
      .query("playoffSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (settings) await ctx.db.patch(settings._id, { inYoffs: args.inYoffs });
    else await ctx.db.insert("playoffSettings", { seasonId: args.seasonId, inYoffs: args.inYoffs });
  },
});
