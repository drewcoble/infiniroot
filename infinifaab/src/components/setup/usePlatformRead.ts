import { useCallback, useEffect, useRef, useState } from "react";
import type { GenericId as Id } from "convex/values";
import { getErrorMessage } from "@shared/errors";
import { useRecheckPlatformSettings } from "@shared-core/useCommissionerSetup";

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
// once the read is stored.
export function usePlatformRead(
  seasonId: Id<"seasons">,
  platform: string | null,
  readOnOpen: boolean,
): PlatformRead {
  const recheck = useRecheckPlatformSettings();
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Until the read on open is back, the screen counts as reading, also on
  // the first paint before the effect below starts it.
  const [openReadDone, setOpenReadDone] = useState(false);
  // One read on open per screen, also when React runs effects twice in
  // development.
  const readOnce = useRef(false);

  const read = useCallback(async (): Promise<boolean> => {
    setChecking(true);
    setError(null);
    try {
      const result = await recheck({ seasonId });
      setCheckedAt(result.checkedAt);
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
    if (!readOnOpen || readOnce.current) return;
    readOnce.current = true;
    void read().finally(() => setOpenReadDone(true));
  }, [readOnOpen, read]);

  return { checking: checking || (readOnOpen && !openReadDone), checkedAt, error, read };
}
