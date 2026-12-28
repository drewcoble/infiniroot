import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

export type MoveProblemKind =
  | "otherTeam"
  | "wrongDrop"
  | "priceDiffers"
  | "faabNotCharged"
  | "clearedWaivers"
  | "late";

// Mirrors convex/infinileague/auction/moveChecks.ts's MoveProblemRow.
export interface MoveProblemRow {
  kind: MoveProblemKind;
  at: number;
  teamName: string | null;
  viaWaiverClaim: boolean;
  playerName: string | null;
  platformPrice: number | null;
}

// Mirrors convex/infinileague/auction/moveChecks.ts's MoveCheckRow.
export interface MoveCheckRow {
  id: string;
  cycleId: string;
  fpid: number;
  status: "waiting" | "done" | "closed";
  added: boolean;
  dropped: boolean;
  openSpot: boolean;
  problems: MoveProblemRow[];
}

// Mirrors convex/infinileague/auction/moveChecks.ts's PlatformClaimRow.
export interface PlatformClaimRow {
  id: string;
  playerName: string;
  teamName: string | null;
  claimedAt: number;
  faabBid: number | null;
}

// Whether each win's move landed on the platform (story 96) - the
// commissioner's; always empty for everyone else.
export function useMoveChecks(seasonId: Id<"seasons">): MoveCheckRow[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.moveChecks.listMoveChecks,
    isAuthenticated ? { seasonId } : "skip",
  );
}

// Platform waiver claims no InfiniFaab result explains - the commissioner's
// to reverse; always empty for everyone else.
export function usePlatformClaims(seasonId: Id<"seasons">): PlatformClaimRow[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.moveChecks.listPlatformClaims,
    isAuthenticated ? { seasonId } : "skip",
  );
}

export function useCloseMoveCheck(): (args: {
  seasonId: Id<"seasons">;
  checkId: Id<"faAuctionMoveChecks">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.moveChecks.closeMoveCheck);
}

export function useDismissPlatformClaim(): (args: {
  seasonId: Id<"seasons">;
  claimId: Id<"faAuctionPlatformClaims">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.moveChecks.dismissPlatformClaim);
}
