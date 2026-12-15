import { useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

export interface PlaceBidArgs {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
  maxBid: number;
  // The bid's own ordered drop list - absent keeps an existing bid's list.
  dropFpids?: number[];
  // Players added to the team's other bids' lists in the same call (the
  // bid sheet's "fix your other bids" step). Your own team only.
  addDrops?: Array<{ fpid: number; fpids: number[] }>;
}

// Mirrors convex/infinileague/auction/bids.ts's PlaceBidResult -
// matchedLeader means the bid tied the leader's max but isn't winning.
export interface PlaceBidResult {
  leading: boolean;
  matchedLeader: boolean;
  // Match and apply waiver only: the waiver went on and took the lead.
  waiverApplied: boolean;
}

// BidModal's own submit-lifecycle (loading/error state) stays local to the
// component - this just keeps the mutation reference itself out of view
// code, same as every query hook here.
export function usePlaceBid(): (args: PlaceBidArgs) => Promise<PlaceBidResult> {
  return useMutation(api.infinileague.auction.bids.placeBid);
}

// Match and apply waiver #N - the all-in match (a bid of exactly your
// available FAAB, equal to the winning bid) with your waiver, as one action.
export function useMatchAndApplyWaiver(): (args: PlaceBidArgs) => Promise<PlaceBidResult> {
  return useMutation(api.infinileague.auction.bids.matchAndApplyWaiver);
}
