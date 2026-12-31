import { useCallback, useEffect, useRef, useState } from "react";

// Story 573: an error about one player on the block shouldn't show once the
// next player is up. Each error remembers which nomination was up when its
// action started (pass it to report), and it only shows while that
// nomination is still the current one. An error with no nomination up (a
// nomination that didn't go through) shows until one is. A change of player
// clears an error for good, so an old one can't show again later.
export function useNominationError(nominationId: string | undefined) {
  const [error, setError] = useState<{ message: string; nominationId: string | undefined } | null>(
    null,
  );
  const current = useRef(nominationId);
  current.current = nominationId;

  useEffect(() => {
    setError((previous) => (previous && previous.nominationId !== nominationId ? null : previous));
  }, [nominationId]);

  // `forNomination` defaults to whichever nomination is up right now.
  const report = useCallback(
    (message: string | null, forNomination: string | undefined = current.current) => {
      setError(message === null ? null : { message, nominationId: forNomination });
    },
    [],
  );

  const shown = error && error.nominationId === nominationId ? error.message : null;
  return [shown, report] as const;
}
