import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/lib/auctionCorrections.ts's CorrectionRow (story 97).
export interface CorrectionRow {
  id: string;
  cycleId: string | null;
  kind: "voidAward" | "faabAdjustment";
  teamName: string;
  playerName: string | null;
  // A void: the price the win had. An adjustment: the signed change.
  amount: number;
  note: string;
  movedToRunDate: string | null;
  byName: string;
  createdAt: number;
}

export type VoidFaabEffect = "infinifaab" | "pendingOnPlatform" | "chargedOnPlatform" | "none";

export type VoidNextRun =
  | { kind: "rostered"; teamName: string | null }
  | { kind: "wonSince"; teamName: string | null; runClosedAt: number }
  | { kind: "alreadyInRun"; cycleId: string; closesAt: number }
  | { kind: "nextRun"; type: "daily" | "weekly"; runDate: string; closesAt: number }
  | { kind: "none" };

// Mirrors convex/infinileague/auction/corrections.ts's VoidAwardPreview.
export interface VoidAwardPreview {
  playerName: string;
  teamId: string;
  teamName: string;
  price: number;
  provider: string | null;
  faabEffect: VoidFaabEffect;
  remainingBefore: number;
  remainingAfter: number;
  dropPlayerName: string | null;
  usedOpenSpot: boolean;
  addedOnPlatform: boolean | null;
  wonOnWaiver: boolean;
  nextRun: VoidNextRun;
}

// The commissioner's review of voiding one win - passing null skips it (no
// win picked yet). Null back when there's no win to void there any more.
export function usePreviewVoidAward(
  args: { seasonId: Id<"seasons">; cycleId: Id<"faAuctionCycles">; fpid: number } | null,
): VoidAwardPreview | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.corrections.previewVoidAward,
    isAuthenticated && args ? args : "skip",
  );
}

export function useVoidAward(): (args: {
  seasonId: Id<"seasons">;
  cycleId: Id<"faAuctionCycles">;
  fpid: number;
  expectedTeamId: Id<"seasonTeams">;
  note: string;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.corrections.voidAward);
}
