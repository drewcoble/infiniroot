import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "../../_generated/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { readFaabMode } from "../../lib/faabLedger";
import { scheduleMoveLateAlert } from "../../lib/alerts";
import {
  applyAdd,
  applyDrop,
  checkChanges,
  claimsCheckedFrom,
  coversAdd,
  evaluateCheck,
  recheckSeenMove,
  type CheckDraft,
  type MoveProblemKind,
  type PlatformMove,
  type PlatformTransaction,
} from "../../lib/moveChecks";

/**
 * Story 96: confirms each InfiniFaab win landed on the platform the way the
 * result says, and lists platform waiver claims no result explains. The
 * matching rules are in convex/lib/moveChecks.ts; this file reads and
 * writes the tables (schema.ts's faAuctionMoveChecks, faAuctionPlatform
 * Claims, faAuctionProcessedMoves) and serves the commissioner's view.
 *
 * Driven by the 20-minute transactions poll (drops.ts's detectDropsAll
 * Seasons): it asks listUnprocessedTransactions which transactions are new,
 * matches only their players, and hands them to processPlatformMoves. Yahoo
 * only for now - the provider argument is how Sleeper and ESPN join later.
 */

// How many past checks on one player a platform add looks through for the
// one it belongs to - a player won more than a few times in one season is
// rare, and only the newest few can still be open.
const COVERING_CHECK_SCAN = 5;

const providerValidator = v.literal("yahoo");

const transactionValidator = v.object({
  transactionId: v.string(),
  at: v.number(),
  faabBid: v.optional(v.number()),
  unmatchedPlayers: v.optional(v.literal(true)),
  moves: v.array(
    v.object({
      fpid: v.number(),
      kind: v.union(v.literal("add"), v.literal("drop")),
      source: v.optional(
        v.union(v.literal("waivers"), v.literal("freeagents"), v.literal("other")),
      ),
      platformTeamKey: v.optional(v.string()),
      platformTeamName: v.optional(v.string()),
    }),
  ),
});

export type IncomingTransaction = {
  transactionId: string;
  at: number;
  faabBid?: number;
  // Some of its players didn't match an fpid (story 201): logged with
  // faAuctionProcessedMoves.unmatchedPlayers so the poll matches them again.
  unmatchedPlayers?: true;
  moves: Array<{
    fpid: number;
    kind: "add" | "drop";
    source?: "waivers" | "freeagents" | "other";
    platformTeamKey?: string;
    platformTeamName?: string;
  }>;
};

// How many logged transactions with unmatched players one poll looks at
// (story 201). Yahoo's feed is the 50 newest transactions, and a flag is
// cleared once its transaction leaves the feed, so this is headroom.
export const UNMATCHED_RETRY_SCAN = 100;

export interface UnprocessedTransactions {
  // In the feed and not read yet - the poll matches their players.
  fresh: string[];
  // Read before with players that didn't match, and still in the feed -
  // the poll matches their players again (story 201).
  retry: string[];
  // Read before with players that didn't match, and gone from the feed -
  // nothing left to retry, so their flag can be cleared.
  gone: string[];
}

// Which of `transactionIds` (the feed the poll just read) the move check
// hasn't read yet - one indexed read each - plus the logged ones whose
// players didn't all match (one indexed, bounded read). The poll matches
// players only for fresh and retry.
export const listUnprocessedTransactions = internalQuery({
  args: { seasonId: v.id("seasons"), transactionIds: v.array(v.string()) },
  handler: async (ctx, args): Promise<UnprocessedTransactions> => {
    const inFeed = new Set(args.transactionIds);
    const fresh: string[] = [];
    for (const transactionId of inFeed) {
      const seen = await ctx.db
        .query("faAuctionProcessedMoves")
        .withIndex("by_season_transaction", (q) =>
          q.eq("seasonId", args.seasonId).eq("transactionId", transactionId),
        )
        .first();
      if (!seen) fresh.push(transactionId);
    }
    const flagged = await ctx.db
      .query("faAuctionProcessedMoves")
      .withIndex("by_season_unmatched", (q) =>
        q.eq("seasonId", args.seasonId).eq("unmatchedPlayers", true),
      )
      .take(UNMATCHED_RETRY_SCAN);
    const retry: string[] = [];
    const gone: string[] = [];
    for (const row of flagged) {
      (inFeed.has(row.transactionId) ? retry : gone).push(row.transactionId);
    }
    return { fresh, retry, gone };
  },
});

