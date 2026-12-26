import { useMemo } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { POSITIONS } from "../types";

export type CarriedPlayer = FunctionReturnType<
  typeof api.infinidraft.draft.carried.listCarriedPlayers
>[number];

const POSITION_ORDER = new Map<string, number>(POSITIONS.map((p, i) => [p, i]));

// A dynasty league's carried-over rosters (story 477), grouped by team.
// Undefined while loading; an empty map for every other league type, which
// never subscribes (isDynasty false skips the query).
export function useCarriedPlayers(
  seasonId: Id<"seasons">,
  isDynasty: boolean,
): Map<Id<"seasonTeams">, CarriedPlayer[]> | undefined {
  const carried = useQuery(
    api.infinidraft.draft.carried.listCarriedPlayers,
    isDynasty ? { seasonId } : "skip",
  );
  return useMemo(() => {
    if (!isDynasty) return new Map<Id<"seasonTeams">, CarriedPlayer[]>();
    if (!carried) return undefined;
    const byTeam = new Map<Id<"seasonTeams">, CarriedPlayer[]>();
    for (const player of carried) {
      const list = byTeam.get(player.teamId) ?? [];
      list.push(player);
      byTeam.set(player.teamId, list);
    }
    // Active players first, then taxi, then IR; by position, then name.
    const group = (p: CarriedPlayer) => (p.taxi ? 1 : p.reserve ? 2 : 0);
    for (const list of byTeam.values()) {
      list.sort(
        (a, b) =>
          group(a) - group(b) ||
          (POSITION_ORDER.get(a.position) ?? 99) - (POSITION_ORDER.get(b.position) ?? 99) ||
          a.name.localeCompare(b.name),
      );
    }
    return byTeam;
  }, [carried, isDynasty]);
}

