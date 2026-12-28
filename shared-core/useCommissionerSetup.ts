import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";
import type { FaabMode } from "./useFaabLedger";
import type { WaiverSettingsCheck } from "./useWaiverSettingsCheck";

// Story 88, the commissioner setup flow (convex/infinileague/auction/
// setup.ts). Mirrors its SetupState.
export interface SetupState {
  leagueName: string;
  teamCount: number;
  provider: WaiverSettingsCheck["provider"] | null;
  leagueUrl: string | null;
  settingsUrl: string | null;
  faabBudget: number | null;
  auctionEnabled: boolean;
  step: number | null;
  handChecks: Array<{ key: string; at: number }>;
  completedAt: number | null;
}

// Step 1 (connect the league) is done before setup opens; 6 turns it on.
export const SETUP_FIRST_STEP = 2;
export const SETUP_LAST_STEP = 6;

// Commissioner only - pass enabled false for anyone else.
export function useSetupState(
  seasonId: Id<"seasons">,
  enabled: boolean,
): SetupState | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.setup.getSetupState,
    isAuthenticated && enabled ? { seasonId } : "skip",
  );
}

export function useSaveSetupStep(): (args: {
  seasonId: Id<"seasons">;
  step: number;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.setup.saveSetupStep);
}

export function useSetSetupHandCheck(): (args: {
  seasonId: Id<"seasons">;
  key: string;
  checked: boolean;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.setup.setSetupHandCheck);
}

// Turns the auction on and marks setup done.
export function useFinishSetup(): (args: { seasonId: Id<"seasons"> }) => Promise<null> {
  return useMutation(api.infinileague.auction.setup.finishSetup);
}

// "I've changed it": reads the platform's settings again now.
export function useRecheckPlatformSettings(): (args: {
  seasonId: Id<"seasons">;
}) => Promise<{ checkedAt: number }> {
  return useAction(api.infinileague.auction.setup.recheckPlatformSettings);
}

// The league's FAAB budget per team (convex/leagues.ts's setFaabBudget).
export function useSetFaabBudget(): (args: {
  id: Id<"seasons">;
  faabBudget: number | null;
}) => Promise<unknown> {
  return useMutation(api.leagues.setFaabBudget);
}

// Who keeps track of FAAB (settings.ts's setFaabMode).
export function useSetFaabMode(): (args: {
  seasonId: Id<"seasons">;
  faabMode: FaabMode;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.settings.setFaabMode);
}
