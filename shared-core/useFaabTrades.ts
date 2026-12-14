import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/faabTrades.ts's FaabTradeRow.
export interface FaabTradeRow {
  id: string;
  fromTeamId: string;
  fromTeamName: string;
  toTeamId: string;
  toTeamName: string;
  amount: number;
  note: string;
  createdAt: number;
}

// The league's FAAB trades, newest first (since a time when given) - the
// commissioner's; always empty for everyone else.
export function useFaabTrades(
  seasonId: Id<"seasons">,
  since?: number,
): FaabTradeRow[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.faabTrades.listFaabTrades,
    isAuthenticated ? { seasonId, ...(since !== undefined ? { since } : {}) } : "skip",
  );
}

// Commissioner-only: moves FAAB from one team to another, both sides at
// once. Refused while the league's setting is off, while FAAB is mirrored
// on the platform, or when it would leave the giving team below $0 or below
// the dollars held by bids it's winning.
export function useRecordFaabTrade(): (args: {
  seasonId: Id<"seasons">;
  fromTeamId: Id<"seasonTeams">;
  toTeamId: Id<"seasonTeams">;
  amount: number;
  note: string;
}) => Promise<Id<"faAuctionFaabTrades">> {
  return useMutation(api.infinileague.auction.faabTrades.recordFaabTrade);
}

// Commissioner-only: the league's "FAAB can be traded" setting.
export function useSetFaabTradesAllowed(): (args: {
  seasonId: Id<"seasons">;
  allowed: boolean;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.settings.setFaabTradesAllowed);
}
