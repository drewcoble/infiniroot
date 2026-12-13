import { v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonParticipant } from "../../lib/access";
import {
  dropCount,
  effectiveDropOrder,
  listLeadingTeamBids,
  listOpenTeamBids,
  loadDropContext,
  revalidateTeamDrops,
} from "../../lib/dropList";

// The bid sheet's drop list (Shortcut #93 - the rules are in
// lib/dropList.ts). Secret, like a max bid: every function here works only
// for the team's own managers.

// Only the team's own managers - for the commissioner, just their own team
// (displayTeamIds), even though they may bid as any team.
async function requireOwnTeam(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"seasons">> {
  const { season, displayTeamIds } = await requireSeasonParticipant(ctx, seasonId);
  if (!displayTeamIds.includes(teamId)) {
    throw new Error("Only this team's managers can see or change its drop list.");
  }
  return season;
}

export interface DropListPlayer {
  fpid: number;
  name: string;
  position: string | null;
  // In an IR/taxi spot: can stay listed, but dropping him doesn't open an
  // active spot, so he doesn't count as a drop.
  reserve: boolean;
  listed: boolean;
}

export interface MyDropList {
  teamId: Id<"seasonTeams">;
  teamName: string;
  // Listed players first, in list order, then the rest of the roster.
  roster: DropListPlayer[];
  openSpots: number;
  drops: number;
  winningBids: number;
  bids: Array<{
    cycleId: Id<"faAuctionCycles">;
    fpid: number;
    // Every listed active player, this bid's first choice first.
    dropOrder: number[];
    leading: boolean;
    shortDrop: boolean;
  }>;
}

// The signed-in manager's own drop list(s) and each of their open bids'
// drop order - for the bid sheet. Never another team's (see requireOwnTeam).
export const getMyDropList = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<MyDropList[]> => {
    const { season, displayTeamIds } = await requireSeasonParticipant(ctx, args.seasonId);
    const now = Date.now();
    const result: MyDropList[] = [];
    for (const teamId of displayTeamIds) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      const [context, openBids, roster] = await Promise.all([
        loadDropContext(ctx, season, teamId, now),
        listOpenTeamBids(ctx, args.seasonId, teamId),
        ctx.db
          .query("rosterPlayers")
          .withIndex("by_team", (q) => q.eq("teamId", teamId))
          .collect(),
      ]);
      const leading = await listLeadingTeamBids(ctx, args.seasonId, teamId, openBids);
      const leadingIds = new Set(leading.map((row) => row.bid._id));

      const listed =
        context.storedList?.fpids.filter((fpid) => context.rosterFpids.has(fpid)) ?? [];
      const listedSet = new Set(listed);
      const reserveSet = new Set(roster.filter((row) => row.reserve).map((row) => row.fpid));
      const ordered = [
        ...listed,
        ...roster.map((row) => row.fpid).filter((fpid) => !listedSet.has(fpid)),
      ];
      const players = await Promise.all(
        ordered.map((fpid) =>
          ctx.db
            .query("players")
            .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
            .first(),
        ),
      );

      result.push({
        teamId,
        teamName: team.name,
        roster: ordered.map((fpid, index) => ({
          fpid,
          name: players[index]?.name ?? `Player #${fpid}`,
          position: players[index]?.position ?? null,
          reserve: reserveSet.has(fpid),
          listed: listedSet.has(fpid),
        })),
        openSpots: context.openSpots,
        drops: dropCount(context),
        winningBids: leading.length,
        bids: openBids.map(({ bid, cycle }) => ({
          cycleId: cycle._id,
          fpid: bid.fpid,
          dropOrder: effectiveDropOrder(bid.dropOrder, context.listFpids),
          leading: leadingIds.has(bid._id),
          shortDrop: bid.shortDropAt !== undefined,
        })),
      });
    }
    return result;
  },
});

// Saves the team's drop list (fpids first choice first) - adding, removing
// or reordering. While the team is winning bids, it can't remove players
// if that leaves fewer drops than winning bids (the count is locked, not
// one player per bid); being outbid frees that drop. Adding a drop clears
// any short-a-drop flags right away.
export const setDropList = mutation({
  args: { seasonId: v.id("seasons"), teamId: v.id("seasonTeams"), fpids: v.array(v.number()) },
  handler: async (ctx, args): Promise<void> => {
    const season = await requireOwnTeam(ctx, args.seasonId, args.teamId);
    if (new Set(args.fpids).size !== args.fpids.length) {
      throw new Error("A player can only be on your drop list once.");
    }
    const now = Date.now();
    const context = await loadDropContext(ctx, season, args.teamId, now);
    if (args.fpids.some((fpid) => !context.rosterFpids.has(fpid))) {
      throw new Error("Only players on your roster can go on your drop list.");
    }

    const roster = await ctx.db
      .query("rosterPlayers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    const active = new Set(roster.filter((row) => !row.reserve).map((row) => row.fpid));
    const dropsAfter = context.openSpots + args.fpids.filter((fpid) => active.has(fpid)).length;
    if (dropsAfter < dropCount(context)) {
      const winning = (await listLeadingTeamBids(ctx, args.seasonId, args.teamId)).length;
      if (dropsAfter < winning) {
        const bids = winning === 1 ? "1 bid" : `${winning} bids`;
        const drops = winning === 1 ? "1 drop" : `${winning} drops`;
        throw new Error(
          `You're winning ${bids}, so you need at least ${drops}. Add another player before removing this one.`,
        );
      }
    }

    if (context.storedList) {
      await ctx.db.patch(context.storedList._id, { fpids: args.fpids, updatedAt: now });
    } else {
      await ctx.db.insert("faAuctionDropLists", {
        seasonId: args.seasonId,
        teamId: args.teamId,
        fpids: args.fpids,
        updatedAt: now,
      });
    }
    await revalidateTeamDrops(ctx, season, args.teamId, now);
  },
});

// Reorders the drop list for one bid, any time while its run is open - so
// the same preferred drop can be first for two bids in case only one wins.
// `order` is listed players, first choice first; any left out keep their
// list order after them.
export const setBidDropOrder = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    order: v.array(v.number()),
  },
  handler: async (ctx, args): Promise<number[]> => {
    const season = await requireOwnTeam(ctx, args.seasonId, args.teamId);
    const now = Date.now();
    const found = (await listOpenTeamBids(ctx, args.seasonId, args.teamId)).find(
      ({ bid, cycle }) => bid.fpid === args.fpid && cycle.closesAt > now,
    );
    if (!found) {
      throw new Error("You don't have an open bid on this player.");
    }
    if (new Set(args.order).size !== args.order.length) {
      throw new Error("A player can only appear once in a drop order.");
    }
    const context = await loadDropContext(ctx, season, args.teamId, now);
    const listed = new Set(context.storedList?.fpids ?? []);
    if (args.order.some((fpid) => !listed.has(fpid))) {
      throw new Error("Only players on your drop list can be ordered for a bid.");
    }
    await ctx.db.patch(found.bid._id, { dropOrder: args.order });
    return effectiveDropOrder(args.order, context.listFpids);
  },
});
