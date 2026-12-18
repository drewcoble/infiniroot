import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import { mutation, query } from "../../_generated/server";
import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { listLeadingTeamBids } from "../../lib/dropList";
import { DEFAULT_FAAB_MODE, teamRemainingFaab } from "../../lib/faabLedger";
import { providerName } from "./waiverOrder";

/**
 * FAAB traded between teams (story 121). The commissioner records a trade
 * as one entry: a faAuctionFaabTrades row (what the commissioner report
 * lists) plus a "trade" faAuctionLedger row on each side (-amount for the
 * team that gives, +amount for the team that gets), written in the same
 * mutation, so both balances move together and remaining FAAB stays one
 * ledger read per team (lib/faabLedger.ts).
 *
 * - Off unless the league's setting allows FAAB trades
 *   (faAuctionSettings.faabTradesAllowed, settings.ts's
 *   setFaabTradesAllowed).
 * - InfiniFaab-only FAAB mode only. When the league mirrors FAAB on the
 *   platform, the platform's spent is the record and a trade is the
 *   platform's to track (computeRemainingFaab ignores trade rows then).
 * - The giving team can't go below $0, or below the dollars held by the
 *   bids it's winning in open runs (the same maxes placeBid's cap holds).
 *   The refusal says so without the amount held, so no max bid is shown.
 */

const MAX_NOTE_LENGTH = 200;

export interface FaabTradeRow {
  id: Id<"faAuctionFaabTrades">;
  fromTeamId: Id<"seasonTeams">;
  fromTeamName: string;
  toTeamId: Id<"seasonTeams">;
  toTeamName: string;
  amount: number;
  note: string;
  createdAt: number;
}

// The league's FAAB trades recorded at or after `since` (and before
// `until`, when given), newest first - for the commissioner report (stories
// 94/95). One indexed range read plus one read per team named.
export async function loadFaabTrades(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  range: { since?: number | undefined; until?: number | undefined } = {},
): Promise<FaabTradeRow[]> {
  const since = range.since ?? 0;
  const rows = await ctx.db
    .query("faAuctionFaabTrades")
    .withIndex("by_season_created", (q) => {
      const from = q.eq("seasonId", seasonId).gte("createdAt", since);
      return range.until !== undefined ? from.lt("createdAt", range.until) : from;
    })
    .order("desc")
    .collect();
  const teamIds = [...new Set(rows.flatMap((row) => [row.fromTeamId, row.toTeamId]))];
  const teams = await Promise.all(teamIds.map((id) => ctx.db.get(id)));
  const nameById = new Map(teamIds.map((id, i) => [id, teams[i]?.name ?? "Removed team"]));
  return rows.map((row) => ({
    id: row._id,
    fromTeamId: row.fromTeamId,
    fromTeamName: nameById.get(row.fromTeamId) ?? "Removed team",
    toTeamId: row.toTeamId,
    toTeamName: nameById.get(row.toTeamId) ?? "Removed team",
    amount: row.amount,
    note: row.note,
    createdAt: row.createdAt,
  }));
}

// Commissioner-only: the league's FAAB trades, newest first - since a time
// when given (say the last run's close). Empty for everyone else; each team
// sees its own trades in its ledger (ledger.ts's getFaabLedger).
export const listFaabTrades = query({
  args: { seasonId: v.id("seasons"), since: v.optional(v.number()) },
  handler: async (ctx, args): Promise<FaabTradeRow[]> => {
    const { isCommissioner } = await requireSeasonParticipant(ctx, args.seasonId);
    if (!isCommissioner) return [];
    return await loadFaabTrades(ctx, args.seasonId, { since: args.since });
  },
});

async function seasonTeam(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"seasonTeams">> {
  const team = await ctx.db.get(teamId);
  if (!team || team.seasonId !== seasonId) {
    throw new Error("Team not found.");
  }
  return team;
}

// Commissioner-only: moves `amount` of InfiniFaab FAAB from one team to
// another, with a note both teams see in their ledgers. Both sides are
// written in this one transaction.
export const recordFaabTrade = mutation({
  args: {
    seasonId: v.id("seasons"),
    fromTeamId: v.id("seasonTeams"),
    toTeamId: v.id("seasonTeams"),
    amount: v.number(),
    note: v.string(),
  },
  handler: async (ctx, args): Promise<Id<"faAuctionFaabTrades">> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }

    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (!settings?.faabTradesAllowed) {
      throw new Error("FAAB trades are turned off for this league. Turn them on in Settings.");
    }
    if ((settings.faabMode ?? DEFAULT_FAAB_MODE) === "mirrored") {
      throw new Error(
        `This league's FAAB is kept on ${providerName(season) ?? "the platform"}, so record the trade there.`,
      );
    }

    if (!Number.isInteger(args.amount) || args.amount <= 0) {
      throw new Error("Trade a whole dollar amount of at least $1.");
    }
    const note = args.note.trim();
    if (note.length === 0) {
      throw new Error("Add a note about the trade.");
    }
    if (note.length > MAX_NOTE_LENGTH) {
      throw new Error(`Keep the note to ${MAX_NOTE_LENGTH} characters.`);
    }
    if (args.fromTeamId === args.toTeamId) {
      throw new Error("Pick two different teams.");
    }
    const fromTeam = await seasonTeam(ctx, args.seasonId, args.fromTeamId);
    const toTeam = await seasonTeam(ctx, args.seasonId, args.toTeamId);

    // The commissioner already sees each team's remaining FAAB in its
    // ledger, so the first refusal can name it. The held dollars are the
    // maxes of the bids the team is winning - never named.
    const remaining = await teamRemainingFaab(ctx, season, fromTeam, "infinifaab");
    if (remaining - args.amount < 0) {
      throw new Error(
        `${fromTeam.name} has $${remaining} left - it can't trade $${args.amount}.`,
      );
    }
    const held = (await listLeadingTeamBids(ctx, args.seasonId, fromTeam._id)).reduce(
      (total, { bid }) => total + bid.maxBid,
      0,
    );
    if (remaining - args.amount < held) {
      throw new Error(
        `${fromTeam.name} can't trade $${args.amount} right now: some of its FAAB is held by bids it's winning in open runs. Try again after those runs close.`,
      );
    }

    const now = Date.now();
    const tradeId = await ctx.db.insert("faAuctionFaabTrades", {
      seasonId: args.seasonId,
      fromTeamId: fromTeam._id,
      toTeamId: toTeam._id,
      amount: args.amount,
      note,
      createdAt: now,
      createdByUserId: userId,
    });
    const side = {
      seasonId: args.seasonId,
      kind: "trade" as const,
      createdAt: now,
      note,
      createdByUserId: userId,
      tradeId,
    };
    await ctx.db.insert("faAuctionLedger", {
      ...side,
      teamId: fromTeam._id,
      amount: -args.amount,
      counterpartyTeamId: toTeam._id,
    });
    await ctx.db.insert("faAuctionLedger", {
      ...side,
      teamId: toTeam._id,
      amount: args.amount,
      counterpartyTeamId: fromTeam._id,
    });
    return tradeId;
  },
});
