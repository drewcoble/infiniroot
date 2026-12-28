import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import type { CycleType } from "./CycleType";

// Mirrors convex/infinileague/auction/jobHealth.ts's FailingJobNotice: one
// of InfiniFaab's scheduled jobs failing for this league (story 112).
export interface FailingJobNotice {
  job: "close" | "dropDetection" | "waiverRefresh" | "cycleBackstop";
  failingSince: number;
  // "close" only: which run didn't close, and when it was due.
  cycleType?: CycleType;
  closesAt?: number;
}

// Mirrors convex/infinileague/auction/platformSync.ts's PlatformSyncStatus.
export interface PlatformSyncStatus {
  // "Yahoo" | "Sleeper" | "ESPN", or null for a league with no platform.
  provider: string | null;
  // The last roster sync that worked - null before the first one.
  lastSyncedAt: number | null;
  // Commissioner only (false/null for everyone else).
  failing: boolean;
  failingSince: number | null;
  needsYahooReconnect: boolean;
  // Commissioner only (empty for everyone else).
  failingJobs: FailingJobNotice[];
}

// InfiniFaab's scheduled platform sync for this league - Settings' last
// synced time, and the commissioner's Dashboard notices when syncs or the
// other scheduled jobs fail.
export function usePlatformSyncStatus(
  seasonId: Id<"seasons">,
): PlatformSyncStatus | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.platformSync.getPlatformSyncStatus,
    isAuthenticated ? { seasonId } : "skip",
  );
}

// Starts Yahoo's connect flow for this league and returns the page to send
// the browser to. Yahoo sends it back to the league's Dashboard.
export function useStartYahooReconnect(): (seasonId: Id<"seasons">) => Promise<string> {
  const startYahooAuth = useAction(api.infinidraft.yahoo.oauth.startYahooAuth);
  return async (seasonId) => {
    const { authorizeUrl } = await startYahooAuth({ app: "infinifaab", seasonId });
    return authorizeUrl;
  };
}
