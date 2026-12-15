import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/bids.ts's BidSheetPlayer.
export interface BidSheetPlayer {
  fpid: number;
  name: string;
  position: string | null;
  // In an IR/taxi spot: can be listed, but doesn't open an active spot.
  reserve: boolean;
}

// Mirrors bids.ts's BidSheetOtherBid.
export interface BidSheetOtherBid {
  fpid: number;
  playerName: string;
  leading: boolean;
  shortDrop: boolean;
  dropFpids: number[];
}

// Mirrors bids.ts's BidSheet. The fields that are null for another team
// (the commissioner bidding as it) are that team's secrets: its max, its
// drop lists and its other bids.
export interface BidSheet {
  ownTeam: boolean;
  cycleId: string;
  cycleType: string;
  closesAt: number;
  currentPrice: number | null;
  leadingTeamName: string | null;
  leading: boolean;
  bidCount: number;
  minBid: number;
  hasBid: boolean;
  myMax: number | null;
  faabRemaining: number;
  committed: number | null;
  winningBids: number | null;
  shortDrop: boolean | null;
  openSpots: number;
  roster: BidSheetPlayer[];
  dropFpids: number[] | null;
  otherBids: BidSheetOtherBid[] | null;
}

export interface BidSheetKey {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
}

// Everything the bid sheet shows for one team's bid on one player. Null
// when no run is open for the player.
export function useBidSheet(args: BidSheetKey | null): BidSheet | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.bids.getBidSheet,
    isAuthenticated && args ? args : "skip",
  );
}

export interface DropAddition {
  fpid: number;
  fpids: number[];
}

// Mirrors convex/infinileague/auction/dropList.ts's BidDropPreview. For
// another team only ok and thisBidShort are filled in.
export interface BidDropPreview {
  ownTeam: boolean;
  ok: boolean;
  thisBidShort: boolean;
  shortBids: Array<{ cycleId: string; fpid: number; playerName: string }>;
  needed: number | null;
  have: number | null;
  shared: Array<{ fpid: number; alsoOnBids: Array<{ fpid: number; playerName: string }> }>;
}

export interface BidDropPreviewArgs extends BidSheetKey {
  maxBid: number;
  // Absent keeps an existing bid's list.
  dropFpids?: number[];
  addDrops?: DropAddition[];
}

// The bid sheet's live drop check for a bid not yet placed (saves nothing).
export function usePreviewBidDrops(
  args: BidDropPreviewArgs | null,
): BidDropPreview | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.dropList.previewBidDrops,
    isAuthenticated && args ? args : "skip",
  );
}

// Saves one open bid's drop list (your own team's only).
export function useSetBidDropList(): (args: {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
  fpids: number[];
}) => Promise<unknown> {
  return useMutation(api.infinileague.auction.dropList.setBidDropList);
}

// Mirrors dropList.ts's MyDropList.
export interface MyBidDrops {
  cycleId: string;
  fpid: number;
  maxBid: number;
  dropFpids: number[];
  shared: Array<{ fpid: number; alsoOnBids: number[] }>;
  leading: boolean;
  shortDrop: boolean;
  plannedDrop: { openSpot: true } | { dropFpid: number } | null;
}

export interface MyDropList {
  teamId: string;
  teamName: string;
  roster: BidSheetPlayer[];
  openSpots: number;
  winningBids: number;
  needed: number;
  have: number;
  // FAAB card: ledger remaining, maxes on bids you're winning, and the part
  // of those on flagged bids. Bidding power = faabRemaining - winningMaxTotal.
  faabRemaining: number;
  winningMaxTotal: number;
  flaggedMaxTotal: number;
  bids: MyBidDrops[];
}

// Your own teams' bids and their drop lists - the Bids tab's "if bidding
// closed now" plan and its invalid-bid warnings.
export function useMyDropList(seasonId: Id<"seasons">): MyDropList[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.dropList.getMyDropList,
    isAuthenticated ? { seasonId } : "skip",
  );
}
