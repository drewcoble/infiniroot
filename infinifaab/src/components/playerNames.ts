import type { BidSheetPlayer } from "@shared-core/useBidSheet";

// A rostered player's name for the bid sheet, by fpid.
export function playerName(rosterById: Map<number, BidSheetPlayer>, fpid: number): string {
  return rosterById.get(fpid)?.name ?? `Player #${fpid}`;
}
