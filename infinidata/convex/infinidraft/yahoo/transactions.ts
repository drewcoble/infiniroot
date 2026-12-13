import { v } from "convex/values";
import { internalQuery, type ActionCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { DropCandidate } from "../../infinileague/auction/drops";
import { fetchYahooApi, findNodesByKey, mergeYahooFields } from "./client";
import { withYahooToken } from "./oauth";
import { describeUnmatchedPlayers, matchPlayersToFpids } from "./league";

/**
 * Yahoo's side of infinifaab's drop detection (convex/infinileague/auction/
 * drops.ts): the league's most recent transactions, keeping each player
 * whose transaction_data says he was dropped - standalone drops and the
 * drop half of an add/drop alike. Defenses (position DEF) resolve by team
 * through the same matcher the roster sync uses. Unfiltered by type, since "add/drop"
 * isn't a documented `types` filter value.
 *
 * NOT verified against a live response (see YAHOO.md - this repo's whole
 * Yahoo integration carries that caveat). Parsed defensively from the
 * documented shape: each transaction is [meta, { players }], each player
 * [fields..., { transaction_data }], timestamp in Unix seconds.
 */
const TRANSACTIONS_PATH_SUFFIX = "/transactions;count=50";

// Name/position/team -> fpid for each dropped player, by position in the
// input list - same matcher the Yahoo roster sync uses.
export const resolveYahooDropFpids = internalQuery({
  args: {
    players: v.array(
      v.object({ name: v.string(), position: v.string(), teamAbbr: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, args): Promise<Array<{ index: number; fpid: number }>> => {
    return await matchPlayersToFpids(ctx, args.players);
  },
});

function transactionDataType(playerNode: unknown): string | undefined {
  const fields = mergeYahooFields(playerNode);
  const data = fields.transaction_data;
  const entry = Array.isArray(data) ? data[0] : data;
  const type = entry && typeof entry === "object" ? (entry as { type?: unknown }).type : undefined;
  return typeof type === "string" ? type : undefined;
}

export async function fetchYahooDrops(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
): Promise<DropCandidate[]> {
  if (!season.yahooLeagueKey) return [];
  const json = await withYahooToken(ctx, league.ownerId, (accessToken) =>
    fetchYahooApi<unknown>(accessToken, `/league/${season.yahooLeagueKey}${TRANSACTIONS_PATH_SUFFIX}`),
  );

  const raw: Array<{
    transactionId: string;
    droppedAt: number;
    player: { name: string; position: string; teamAbbr?: string };
  }> = [];
  for (const txnNode of findNodesByKey(json, "transaction")) {
    const meta = mergeYahooFields(txnNode);
    const key = meta.transaction_key ?? meta.transaction_id;
    if ((typeof key !== "string" && typeof key !== "number") || meta.status !== "successful") {
      continue;
    }
    const seconds = Number(meta.timestamp);
    const droppedAt = Number.isFinite(seconds) ? seconds * 1000 : Date.now();
    for (const playerNode of findNodesByKey(txnNode, "player")) {
      if (transactionDataType(playerNode) !== "drop") continue;
      const fields = mergeYahooFields(playerNode);
      const name = (fields.name as { full?: unknown } | undefined)?.full;
      const position = fields.display_position;
      if (typeof name !== "string" || typeof position !== "string") continue;
      const teamAbbr =
        typeof fields.editorial_team_abbr === "string" ? fields.editorial_team_abbr : undefined;
      raw.push({
        transactionId: `yahoo:${key}`,
        droppedAt,
        player: { name, position, ...(teamAbbr ? { teamAbbr } : {}) },
      });
    }
  }
  if (raw.length === 0) return [];

  const matches: Array<{ index: number; fpid: number }> = await ctx.runQuery(
    internal.infinidraft.yahoo.transactions.resolveYahooDropFpids,
    { players: raw.map((r) => r.player) },
  );
  await ctx.runMutation(internal.infinidraft.yahoo.alerts.reportUnmatchedPlayers, {
    ownerId: league.ownerId,
    seasonId: season._id,
    source: "transactions",
    players: describeUnmatchedPlayers(
      raw.map((r) => r.player),
      matches,
    ),
  });
  return matches.flatMap(({ index, fpid }) => {
    const drop = raw[index];
    return drop ? [{ transactionId: drop.transactionId, fpid, droppedAt: drop.droppedAt }] : [];
  });
}
