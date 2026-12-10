import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { DropCandidate } from "../infinileague/auction/drops";
import { fetchEspnLeague } from "./league";

/**
 * ESPN's side of infinifaab's drop detection (convex/infinileague/auction/
 * drops.ts): every executed DROP item in the given weeks' transactions
 * (`mTransactions2`, scoped by scoringPeriodId - one per NFL week). Drops
 * ride along inside FREEAGENT/WAIVER add-drops as well as standalone
 * drops. Shape confirmed live against league 164483.
 */

interface EspnTransaction {
  id: string;
  status: string;
  processDate?: number;
  proposedDate?: number;
  items?: Array<{ type: string; playerId: number }>;
}

export async function fetchEspnDrops(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  weeks: number[],
): Promise<DropCandidate[]> {
  if (!season.espnLeagueId) return [];
  const raw: Array<{ transactionId: string; espnId: number; droppedAt: number }> = [];
  for (const week of weeks) {
    const league = (await fetchEspnLeague(season.espnLeagueId, season.year, ["mTransactions2"], {
      scoringPeriodId: String(week),
    })) as { transactions?: EspnTransaction[] };
    for (const txn of league.transactions ?? []) {
      if (txn.status !== "EXECUTED") continue;
      const droppedAt = txn.processDate ?? txn.proposedDate ?? Date.now();
      for (const item of txn.items ?? []) {
        if (item.type !== "DROP") continue;
        raw.push({ transactionId: `espn:${txn.id}`, espnId: item.playerId, droppedAt });
      }
    }
  }
  if (raw.length === 0) return [];

  // The crosswalk join only - a drop's name/position aren't in the
  // transaction, so there's no name-match fallback for crosswalk misses.
  // A D/ST's id is -16000 - proTeamId, which resolves by team instead.
  const resolved: Array<{ espnId: number; fpid: number }> = await ctx.runQuery(
    internal.espn.league.resolveEspnPlayersToFpids,
    {
      players: [...new Set(raw.map((r) => r.espnId))].map((espnId) =>
        espnId < 0
          ? { espnId, name: "", position: "DST", proTeamId: -16000 - espnId }
          : { espnId, name: "" },
      ),
    },
  );
  const fpidByEspnId = new Map(resolved.map((r) => [r.espnId, r.fpid]));
  return raw.flatMap(({ transactionId, espnId, droppedAt }) => {
    const fpid = fpidByEspnId.get(espnId);
    return fpid !== undefined ? [{ transactionId, fpid, droppedAt }] : [];
  });
}
