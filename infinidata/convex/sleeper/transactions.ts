import type { DropCandidate } from "../infinileague/auction/drops";

/**
 * Sleeper's side of infinifaab's drop detection (convex/infinileague/
 * auction/drops.ts): every completed drop in the given weeks' transaction
 * rounds. drops.ts decides which daily run each one joins.
 */

interface SleeperTransaction {
  transaction_id: string;
  status: string;
  drops: Record<string, number> | null;
  created?: number;
  status_updated?: number;
}

async function fetchSleeperTransactionsForRound(
  sleeperLeagueId: string,
  round: number,
): Promise<SleeperTransaction[]> {
  const response = await fetch(
    `https://api.sleeper.app/v1/league/${sleeperLeagueId}/transactions/${round}`,
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Sleeper transactions request failed: ${response.status} ${response.statusText}` +
        (body ? ` - ${body}` : ""),
    );
  }
  return await response.json();
}

export async function fetchSleeperDrops(
  sleeperLeagueId: string,
  weeks: number[],
): Promise<DropCandidate[]> {
  const drops: DropCandidate[] = [];
  for (const week of weeks) {
    const transactions = await fetchSleeperTransactionsForRound(sleeperLeagueId, week);
    for (const txn of transactions) {
      if (txn.status !== "complete" || !txn.drops) continue;
      // status_updated is when a waiver claim actually processed; created
      // is when it was put in (the same moment for a free-agent drop).
      const droppedAt = txn.status_updated ?? txn.created ?? Date.now();
      for (const playerId of Object.keys(txn.drops)) {
        // fpid IS Sleeper's numeric player_id in this app (see
        // convex/sleeper/playerLinks.ts) - DST rows use a team
        // abbreviation as their Sleeper id instead, which Number()
        // rejects here (waivers on defenses aren't modeled).
        const fpid = Number(playerId);
        if (!Number.isFinite(fpid)) continue;
        drops.push({ transactionId: `sleeper:${txn.transaction_id}`, fpid, droppedAt });
      }
    }
  }
  return drops;
}