function toDraft(check: Doc<"faAuctionMoveChecks">): CheckDraft {
  return {
    _id: check._id,
    cycleId: check.cycleId,
    teamId: check.teamId,
    fpid: check.fpid,
    price: check.price,
    closedAt: check.closedAt,
    deadlineAt: check.deadlineAt,
    status: check.status,
    problems: check.problems,
    ...(check.dropFpid !== undefined ? { dropFpid: check.dropFpid } : {}),
    ...(check.openSpot !== undefined ? { openSpot: check.openSpot } : {}),
    ...(check.addedAt !== undefined ? { addedAt: check.addedAt } : {}),
    ...(check.addTransactionId !== undefined ? { addTransactionId: check.addTransactionId } : {}),
    ...(check.dropDoneAt !== undefined ? { dropDoneAt: check.dropDoneAt } : {}),
    ...(check.doneAt !== undefined ? { doneAt: check.doneAt } : {}),
  };
}

// The check a platform add of `fpid` at `at` belongs to, if any: the waiting
// one in memory, or a recent one that's no longer waiting (coversAdd).
async function findCoveringCheck(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  fpid: number,
  at: number,
  waiting: Map<Id<"faAuctionMoveChecks">, CheckDraft>,
): Promise<CheckDraft | null> {
  const recent = await ctx.db
    .query("faAuctionMoveChecks")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .order("desc")
    .take(COVERING_CHECK_SCAN);
  for (const row of recent) {
    const draft = waiting.get(row._id) ?? toDraft(row);
    if (coversAdd(draft, at)) return draft;
  }
  return null;
}

// The drops of `check`'s team's other wins in the same run, for applyAdd's
// swapped-drops rule - read (one indexed read per run, cached) only when the
// transaction has a drop by that team other than the check's own.
async function otherDropsFor(
  ctx: MutationCtx,
  check: CheckDraft,
  txn: PlatformTransaction,
  byCycle: Map<Id<"faAuctionCycles">, Doc<"faAuctionMoveChecks">[]>,
): Promise<Set<number>> {
  const needed = txn.moves.some(
    (move) => move.kind === "drop" && move.teamId === check.teamId && move.fpid !== check.dropFpid,
  );
  if (!needed) return new Set();
  let rows = byCycle.get(check.cycleId);
  if (!rows) {
    rows = await ctx.db
      .query("faAuctionMoveChecks")
      .withIndex("by_cycle", (q) => q.eq("cycleId", check.cycleId))
      .collect();
    byCycle.set(check.cycleId, rows);
  }
  const drops = new Set<number>();
  for (const row of rows) {
    if (row._id !== check._id && row.teamId === check.teamId && row.dropFpid !== undefined) {
      drops.add(row.dropFpid);
    }
  }
  return drops;
}

async function recordClaim(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  txn: PlatformTransaction,
  add: PlatformMove,
  now: number,
): Promise<void> {
  const existing = await ctx.db
    .query("faAuctionPlatformClaims")
    .withIndex("by_season_transaction_fpid", (q) =>
      q.eq("seasonId", seasonId).eq("transactionId", txn.transactionId).eq("fpid", add.fpid),
    )
    .first();
  if (existing) return;
  await ctx.db.insert("faAuctionPlatformClaims", {
    seasonId,
    transactionId: txn.transactionId,
    fpid: add.fpid,
    ...(add.teamId !== undefined ? { teamId: add.teamId } : {}),
    ...(add.teamId === undefined && add.platformTeamName !== undefined
      ? { platformTeamName: add.platformTeamName }
      : {}),
    claimedAt: txn.at,
    ...(txn.faabBid !== undefined ? { faabBid: txn.faabBid } : {}),
    createdAt: now,
  });
}

