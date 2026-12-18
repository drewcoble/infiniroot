import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "../../_generated/server";
import { getCurrentUserId } from "../../lib/currentUser";
import type { Doc } from "../../_generated/dataModel";
import { requireSeasonOwner } from "../../lib/access";

// infinifaab's invite/membership backend - the mechanism by which a real
// person other than the league's commissioner gets any access at all (see
// convex/lib/access.ts's requireSeasonParticipant/requireTeamAccess, which
// read the leagueTeamMembers rows this file writes). Commissioner-only
// (requireSeasonOwner) except redeemTeamInvite itself, which anyone holding
// the link can call - same trust model as any other invite-link feature.

export interface TeamInviteRow {
  teamId: Doc<"seasonTeams">["_id"];
  teamName: string;
  token: string | null;
  members: Array<{ userId: Doc<"users">["_id"]; name: string | null; joinedAt: number }>;
  // The commissioner's own team - it needs no invite (setup's invite step).
  isSelf: boolean;
}

const INVALID_INVITE_MESSAGE =
  "This invite link is no longer valid. Ask your commissioner for a new one.";

// The link's live row. A season rollover (rollover.ts) moves a team's link
// to its new-season team, so one token can have a revoked row (last season)
// and an active one - the active one is where the link leads. Indexed on
// the token, so this reads at most a couple of rows.
async function activeInviteByToken(
  ctx: QueryCtx,
  token: string,
): Promise<Doc<"leagueTeamInvites"> | null> {
  const invites = await ctx.db
    .query("leagueTeamInvites")
    .withIndex("by_token", (q) => q.eq("token", token))
    .collect();
  return invites.find((i) => i.revokedAt === undefined) ?? null;
}

export type InvitePreview =
  | { valid: true; leagueName: string; teamName: string }
  | { valid: false };

// What the invite page shows BEFORE sign-in (story 109): the league's and
// the team's names, and nothing else - no ids, no other teams, no
// settings. No auth on purpose, since the visitor isn't signed in yet.
// Holding the token is the only way in, and tokens are random UUIDs, so
// this can't be used to list leagues or teams. A revoked link, or one whose
// team or league is gone, reads as { valid: false } without saying which.
// Four indexed reads at most (token, team, season, league).
export const getInvitePreview = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<InvitePreview> => {
    const invite = await activeInviteByToken(ctx, args.token);
    if (!invite) return { valid: false };
    const team = await ctx.db.get(invite.teamId);
    if (!team || team.seasonId !== invite.seasonId) return { valid: false };
    const season = await ctx.db.get(invite.seasonId);
    const league = season ? await ctx.db.get(season.leagueId) : null;
    if (!league) return { valid: false };
    return { valid: true, leagueName: league.name, teamName: team.name };
  },
});

// One row per team in the season - the commissioner's Settings-tab view of
// who's been invited/joined where. token is null once revoked (and not yet
// regenerated), so the UI can tell "never invited" apart from "invited, no
// active link right now."
export const listTeamInvites = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<TeamInviteRow[]> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();

    const result: TeamInviteRow[] = [];
    for (const team of teams) {
      const invites = await ctx.db
        .query("leagueTeamInvites")
        .withIndex("by_team", (q) => q.eq("teamId", team._id))
        .collect();
      const activeInvite = invites.find((i) => i.revokedAt === undefined);

      const memberships = await ctx.db
        .query("leagueTeamMembers")
        .withIndex("by_team_user", (q) => q.eq("teamId", team._id))
        .collect();
      const members = [];
      for (const membership of memberships) {
        const user = await ctx.db.get(membership.userId);
        members.push({
          userId: membership.userId,
          name: user?.name || user?.email || null,
          joinedAt: membership.joinedAt,
        });
      }

      result.push({
        teamId: team._id,
        teamName: team.name,
        token: activeInvite?.token ?? null,
        members,
        isSelf: team.isSelf === true,
      });
    }
    return result;
  },
});

// Regenerating an invite revokes any existing active one for this team
// first - see schema.ts's leagueTeamInvites comment for why (an old,
// already-shared link should visibly stop working, not silently start
// pointing somewhere new).
export const createTeamInvite = mutation({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams") },
  handler: async (ctx, args): Promise<string> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    await requireSeasonOwner(ctx, args.seasonId);

    const existingInvites = await ctx.db
      .query("leagueTeamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    for (const invite of existingInvites) {
      if (invite.revokedAt === undefined) {
        await ctx.db.patch(invite._id, { revokedAt: Date.now() });
      }
    }

    const token = crypto.randomUUID();
    await ctx.db.insert("leagueTeamInvites", {
      seasonId: args.seasonId,
      teamId: args.teamId,
      token,
      createdByUserId: userId,
      createdAt: Date.now(),
    });
    return token;
  },
});

export const revokeTeamInvite = mutation({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const existingInvites = await ctx.db
      .query("leagueTeamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    for (const invite of existingInvites) {
      if (invite.revokedAt === undefined) {
        await ctx.db.patch(invite._id, { revokedAt: Date.now() });
      }
    }
  },
});

export const removeTeamMember = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    userId: v.id("users"),
  },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const membership = await ctx.db
      .query("leagueTeamMembers")
      .withIndex("by_team_user", (q) =>
        q.eq("teamId", args.teamId).eq("userId", args.userId),
      )
      .unique();
    if (membership) {
      await ctx.db.delete(membership._id);
    }
  },
});

// No ownership check beyond "you're signed in" - holding the token IS the
// authorization, same trust model as a real invite link. Idempotent: an
// already-a-member user redeeming the same link again is a no-op, not an
// error (e.g. they open the link a second time on another device). The
// link stays open after it's used, so a team's co-managers can each join
// with it (see schema.ts's leagueTeamInvites comment); the commissioner
// revokes it to close it. joined is true only for a new membership, so the
// join page shows the how-it-works welcome once (story 109).
export const redeemTeamInvite = mutation({
  args: { token: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ seasonId: Doc<"seasons">["_id"]; joined: boolean }> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    const invite = await activeInviteByToken(ctx, args.token);
    const team = invite ? await ctx.db.get(invite.teamId) : null;
    if (!invite || !team || team.seasonId !== invite.seasonId) {
      throw new Error(INVALID_INVITE_MESSAGE);
    }

    const existingMembership = await ctx.db
      .query("leagueTeamMembers")
      .withIndex("by_team_user", (q) =>
        q.eq("teamId", invite.teamId).eq("userId", userId),
      )
      .unique();
    if (existingMembership) {
      return { seasonId: invite.seasonId, joined: false };
    }
    await ctx.db.insert("leagueTeamMembers", {
      seasonId: invite.seasonId,
      teamId: invite.teamId,
      userId,
      joinedAt: Date.now(),
    });
    return { seasonId: invite.seasonId, joined: true };
  },
});
