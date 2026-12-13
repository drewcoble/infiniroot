import { useAction, useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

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
}

// InfiniFaab's scheduled platform sync for this league - Settings' last
// synced time, and the commissioner's Dashboard notice when syncs fail.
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
