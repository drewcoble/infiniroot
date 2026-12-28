import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/waiverOrder.ts's WaiverOrderPayload.
export interface WaiverOrderRow {
  teamId: string;
  name: string;
  position: number | null;
  providerPosition: number | null;
}

export interface WaiverOrder {
  teams: WaiverOrderRow[];
  provider: string | null;
  differsFromProvider: boolean;
}

// InfiniFaab's own waiver order, which decides auction ties - every team
// can read it; only the commissioner can change it.
export function useWaiverOrder(seasonId: Id<"seasons">): WaiverOrder | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.waiverOrder.getWaiverOrder,
    isAuthenticated ? { seasonId } : "skip",
  );
}

export function useSetWaiverOrder(): (args: {
  seasonId: Id<"seasons">;
  teamIds: Id<"seasonTeams">[];
}) => Promise<null> {
  return useMutation(api.infinileague.auction.waiverOrder.setWaiverOrder);
}

export function useReseedWaiverOrder(): (args: { seasonId: Id<"seasons"> }) => Promise<null> {
  return useMutation(api.infinileague.auction.waiverOrder.reseedWaiverOrder);
}
