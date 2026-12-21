import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@infinidata/api";

export interface DraftInjury {
  status: string;
  statusShort: string;
}

// fpid -> injury status, the only injury fields any draft-room screen
// shows (the status pill and its color). Every draft-room screen reads
// injuries through this hook, so the read behind it can change in one
// place (story 457 owns the injury read and its refresh).
export function useDraftInjuries(): ReadonlyMap<number, DraftInjury> {
  const injuries = useQuery(api.injuries.getInjuries, {});
  return useMemo(() => {
    const map = new Map<number, DraftInjury>();
    for (const injury of injuries ?? []) {
      map.set(injury.fpid, { status: injury.status, statusShort: injury.statusShort });
    }
    return map;
  }, [injuries]);
}
