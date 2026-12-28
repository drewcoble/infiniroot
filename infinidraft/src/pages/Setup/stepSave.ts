import { useState, type ReactNode } from "react";
import { getErrorMessage } from "@shared/errors";
import type { SetupLeague } from "./useSetupLeague";

export interface StepProps {
  league: SetupLeague;
  // The step's header (step count, Save and exit, the question).
  header: (title: string, subtitle?: ReactNode) => ReactNode;
  onBack?: (() => void) | undefined;
  // Moves on once the step has saved.
  onNext: () => void;
}

// Runs a step's save, then moves on; shows the error and stays otherwise.
export function useStepSave(onNext: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (save: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    try {
      await save();
      onNext();
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save that."));
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, run };
}
