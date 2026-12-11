import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/cycles.ts's AuctionRunReport.
export interface AuctionRunReport {
  cycleId: string;
  closesAt: number;
  waiverOrderBefore: string[] | null;
  waiverOrderAfter: string[] | null;
  // Commissioner only - empty for everyone else.
  warnings: string[];
}

// Closed runs whose ties moved the waiver order or left a warning - the
// Results tab shows these under each run.
export function useAuctionRunReports(
  seasonId: Id<"seasons">,
): AuctionRunReport[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.cycles.listRunReports,
    isAuthenticated ? { seasonId } : "skip",
  );
}
