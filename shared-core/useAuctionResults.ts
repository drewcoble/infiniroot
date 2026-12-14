import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/cycles.ts's AuctionResultRow.
export interface AuctionResultRow {
  cycleId: string;
  closesAt: number;
  fpid: number;
  playerName: string | null;
  winnerTeamName: string | null;
  price: number | null;
  howWon: "onlyBid" | "outbid" | "tieBidFirst" | "tieWaiver" | null;
  waiverPosition: number | null;
  // The player the win drops, or usedOpenSpot when it filled an open spot.
  dropPlayerName: string | null;
  usedOpenSpot: boolean;
  // The player cleared waivers on the platform before the run closed
  // (story 89, Yahoo only).
  clearedEarly: boolean;
  // Commissioner only: when this win has to be applied on the platform.
  finishBy: number | null;
  // Story 97: the commissioner voided this win - the team that had won it,
  // and when. No one gets the player.
  voidedTeamName: string | null;
  voidedAt: number | null;
}

// Every closed auction cycle's results for a season, flat (one row per
// fpid) - the Results tab groups these by cycleId itself.
export function useAuctionResults(
  seasonId: Id<"seasons">,
): AuctionResultRow[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.cycles.listResults,
    isAuthenticated ? { seasonId } : "skip",
  );
}
