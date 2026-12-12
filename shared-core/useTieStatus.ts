import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/bids.ts's TieStatus.
export interface TieStatus {
  cycleId: string;
  fpid: number;
  price: number;
  leading: boolean;
  onWaiver: boolean;
  rivalTeamName: string;
  rivalWaiverPosition: number | null;
  rivalOnWaiver: boolean;
  myWaiverPosition: number | null;
  myWaiverApplied: boolean;
  waiverHeldOn: { fpid: number; playerName: string } | null;
  canApplyWaiver: boolean;
  blockedReason: "noPosition" | "usedElsewhere" | "spotBehind" | null;
  rivalCanAnswerWithWaiver: boolean;
}

// One of your bids tied at the top max - what the bid sheet shows after a
// bid matches the leader (Increase bid / Apply waiver #N), and what the old
// leader sees once a waiver is applied against it. Null when not tied.
export function useTieStatus(
  args: { seasonId: Id<"seasons">; teamId: Id<"seasonTeams">; fpid: number } | null,
): TieStatus | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.bids.getTieStatus,
    isAuthenticated && args ? args : "skip",
  );
}

// Mirrors convex/infinileague/auction/bids.ts's AllInOption.
export interface AllInOption {
  price: number;
  myWaiverPosition: number;
  leaderTeamName: string;
  leaderWaiverPosition: number | null;
  leaderCanAnswerWithWaiver: boolean;
}

// Whether the bid sheet offers Match and apply waiver #N: the winning bid
// equals your available FAAB exactly and your waiver is free. Null if not.
export function useAllInOption(
  args: { seasonId: Id<"seasons">; teamId: Id<"seasonTeams">; fpid: number } | null,
): AllInOption | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.bids.getAllInOption,
    isAuthenticated && args ? args : "skip",
  );
}

// Applies your waiver spot to a tie you're losing (one per cycle, can't be
// moved - see bids.ts's applyWaiver).
export function useApplyWaiver(): (args: {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.bids.applyWaiver);
}
