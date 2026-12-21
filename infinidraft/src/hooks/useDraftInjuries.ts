import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@infinidata/api";

export interface DraftInjury {
  status: string;
  statusShort: string;
}

// fpid -> injury status, the only injury fields any draft-room screen
// shows (the status pill and its color), from injuryStatuses - written
// only when a designation changes, so an injury refresh with nothing new,
// or a Jev assessment, doesn't resend anything (story 457). Every
// draft-room screen reads injuries through this hook.
export function useDraftInjuries(): ReadonlyMap<number, DraftInjury> {
  const injuries = useQuery(api.injuries.getInjuryStatuses, {});
  return useMemo(() => {
    const map = new Map<number, DraftInjury>();
    for (const injury of injuries ?? []) {
      map.set(injury.fpid, { status: injury.status, statusShort: injury.statusShort });
    }
    return map;
  }, [injuries]);
}
