import { v } from "convex/values";
import { internalQuery, type ActionCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { DropCandidate } from "../../infinileague/auction/drops";
import type { IncomingTransaction } from "../../infinileague/auction/moveChecks";
import { fetchYahooApi, findNodesByKey, mergeYahooFields } from "./client";
import { withYahooToken } from "./oauth";
import { describeUnmatchedPlayers, matchPlayersToFpids } from "./league";

/**
 * Yahoo's side of infinifaab's transactions poll (convex/infinileague/
 * auction/drops.ts): the league's 50 most recent transactions, read once
 * per poll for two jobs -
 * - drop detection: each player whose transaction_data says he was dropped
 *   (standalone drops and the drop half of an add/drop alike);
 * - the move check (story 96, convex/infinileague/auction/moveChecks.ts):
 *   every add and drop, with the team it went to or left, where an add came
 *   from (Yahoo's source_type: "waivers" or "freeagents") and the FAB bid
 *   when the transaction carries one.
 * Only transactions the move check hasn't read yet are matched to players
 * (listUnprocessedTransactions), so a quiet league costs one indexed read
 * per transaction per poll and no player lookups. Defenses (position DEF)
 * resolve by team through the same matcher the roster sync uses.
 * Unfiltered by type, since "add/drop" isn't a documented `types` filter
 * value.
 *
 * NOT verified against a live response (see YAHOO.md - this repo's whole
 * Yahoo integration carries that caveat; story 141 is the live check).
 * Parsed defensively from the documented shape: each transaction is
 * [meta, { players }], each player [fields..., { transaction_data }],
 * timestamp in Unix seconds. Only "successful" transactions count - a
 * pending waiver claim isn't one yet.
 */
const TRANSACTIONS_PATH_SUFFIX = "/transactions;count=50";

// Name/position/team -> fpid for each player, by position in the input
// list - same matcher the Yahoo roster sync uses.
export const resolveYahooTransactionFpids = internalQuery({
  args: {
    players: v.array(
      v.object({ name: v.string(), position: v.string(), teamAbbr: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, args): Promise<Array<{ index: number; fpid: number }>> => {
    return await matchPlayersToFpids(ctx, args.players);
  },
});

export interface YahooTransactionPlayer {
  name: string;
  position: string;
  teamAbbr?: string;
  kind: "add" | "drop";
  // add: where he came from. drop: unused.
  source?: "waivers" | "freeagents" | "other";
  // add: the team he went to. drop: the team he left.
  teamKey?: string;
  teamName?: string;
}

export interface YahooTransaction {
  transactionId: string;
  at: number;
  faabBid?: number;
  players: YahooTransactionPlayer[];
}

function transactionData(playerNode: unknown): Record<string, unknown> {
  const fields = mergeYahooFields(playerNode);
  const data = fields.transaction_data;
  const entry = Array.isArray(data) ? data[0] : data;
  return entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function addSource(sourceType: unknown): "waivers" | "freeagents" | "other" {
  if (sourceType === "waivers") return "waivers";
  if (sourceType === "freeagents") return "freeagents";
  return "other";
}

// Every successful transaction's adds and drops, newest first as Yahoo
// lists them. Trades and anything else that isn't an add or a drop are
// left out.
export function parseYahooTransactions(json: unknown): YahooTransaction[] {
  const result: YahooTransaction[] = [];
  for (const txnNode of findNodesByKey(json, "transaction")) {
    const meta = mergeYahooFields(txnNode);
    const key = meta.transaction_key ?? meta.transaction_id;
    if ((typeof key !== "string" && typeof key !== "number") || meta.status !== "successful") {
      continue;
    }
    const seconds = Number(meta.timestamp);
    const at = Number.isFinite(seconds) ? seconds * 1000 : Date.now();
    const bid = Number(meta.faab_bid);
    const players: YahooTransactionPlayer[] = [];
    for (const playerNode of findNodesByKey(txnNode, "player")) {
      const data = transactionData(playerNode);
      if (data.type !== "add" && data.type !== "drop") continue;
      const fields = mergeYahooFields(playerNode);
      const name = (fields.name as { full?: unknown } | undefined)?.full;
      const position = fields.display_position;
      if (typeof name !== "string" || typeof position !== "string") continue;
      const teamAbbr = str(fields.editorial_team_abbr);
      const teamKey = str(data.type === "add" ? data.destination_team_key : data.source_team_key);
      const teamName = str(
        data.type === "add" ? data.destination_team_name : data.source_team_name,
      );
      players.push({
        name,
        position,
        ...(teamAbbr ? { teamAbbr } : {}),
        kind: data.type,
        ...(data.type === "add" ? { source: addSource(data.source_type) } : {}),
        ...(teamKey ? { teamKey } : {}),
        ...(teamName ? { teamName } : {}),
      });
    }
    if (players.length === 0) continue;
    result.push({
      transactionId: `yahoo:${key}`,
      at,
      ...(meta.faab_bid !== undefined && Number.isFinite(bid) ? { faabBid: bid } : {}),
      players,
    });
  }
  return result;
}

// The poll's Yahoo read: the drops for drop detection and the transactions
// for the move check, both from the transactions it hasn't read before.
export async function fetchYahooTransactions(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
): Promise<{ drops: DropCandidate[]; transactions: IncomingTransaction[] }> {
  if (!season.yahooLeagueKey) return { drops: [], transactions: [] };
  const json = await withYahooToken(ctx, league.ownerId, (accessToken) =>
    fetchYahooApi<unknown>(accessToken, `/league/${season.yahooLeagueKey}${TRANSACTIONS_PATH_SUFFIX}`),
  );

  const parsed = parseYahooTransactions(json);
  if (parsed.length === 0) return { drops: [], transactions: [] };
  const fresh = new Set<string>(
    await ctx.runQuery(internal.infinileague.auction.moveChecks.listUnprocessedTransactions, {
      seasonId: season._id,
      transactionIds: parsed.map((txn) => txn.transactionId),
    }),
  );
  const newTxns = parsed.filter((txn) => fresh.has(txn.transactionId));
  if (newTxns.length === 0) return { drops: [], transactions: [] };

  const flat = newTxns.flatMap((txn) => txn.players.map((player) => ({ txn, player })));
  const lookups = flat.map(({ player }) => ({
    name: player.name,
    position: player.position,
    ...(player.teamAbbr ? { teamAbbr: player.teamAbbr } : {}),
  }));
  const matches: Array<{ index: number; fpid: number }> = await ctx.runQuery(
    internal.infinidraft.yahoo.transactions.resolveYahooTransactionFpids,
    { players: lookups },
  );
  await ctx.runMutation(internal.infinidraft.yahoo.alerts.reportUnmatchedPlayers, {
    ownerId: league.ownerId,
    seasonId: season._id,
    source: "transactions",
    players: describeUnmatchedPlayers(lookups, matches),
  });
  return buildPollInput(newTxns, flat, matches);
}

// Matched players back into drops and move-check transactions. A
// transaction whose players all failed to match still goes to the move
// check (with no moves), so it's logged and not looked up again.
export function buildPollInput(
  txns: YahooTransaction[],
  flat: Array<{ txn: YahooTransaction; player: YahooTransactionPlayer }>,
  matches: Array<{ index: number; fpid: number }>,
): { drops: DropCandidate[]; transactions: IncomingTransaction[] } {
  const fpidAt = new Map(matches.map(({ index, fpid }) => [index, fpid]));
  const movesByTxn = new Map<string, IncomingTransaction["moves"]>();
  const drops: DropCandidate[] = [];
  flat.forEach(({ txn, player }, index) => {
    const fpid = fpidAt.get(index);
    if (fpid === undefined) return;
    if (player.kind === "drop") {
      drops.push({ transactionId: txn.transactionId, fpid, droppedAt: txn.at });
    }
    const moves = movesByTxn.get(txn.transactionId) ?? [];
    moves.push({
      fpid,
      kind: player.kind,
      ...(player.source ? { source: player.source } : {}),
      ...(player.teamKey ? { platformTeamKey: player.teamKey } : {}),
      ...(player.teamName ? { platformTeamName: player.teamName } : {}),
    });
    movesByTxn.set(txn.transactionId, moves);
  });
  return {
    drops,
    transactions: txns.map((txn) => ({
      transactionId: txn.transactionId,
      at: txn.at,
      ...(txn.faabBid !== undefined ? { faabBid: txn.faabBid } : {}),
      moves: movesByTxn.get(txn.transactionId) ?? [],
    })),
  };
}
