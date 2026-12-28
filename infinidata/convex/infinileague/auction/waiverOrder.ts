import { v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { rerankOpenAuctions } from "./ranking";

/**
 * InfiniFaab's own waiver order (seasonTeams.auctionWaiverPosition), which
 * decides auction ties. Seeded from the provider's waiver priority when the
 * auction is turned on, then kept here: provider syncs never overwrite it
 * (on Yahoo nobody claims waivers, so Yahoo's order never moves by itself).
 * A tie win sends the winner to the bottom (cycles.ts's closeCycle). The
 * commissioner can reorder it, or re-seed from the provider when the two
 * differ.
 */

// Teams in the order seeding from the provider would give them - only
// teams the provider reported a waiver priority for.
function providerOrder(teams: Doc<"seasonTeams">[]): Doc<"seasonTeams">[] {
  return teams
    .filter((t) => t.waiverPosition !== undefined)
    .sort((a, b) => a.waiverPosition! - b.waiverPosition! || a.order - b.order);
}

// Teams with an InfiniFaab position, first to last.
export function auctionOrder(teams: Doc<"seasonTeams">[]): Doc<"seasonTeams">[] {
  return teams
    .filter((t) => t.auctionWaiverPosition !== undefined)
    .sort((a, b) => a.auctionWaiverPosition! - b.auctionWaiverPosition!);
}

async function listTeams(ctx: MutationCtx, seasonId: Id<"seasons">) {
  return await ctx.db
    .query("seasonTeams")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .collect();
}

// Writes positions 1..n in the given order and clears everyone else's.
async function writeOrder(
  ctx: MutationCtx,
  teams: Doc<"seasonTeams">[],
  ordered: Id<"seasonTeams">[],
): Promise<void> {
  const positionById = new Map(ordered.map((id, index) => [id, index + 1]));
  for (const team of teams) {
    const position = positionById.get(team._id);
    if (team.auctionWaiverPosition !== position) {
      await ctx.db.patch(team._id, { auctionWaiverPosition: position });
    }
  }
}

// Copies the provider's waiver priority into InfiniFaab's order. Returns
// false (and changes nothing) when the provider hasn't reported one.
export async function seedWaiverOrder(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<boolean> {
  const teams = await listTeams(ctx, seasonId);
  const ordered = providerOrder(teams);
  if (ordered.length === 0) return false;
  await writeOrder(ctx, teams, ordered.map((t) => t._id));
  return true;
}

// Turning the auction on seeds the order once; it's never re-seeded on its
// own after that.
export async function seedWaiverOrderIfUnset(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
): Promise<void> {
  const teams = await listTeams(ctx, seasonId);
  if (teams.some((t) => t.auctionWaiverPosition !== undefined)) return;
  await seedWaiverOrder(ctx, seasonId);
}

// Moves a tie winner to the bottom; everyone below moves up one. A winner
// with no position joins at the bottom. Returns the new order.
export async function moveToBottom(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  winnerTeamId: Id<"seasonTeams">,
): Promise<Id<"seasonTeams">[]> {
  const teams = await listTeams(ctx, seasonId);
  const ordered = auctionOrder(teams)
    .map((t) => t._id)
    .filter((id) => id !== winnerTeamId);
  ordered.push(winnerTeamId);
  await writeOrder(ctx, teams, ordered);
  return ordered;
}

export function providerName(season: Doc<"seasons">): string | null {
  if (season.yahooLeagueKey) return "Yahoo";
  if (season.sleeperLeagueId) return "Sleeper";
  if (season.espnLeagueId) return "ESPN";
  return null;
}

export interface WaiverOrderRow {
  teamId: Id<"seasonTeams">;
  name: string;
  position: number | null;
  providerPosition: number | null;
}

export interface WaiverOrderPayload {
  // Positioned teams first to last, then any team with no position.
  teams: WaiverOrderRow[];
  provider: string | null;
  // The provider's order differs from InfiniFaab's (commissioner can
  // re-seed). False when the provider reports no order.
  differsFromProvider: boolean;
}

// Every team can see the current order.
export const getWaiverOrder = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<WaiverOrderPayload> => {
    const { season } = await requireSeasonParticipant(ctx, args.seasonId);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();

    const positioned = auctionOrder(teams);
    const unpositioned = teams
      .filter((t) => t.auctionWaiverPosition === undefined)
      .sort((a, b) => a.order - b.order);
    const seeded = providerOrder(teams);
    const seedPosition = new Map(seeded.map((t, index) => [t._id, index + 1]));
    const differsFromProvider =
      seeded.length > 0 &&
      teams.some((t) => t.auctionWaiverPosition !== seedPosition.get(t._id));

    return {
      teams: [...positioned, ...unpositioned].map((t) => ({
        teamId: t._id,
        name: t.name,
        position: t.auctionWaiverPosition ?? null,
        providerPosition: t.waiverPosition ?? null,
      })),
      provider: providerName(season),
      differsFromProvider,
    };
  },
});

// Commissioner reorder - every team in the season, first to last.
export const setWaiverOrder = mutation({
  args: { seasonId: v.id("seasons"), teamIds: v.array(v.id("seasonTeams")) },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const teams = await listTeams(ctx, args.seasonId);
    const seasonTeamIds = new Set(teams.map((t) => t._id));
    const unique = new Set(args.teamIds);
    if (
      unique.size !== args.teamIds.length ||
      unique.size !== seasonTeamIds.size ||
      args.teamIds.some((id) => !seasonTeamIds.has(id))
    ) {
      throw new Error("The waiver order must list every team exactly once.");
    }
    await writeOrder(ctx, teams, args.teamIds);
    await rerankOpenAuctions(ctx, args.seasonId, Date.now());
  },
});

export const reseedWaiverOrder = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    if (!(await seedWaiverOrder(ctx, args.seasonId))) {
      throw new Error(
        `${providerName(season) ?? "Your league's platform"} hasn't reported a waiver order yet. Sync rosters first.`,
      );
    }
    await rerankOpenAuctions(ctx, args.seasonId, Date.now());
  },
});
