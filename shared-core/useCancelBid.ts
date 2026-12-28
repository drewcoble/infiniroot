import { useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Takes back a $0 bid while its run is open (bids over $0 are locked in -
// see convex/infinileague/auction/bids.ts's cancelBid).
export function useCancelBid(): (args: {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  fpid: number;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.bids.cancelBid);
}