// Every new transaction is matched against the open move checks (and logged
// so it's never read twice), then every waiting check is re-checked against
// the synced rosters, waiver list and ledger. Runs on every poll for an
// auction league on a provider it supports, new transactions or not, so a
// late or cleared-waivers problem shows up even on a quiet day. Writes only
// what changed.
export const processPlatformMoves = internalMutation({
  args: {
    seasonId: v.id("seasons"),
    provider: providerValidator,
    transactions: v.array(transactionValidator),
    // Logged transactions whose players now all match, or that left the
    // feed (story 201): their unmatchedPlayers flag is cleared. Runs after
    // drops.ts's processDrops, so a drop that matched on this poll is
    // already in its run before its transaction stops being retried.
    resolvedUnmatched: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<{ transactions: number; checks: number }> => {
    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (!settings?.enabled) return { transactions: 0, checks: 0 };
    const now = Date.now();

    for (const transactionId of new Set(args.resolvedUnmatched ?? [])) {
      const row = await ctx.db
        .query("faAuctionProcessedMoves")
        .withIndex("by_season_transaction", (q) =>
          q.eq("seasonId", args.seasonId).eq("transactionId", transactionId),
        )
        .first();
      if (row?.unmatchedPlayers) await ctx.db.patch(row._id, { unmatchedPlayers: undefined });
    }

    const waitingRows = await ctx.db
      .query("faAuctionMoveChecks")
      .withIndex("by_season_status", (q) =>
        q.eq("seasonId", args.seasonId).eq("status", "waiting"),
      )
      .collect();
    const original = new Map(waitingRows.map((row) => [row._id, toDraft(row)]));
    const waiting = new Map(original);

    const fresh: IncomingTransaction[] = [];
    for (const txn of args.transactions) {
      const seen = await ctx.db
        .query("faAuctionProcessedMoves")
        .withIndex("by_season_transaction", (q) =>
          q.eq("seasonId", args.seasonId).eq("transactionId", txn.transactionId),
        )
        .first();
      if (!seen) fresh.push(txn);
    }

    let changed = 0;
    if (fresh.length > 0) {
      // Read before this poll logs anything, so a league's first poll knows
      // it's the first.
      const firstPoll =
        settings.enabledAt === undefined &&
        (await ctx.db
          .query("faAuctionProcessedMoves")
          .withIndex("by_season_transaction", (q) => q.eq("seasonId", args.seasonId))
          .first()) === null;
      const claimsFrom = claimsCheckedFrom({
        enabledAt: settings.enabledAt,
        biddingOpensAt: settings.biddingOpensAt,
        firstPoll,
        now,
      });
      const byCycle = new Map<Id<"faAuctionCycles">, Doc<"faAuctionMoveChecks">[]>();
      const teams = await ctx.db
        .query("seasonTeams")
        .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
        .collect();
      const teamByKey = new Map<string, Id<"seasonTeams">>();
      for (const team of teams) {
        if (team.yahooTeamKey) teamByKey.set(team.yahooTeamKey, team._id);
      }

      // Oldest first, so a player claimed and then moved lands in order.
      fresh.sort((a, b) => a.at - b.at);
      for (const incoming of fresh) {
        const txn: PlatformTransaction = {
          transactionId: incoming.transactionId,
          at: incoming.at,
          ...(incoming.faabBid !== undefined ? { faabBid: incoming.faabBid } : {}),
          moves: incoming.moves.map(({ platformTeamKey, ...move }) => {
            const teamId = platformTeamKey ? teamByKey.get(platformTeamKey) : undefined;
            return { ...move, ...(teamId !== undefined ? { teamId } : {}) };
          }),
        };

        for (const add of txn.moves) {
          if (add.kind !== "add") continue;
          const check = await findCoveringCheck(ctx, args.seasonId, add.fpid, txn.at, waiting);
          if (check && check.status === "waiting") {
            const otherDrops = await otherDropsFor(ctx, check, txn, byCycle);
            waiting.set(check._id, applyAdd(check, txn, add, otherDrops));
            // Taken by another team on a platform waiver claim: the check's
            // otherTeam problem carries it, so it isn't listed twice.
            continue;
          }
          if (check && add.teamId === check.teamId) {
            // The move, already seen on the synced roster: still check the
            // price and the drops (story 210). A closed check is the
            // commissioner's call and is left alone.
            if (check.status === "done" && check.addTransactionId === undefined) {
              const otherDrops = await otherDropsFor(ctx, check, txn, byCycle);
              const patch = checkChanges(check, recheckSeenMove(check, txn, add, otherDrops));
              if (patch) {
                await ctx.db.patch(check._id, patch);
                changed += 1;
              }
            }
            continue;
          }
          // Claims from before the auction was on are history (story 210).
          if (add.source === "waivers" && txn.at > claimsFrom) {
            await recordClaim(ctx, args.seasonId, txn, add, now);
          }
        }
        for (const drop of txn.moves) {
          if (drop.kind !== "drop") continue;
          for (const [id, check] of waiting) {
            waiting.set(id, applyDrop(check, txn, drop));
          }
        }
        await ctx.db.insert("faAuctionProcessedMoves", {
          seasonId: args.seasonId,
          transactionId: incoming.transactionId,
          processedAt: now,
          ...(incoming.unmatchedPlayers ? { unmatchedPlayers: true as const } : {}),
        });
      }
    }

    // The rosters, waiver list and ledger for each waiting check - four
    // indexed reads at most, and only a handful are ever waiting at once.
    const mirrored = (await readFaabMode(ctx, args.seasonId)) === "mirrored";
    for (const [id, draft] of waiting) {
      const row = waitingRows.find((r) => r._id === id)!;
      const facts = await readCheckFacts(ctx, args.seasonId, row, mirrored, now);
      const next = evaluateCheck(draft, facts);
      const patch = checkChanges(original.get(id)!, next);
      if (patch) {
        await ctx.db.patch(id, patch);
        changed += 1;
        // Newly late: the commissioner's moves-not-done alert (story 106).
        const wasLate = original.get(id)!.problems.some((p) => p.kind === "late");
        if (!wasLate && next.problems.some((p) => p.kind === "late")) {
          await scheduleMoveLateAlert(ctx, id);
        }
      }
    }
    return { transactions: fresh.length, checks: changed };
  },
});

async function rosterTeamOf(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  fpid: number,
): Promise<Id<"seasonTeams"> | null> {
  const row = await ctx.db
    .query("rosterPlayers")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", fpid))
    .first();
  return row?.teamId ?? null;
}

async function readCheckFacts(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  check: Doc<"faAuctionMoveChecks">,
  mirrored: boolean,
  now: number,
) {
  const [rosterTeamId, dropTeamId, waiverRow, ledgerEntry] = await Promise.all([
    rosterTeamOf(ctx, seasonId, check.fpid),
    check.dropFpid !== undefined ? rosterTeamOf(ctx, seasonId, check.dropFpid) : null,
    ctx.db
      .query("waiverPlayers")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", seasonId).eq("fpid", check.fpid))
      .first(),
    mirrored && check.price > 0 && check.ledgerEntryId !== undefined
      ? ctx.db.get(check.ledgerEntryId)
      : null,
  ]);
  return {
    now,
    rosterTeamId,
    dropStillOnTeam: dropTeamId === check.teamId,
    onWaivers: waiverRow !== null && (waiverRow.clearsAt === undefined || waiverRow.clearsAt > now),
    faabPending: ledgerEntry?.platformStatus === "pending",
  };
}

export interface MoveProblemRow {
  kind: MoveProblemKind;
  at: number;
  // otherTeam: who has the player (a league team, or the platform's name).
  teamName: string | null;
  viaWaiverClaim: boolean;
  // wrongDrop: who the move dropped instead.
  playerName: string | null;
  // priceDiffers: what the platform charged.
  platformPrice: number | null;
}

export interface MoveCheckRow {
  id: Id<"faAuctionMoveChecks">;
  cycleId: Id<"faAuctionCycles">;
  fpid: number;
  status: Doc<"faAuctionMoveChecks">["status"];
  // Whether each half has shown on the platform yet.
  added: boolean;
  dropped: boolean;
  openSpot: boolean;
  problems: MoveProblemRow[];
}

async function playerName(ctx: QueryCtx, fpid: number): Promise<string> {
  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
    .first();
  return player?.name ?? `Player #${fpid}`;
}

// Commissioner-only: each win's move check, matched to the Results tab's
// rows by cycleId + fpid. Empty for everyone else (managers see the
// results; fixing the platform is the commissioner's job).
export const listMoveChecks = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<MoveCheckRow[]> => {
    const { isCommissioner } = await requireSeasonParticipant(ctx, args.seasonId);
    if (!isCommissioner) return [];
    const rows = await ctx.db
      .query("faAuctionMoveChecks")
      .withIndex("by_season_fpid", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    if (rows.length === 0) return [];
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .collect();
    const teamName = new Map(teams.map((t) => [t._id, t.name]));

    const result: MoveCheckRow[] = [];
    for (const row of rows) {
      const problems: MoveProblemRow[] = [];
      for (const problem of row.problems) {
        problems.push({
          kind: problem.kind,
          at: problem.at,
          teamName:
            problem.teamId !== undefined
              ? (teamName.get(problem.teamId) ?? "Removed team")
              : (problem.platformTeamName ?? null),
          viaWaiverClaim: problem.viaWaiverClaim ?? false,
          playerName: problem.fpid !== undefined ? await playerName(ctx, problem.fpid) : null,
          platformPrice: problem.platformPrice ?? null,
        });
      }
      result.push({
        id: row._id,
        cycleId: row.cycleId,
        fpid: row.fpid,
        status: row.status,
        added: row.addedAt !== undefined,
        dropped: row.dropFpid === undefined || row.dropDoneAt !== undefined,
        openSpot: row.openSpot ?? false,
        problems,
      });
    }
    return result;
  },
});

