import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import type { CycleType } from "./CycleType";

export type FaabMode = "infinifaab" | "mirrored";

// Mirrors convex/infinileague/auction/ledger.ts's FaabLedgerRow.
export interface FaabLedgerRow {
  id: string;
  kind: "award" | "adjustment" | "trade" | "awardVoid";
  amount: number;
  createdAt: number;
  playerName: string | null;
  cycleType: CycleType | null;
  note: string | null;
  platformStatus: "pending" | "settled" | null;
  // An award the commissioner voided (story 97).
  voided: boolean;
  // A FAAB trade: the other team - traded to when amount is negative, from
  // when it's positive.
  counterpartyTeamName: string | null;
}

// Mirrors convex/infinileague/auction/ledger.ts's FaabLedger.
export interface FaabLedger {
  teamId: string;
  teamName: string;
  mode: FaabMode;
  provider: string | null;
  budget: number;
  remaining: number;
  entries: FaabLedgerRow[];
}

// Mirrors convex/infinileague/auction/ledger.ts's FaabMismatchRow.
export interface FaabMismatchRow {
  id: string;
  teamId: string;
  teamName: string;
  kind?: "drop";
  platformSpentBefore: number;
  platformSpentAfter: number;
  pendingTotal: number;
  createdAt: number;
}

// One team's FAAB ledger, newest first - your own team's when teamId is
// left out (only the commissioner can ask for another team's). Null when
// the viewer has no team of their own.
export function useFaabLedger(
  seasonId: Id<"seasons">,
  teamId?: Id<"seasonTeams">,
): FaabLedger | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.ledger.getFaabLedger,
    isAuthenticated ? { seasonId, ...(teamId ? { teamId } : {}) } : "skip",
  );
}

// Platform FAAB changes InfiniFaab couldn't match to its awards - the
// commissioner's to review; always empty for everyone else.
export function useFaabMismatches(seasonId: Id<"seasons">): FaabMismatchRow[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.ledger.listFaabMismatches,
    isAuthenticated ? { seasonId } : "skip",
  );
}

export function useAdjustFaab(): (args: {
  seasonId: Id<"seasons">;
  teamId: Id<"seasonTeams">;
  amount: number;
  note: string;
  // The run it's made from on the Results tab, for that run's history.
  cycleId?: Id<"faAuctionCycles">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.ledger.adjustFaab);
}

export function useMarkAwardOnPlatform(): (args: {
  seasonId: Id<"seasons">;
  entryId: Id<"faAuctionLedger">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.ledger.markAwardOnPlatform);
}

export function useDismissFaabMismatch(): (args: {
  seasonId: Id<"seasons">;
  mismatchId: Id<"faAuctionFaabMismatches">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.ledger.dismissFaabMismatch);
}

export function useAcceptFaabDrop(): (args: {
  seasonId: Id<"seasons">;
  mismatchId: Id<"faAuctionFaabMismatches">;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.ledger.acceptFaabDrop);
}
