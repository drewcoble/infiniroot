import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import { mutation, query } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import {
  computeRemainingFaab,
  listTeamLedger,
  readFaabMode,
  teamBudget,
  type FaabMode,
} from "../../lib/faabLedger";
import type { CycleType } from "./eligibility";
import { providerName } from "./waiverOrder";

const MAX_NOTE_LENGTH = 200;

export interface FaabLedgerRow {
  id: Id<"faAuctionLedger">;
  kind: Doc<"faAuctionLedger">["kind"];
  // The signed change to remaining FAAB - an award's price paid, never a
  // max.
  amount: number;
  createdAt: number;
  playerName: string | null;
  cycleType: CycleType | null;
  note: string | null;
  // Mirrored leagues: whether the platform's spent shows this award yet -
  // or, for a voided win, its refund.
  platformStatus: "pending" | "settled" | null;
  // Story 97: an award the commissioner voided (its "awardVoid" entry
  // gives the price back).
  voided: boolean;
  // A FAAB trade (faabTrades.ts): the other team in it - traded to when the
  // amount is negative, from when it's positive.
  counterpartyTeamName: string | null;
}

export interface FaabLedger {
  teamId: Id<"seasonTeams">;
  teamName: string;
  mode: FaabMode;
  provider: string | null;
  budget: number;
  // The same number placeBid's cap and the Dashboard start from.
  remaining: number;
  // Newest first.
  entries: FaabLedgerRow[];
}

// One team's FAAB ledger - each team sees only its own; the commissioner
// sees any team's (they adjust balances). With no teamId, the viewer's own
// team; null when they have none (a commissioner with no team of their
// own). Holds awards at the price paid and the commissioner's notes - never
// a max bid.
export const getFaabLedger = query({
  args: { seasonId: v.id("seasons"), teamId: v.optional(v.id("seasonTeams")) },
  handler: async (ctx, args): Promise<FaabLedger | null> => {
    const { season, isCommissioner, displayTeamIds } = await requireSeasonParticipant(
      ctx,
      args.seasonId,
    );
    const teamId = args.teamId ?? displayTeamIds[0];
    if (!teamId) return null;
    if (!isCommissioner && !displayTeamIds.includes(teamId)) {
      throw new Error("You can only see your own team's FAAB ledger.");
    }
    const team = await ctx.db.get(teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found.");
    }

    const mode = await readFaabMode(ctx, args.seasonId);
    const entries = await listTeamLedger(ctx, args.seasonId, teamId);
    const voidedIds = new Set(
      entries.flatMap((entry) =>
        entry.kind === "awardVoid" && entry.reversesEntryId ? [entry.reversesEntryId] : [],
      ),
    );
    const fpids = [
      ...new Set(entries.flatMap((entry) => (entry.fpid !== undefined ? [entry.fpid] : []))),
    ];
    const players = await Promise.all(
      fpids.map((fpid) =>
        ctx.db
          .query("players")
          .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
          .first(),
      ),
    );
    const nameByFpid = new Map(fpids.map((fpid, i) => [fpid, players[i]?.name ?? null]));
    const counterpartyIds = [
      ...new Set(
        entries.flatMap((entry) =>
          entry.counterpartyTeamId !== undefined ? [entry.counterpartyTeamId] : [],
        ),
      ),
    ];
    const counterparties = await Promise.all(counterpartyIds.map((id) => ctx.db.get(id)));
    const teamNameById = new Map(
      counterpartyIds.map((id, i) => [id, counterparties[i]?.name ?? "Removed team"]),
    );

    return {
      teamId,
      teamName: team.name,
      mode,
      provider: providerName(season),
      budget: teamBudget(season, team),
      remaining: computeRemainingFaab({
        mode,
        budget: teamBudget(season, team),
        platformSpent: team.faabSpent ?? 0,
        entries,
      }),
      entries: entries
        .map((entry) => ({
          id: entry._id,
          kind: entry.kind,
          amount: entry.amount,
          createdAt: entry.createdAt,
          playerName:
            entry.fpid !== undefined
              ? (nameByFpid.get(entry.fpid) ?? `Player #${entry.fpid}`)
              : null,
          cycleType: entry.cycleType ?? null,
          note: entry.note ?? null,
          platformStatus:
            entry.platformStatus === "voided" ? null : (entry.platformStatus ?? null),
          voided: voidedIds.has(entry._id),
          counterpartyTeamName:
            entry.counterpartyTeamId !== undefined
              ? (teamNameById.get(entry.counterpartyTeamId) ?? "Removed team")
              : null,
        }))
        .reverse(),
    };
  },
});

