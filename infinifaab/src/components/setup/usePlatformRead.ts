import { useCallback, useEffect, useRef, useState } from "react";
import type { GenericId as Id } from "convex/values";
import { getErrorMessage } from "@shared/errors";
import { useRecheckPlatformSettings } from "@shared-core/useCommissionerSetup";
import { platformReadPending } from "../../lib/setup";

export interface PlatformRead {
  // A read is on its way.
  checking: boolean;
  // When this screen last read the platform; null before.
  checkedAt: number | null;
  error: string | null;
  // Reads the platform now. Resolves true when the read went through.
  read: () => Promise<boolean>;
}

// Reads the league's waiver settings from its platform (setup.ts's
// recheckPlatformSettings). With readOnOpen, it reads once as soon as
// readOnOpen turns true (story 307): a league in setup is never read by
// the scheduled syncs, which only cover leagues whose auction is on, so
// without this its readings stay empty and every setting shows as "check
// by hand". The settings check (useWaiverSettingsCheck) updates on its own
// once the read is stored. readAt is that check's readAt: a Convex action
// comes back before the queries it changed do, so a first read counts as
// on its way until its readings show up.
export function usePlatformRead(
  seasonId: Id<"seasons">,
  platform: string | null,
  readOnOpen: boolean,
  readAt: number | null | undefined,
): PlatformRead {
  const recheck = useRecheckPlatformSettings();
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Until the read on open is back, the screen counts as reading, also on
  // the first paint before the effect below starts it.
  const [openReadDone, setOpenReadDone] = useState(false);
  // A read went through on this screen.
  const [readOk, setReadOk] = useState(false);
  // One read on open per screen and league, also when React runs effects
  // twice in development.
  const readOnOpenFor = useRef<Id<"seasons"> | null>(null);

  const read = useCallback(async (): Promise<boolean> => {
    setChecking(true);
    setError(null);
    try {
      const result = await recheck({ seasonId });
      setCheckedAt(result.checkedAt);
      setReadOk(true);
      return true;
    } catch (err) {
      setError(
        getErrorMessage(
          err,
          platform
            ? `Couldn't read ${platform} just now. Try again in a minute.`
            : "Couldn't check just now. Try again in a minute.",
        ),
      );
      return false;
    } finally {
      setChecking(false);
    }
  }, [recheck, seasonId, platform]);

  useEffect(() => {
    if (!readOnOpen || readOnOpenFor.current === seasonId) return;
    readOnOpenFor.current = seasonId;
    void read().finally(() => setOpenReadDone(true));
  }, [readOnOpen, read, seasonId]);

  return {
    // A read that went through always stores the league's readings
    // (settingsCheck.ts's recordWaiverReadings), so this can't stay on.
    checking: platformReadPending({
      inFlight: checking,
      readOnOpen,
      openReadDone,
      readOk,
      readAt,
    }),
    checkedAt,
    error,
    read,
  };
}