// Commissioner-only: the commissioner handled a win's move by hand (or it
// doesn't need doing) - the check stops waiting and its problems clear.
export const closeMoveCheck = mutation({
  args: { seasonId: v.id("seasons"), checkId: v.id("faAuctionMoveChecks") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const check = await ctx.db.get(args.checkId);
    if (!check || check.seasonId !== args.seasonId) {
      throw new Error("Move not found.");
    }
    if (check.status === "closed") return;
    await ctx.db.patch(check._id, {
      status: "closed",
      doneAt: Date.now(),
      problems: [],
    });
  },
});

export interface PlatformClaimRow {
  id: Id<"faAuctionPlatformClaims">;
  playerName: string;
  teamName: string | null;
  claimedAt: number;
  faabBid: number | null;
}

// Commissioner-only: platform waiver claims no InfiniFaab result explains,
// newest first, until dismissed. Empty for everyone else.
export const listPlatformClaims = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<PlatformClaimRow[]> => {
    const { isCommissioner } = await requireSeasonParticipant(ctx, args.seasonId);
    if (!isCommissioner) return [];
    const rows = await ctx.db
      .query("faAuctionPlatformClaims")
      .withIndex("by_season_dismissed", (q) =>
        q.eq("seasonId", args.seasonId).eq("dismissedAt", undefined),
      )
      .collect();
    rows.sort((a, b) => b.claimedAt - a.claimedAt);
    const result: PlatformClaimRow[] = [];
    for (const row of rows) {
      const team = row.teamId !== undefined ? await ctx.db.get(row.teamId) : null;
      result.push({
        id: row._id,
        playerName: await playerName(ctx, row.fpid),
        teamName: team?.name ?? row.platformTeamName ?? null,
        claimedAt: row.claimedAt,
        faabBid: row.faabBid ?? null,
      });
    }
    return result;
  },
});

export const dismissPlatformClaim = mutation({
  args: { seasonId: v.id("seasons"), claimId: v.id("faAuctionPlatformClaims") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const row = await ctx.db.get(args.claimId);
    if (!row || row.seasonId !== args.seasonId) {
      throw new Error("Claim not found.");
    }
    if (row.dismissedAt === undefined) {
      await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    }
  },
});