// Commissioner-only: adds or takes away FAAB from one team's InfiniFaab
// balance, with a note the team sees in its ledger. Can't take a team below
// $0 remaining. Checked against the ledger number only - never against the
// team's open bids, which would hint at its maxes. Recorded as a correction
// (story 97, corrections.ts) - in that run's history when made from a run
// on the Results tab (cycleId).
export const adjustFaab = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    amount: v.number(),
    note: v.string(),
    cycleId: v.optional(v.id("faAuctionCycles")),
  },
  handler: async (ctx, args): Promise<void> => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    if (!Number.isInteger(args.amount) || args.amount === 0) {
      throw new Error("Adjust by a whole dollar amount other than $0.");
    }
    const note = args.note.trim();
    if (note.length === 0) {
      throw new Error("Add a note saying why.");
    }
    if (note.length > MAX_NOTE_LENGTH) {
      throw new Error(`Keep the note to ${MAX_NOTE_LENGTH} characters.`);
    }
    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found.");
    }
    if (args.cycleId !== undefined) {
      const cycle = await ctx.db.get(args.cycleId);
      if (!cycle || cycle.seasonId !== args.seasonId) {
        throw new Error("Run not found.");
      }
    }

    const remaining = computeRemainingFaab({
      mode: await readFaabMode(ctx, args.seasonId),
      budget: teamBudget(season, team),
      platformSpent: team.faabSpent ?? 0,
      entries: await listTeamLedger(ctx, args.seasonId, args.teamId),
    });
    if (remaining + args.amount < 0) {
      throw new Error(`${team.name} has $${remaining} left - it can't go below $0.`);
    }

    const now = Date.now();
    const ledgerEntryId = await ctx.db.insert("faAuctionLedger", {
      seasonId: args.seasonId,
      teamId: args.teamId,
      kind: "adjustment",
      amount: args.amount,
      createdAt: now,
      note,
      createdByUserId: userId,
      ...(args.cycleId !== undefined ? { cycleId: args.cycleId } : {}),
    });
    await ctx.db.insert("faAuctionCorrections", {
      seasonId: args.seasonId,
      ...(args.cycleId !== undefined ? { cycleId: args.cycleId } : {}),
      kind: "faabAdjustment",
      teamId: args.teamId,
      amount: args.amount,
      note,
      ledgerEntryId,
      createdByUserId: userId,
      createdAt: now,
    });
  },
});

// Commissioner-only: marks a pending award as on the platform when a sync
// couldn't match it (say the platform charged a different amount) - it
// stops counting on top of the platform's spent.
export const markAwardOnPlatform = mutation({
  args: { seasonId: v.id("seasons"), entryId: v.id("faAuctionLedger") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const entry = await ctx.db.get(args.entryId);
    if (!entry || entry.seasonId !== args.seasonId || entry.kind !== "award") {
      throw new Error("Award not found.");
    }
    if (entry.platformStatus !== "pending") {
      throw new Error("This award isn't waiting on the platform.");
    }
    await ctx.db.patch(entry._id, { platformStatus: "settled", settledAt: Date.now() });
  },
});

export interface FaabMismatchRow {
  id: Id<"faAuctionFaabMismatches">;
  teamId: Id<"seasonTeams">;
  teamName: string;
  kind?: "drop";
  platformSpentBefore: number;
  platformSpentAfter: number;
  pendingTotal: number;
  createdAt: number;
}

// Commissioner-only: platform FAAB changes a sync couldn't match to
// InfiniFaab's awards (lib/faabLedger.ts's reconcilePlatformSpend), newest
// first, until dismissed. Empty for everyone else.
export const listFaabMismatches = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<FaabMismatchRow[]> => {
    const { isCommissioner } = await requireSeasonParticipant(ctx, args.seasonId);
    if (!isCommissioner) return [];
    const rows = await ctx.db
      .query("faAuctionFaabMismatches")
      .withIndex("by_season_dismissed", (q) =>
        q.eq("seasonId", args.seasonId).eq("dismissedAt", undefined),
      )
      .order("desc")
      .collect();
    const teams = await Promise.all(rows.map((row) => ctx.db.get(row.teamId)));
    return rows.map((row, i) => ({
      id: row._id,
      teamId: row.teamId,
      teamName: teams[i]?.name ?? "Removed team",
      ...(row.kind ? { kind: row.kind } : {}),
      platformSpentBefore: row.platformSpentBefore,
      platformSpentAfter: row.platformSpentAfter,
      pendingTotal: row.pendingTotal,
      createdAt: row.createdAt,
    }));
  },
});

export const dismissFaabMismatch = mutation({
  args: { seasonId: v.id("seasons"), mismatchId: v.id("faAuctionFaabMismatches") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const row = await ctx.db.get(args.mismatchId);
    if (!row || row.seasonId !== args.seasonId) {
      throw new Error("Mismatch not found.");
    }
    if (row.dismissedAt === undefined) {
      await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    }
  },
});

// Commissioner accepts a drop flag's lower platform spent (a real platform
// correction): stored spent takes the value and the flag closes.
export const acceptFaabDrop = mutation({
  args: { seasonId: v.id("seasons"), mismatchId: v.id("faAuctionFaabMismatches") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const row = await ctx.db.get(args.mismatchId);
    if (!row || row.seasonId !== args.seasonId || row.kind !== "drop") {
      throw new Error("Mismatch not found.");
    }
    if (row.dismissedAt !== undefined) return;
    const now = Date.now();
    const team = await ctx.db.get(row.teamId);
    // Only a real drop from the spent we hold: if that has moved since, the
    // flag is out of date and applying it could lower spent wrongly.
    if (team && team.faabSpent === row.platformSpentBefore) {
      await ctx.db.patch(row.teamId, { faabSpent: row.platformSpentAfter });
    }
    await ctx.db.patch(row._id, { dismissedAt: now });
  },
});
