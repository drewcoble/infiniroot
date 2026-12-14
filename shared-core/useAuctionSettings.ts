import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import type { FaabMode } from "./useFaabLedger";
import type { SeasonCalendarFields } from "./useSeasonCalendar";

// Mirrors convex/infinileague/auction/settings.ts's stored/default shape.
export interface AuctionSettings {
  enabled: boolean;
  closeWeekday: number;
  closeHour: number;
  closeMinute: number;
  timeZone: string;
  minIncrement: number;
  startingBid: number;
  antiSnipeMinutes: number;
  dropDelayDays: number;
  faabMode: FaabMode;
  // Whether the commissioner can record FAAB traded between teams.
  faabTradesAllowed: boolean;
}

// The settings plus the season calendar (story 120), when it's set.
export type AuctionSettingsWithCalendar = AuctionSettings & SeasonCalendarFields;

// Any season participant can read these (close time and bid steps for the
// boards) - only the commissioner-only mutation (settings.ts's
// updateAuctionSettings) is access-restricted, not this read.
export function useAuctionSettings(
  seasonId: Id<"seasons">,
): AuctionSettingsWithCalendar | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.settings.getAuctionSettings,
    isAuthenticated ? { seasonId } : "skip",
  );
}
