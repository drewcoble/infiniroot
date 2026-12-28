import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import type { CorrectionRow } from "./useCorrections";

// Mirrors convex/infinileague/auction/cycles.ts's AuctionRunReport.
export interface AuctionRunReport {
  cycleId: string;
  closesAt: number;
  waiverOrderBefore: string[] | null;
  waiverOrderAfter: string[] | null;
  // Commissioner only - empty for everyone else.
  warnings: string[];
  // False when the platform sync right before close didn't work.
  rostersConfirmed: boolean;
  // Commissioner only: when the run's first win has to be applied on the
  // platform (story 89). Null for everyone else, or when unknown.
  finishBy: number | null;
  // Story 97: the commissioner's corrections to this run, oldest first.
  // Managers see voids and their own teams' adjustments.
  corrections: CorrectionRow[];
}

// Closed runs whose ties moved the waiver order, left a warning, closed
// without confirmed rosters or were corrected - the Results tab shows these
// under each run.
export function useAuctionRunReports(
  seasonId: Id<"seasons">,
): AuctionRunReport[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.cycles.listRunReports,
    isAuthenticated ? { seasonId } : "skip",
  );
}
