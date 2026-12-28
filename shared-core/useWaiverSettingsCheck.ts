import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/lib/waiverSettingsCheck.ts's WaiverSettingCheck.
export interface WaiverSettingCheck {
  key: string;
  // The setting's name as the platform shows it.
  label: string;
  recommended: string;
  // null: InfiniFaab can't read it - the commissioner confirms it by hand.
  current: string | null;
  status: "ok" | "needsChange" | "confirmByHand";
  why: string;
}

// Mirrors convex/infinileague/auction/settingsCheck.ts's
// WaiverSettingsCheckResult.
export interface WaiverSettingsCheck {
  provider: "yahoo" | "sleeper" | "espn";
  readAt: number | null;
  settings: WaiverSettingCheck[];
  needsChange: number;
}

export const WAIVER_PROVIDER_NAMES: Record<WaiverSettingsCheck["provider"], string> = {
  yahoo: "Yahoo",
  sleeper: "Sleeper",
  espn: "ESPN",
};

// The league's live waiver settings against InfiniFaab's recommendations
// (story 86) - commissioner only; null for anyone else and for a league
// with no platform. Skipped for non-commissioners so they never subscribe.
export function useWaiverSettingsCheck(
  seasonId: Id<"seasons">,
  isCommissioner: boolean,
): WaiverSettingsCheck | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.settingsCheck.getWaiverSettingsCheck,
    isAuthenticated && isCommissioner ? { seasonId } : "skip",
  );
}
