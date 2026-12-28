import { useQuery } from "convex/react";
import { useMemo, useRef } from "react";
import { api } from "@infinidata/api";
import { POSITIONS, type Position } from "../types";

// One draft-room player row: identity, the three scoring formats' points,
// and only the two stats the scoring bonuses read (rec, pass_td) - enough
// for pointsForScoringConfig and filterRelevantPlayers, which is all any
// draft-room screen did with a full projections row.
export interface DraftRoomPlayer {
  fpid: number;
  name: string;
  team: string | null;
  position: Position;
  pointsStd: number;
  pointsHalf: number;
  pointsPpr: number;
  stats: Record<string, number>;
  isRookie: boolean;
}

const POSITION_ORDER = new Map(POSITIONS.map((position, index) => [position, index]));

export interface AdpRow {
  adpStd: number;
  adpHalf: number;
  adpPpr: number;
}

export interface DraftRoomPlayers {
  // Undefined until the player set (and custom players) have loaded.
  players: DraftRoomPlayer[] | undefined;
  playerByFpid: Map<number, DraftRoomPlayer>;
  adpByFpid: Map<number, AdpRow>;
  rookieFpids: Set<number>;
}

// A player the screen has to be able to name and score even if they're
// outside the draft-relevant set - a pick, a keeper, the active nomination.
export interface NeededPlayer {
  fpid: number;
  position: Position;
}

// The draft room's player data in place of the full projections, rankings
// and rookie lists (story 456): the stored draft-relevant set (see
// infinidata/convex/infinidraft/draft/roomPlayers.ts), custom players, and
// a by-fpid lookup for whichever `needed` players fall outside both. That
// last read is skipped unless such a player exists, and its args only
// change when one is drafted. Every screen that calls this with the same
// week shares one subscription to each read.
export function useDraftRoomPlayers(
  week: string,
  needed?: readonly NeededPlayer[],
): DraftRoomPlayers {
  const set = useQuery(api.infinidraft.draft.roomPlayers.getDraftRoomPlayers, { week });
  const custom = useQuery(api.infinidraft.draft.roomPlayers.getCustomDraftPlayers, {
    week,
  });

  const missing = useMemo(() => {
    if (!set || !custom || !needed) return [];
    const known = new Set<number>();
    for (const row of set.players) known.add(row.fpid);
    for (const row of custom) known.add(row.fpid);
    const byFpid = new Map<number, NeededPlayer>();
    for (const player of needed) {
      if (!known.has(player.fpid)) {
        byFpid.set(player.fpid, { fpid: player.fpid, position: player.position });
      }
    }
    // Sorted so the same set of players always makes the same args.
    return [...byFpid.values()].sort((a, b) => a.fpid - b.fpid);
  }, [set, custom, needed]);

  const extraResult = useQuery(
    api.infinidraft.draft.roomPlayers.getDraftRoomPlayersByFpids,
    missing.length > 0 ? { week, players: missing } : "skip",
  );
  // While the lookup reloads for a newly needed player, keep the players it
  // already returned, so earlier deep picks don't lose their names and
  // points for a moment.
  const lastExtra = useRef<DraftRoomPlayer[]>([]);
  if (extraResult !== undefined) lastExtra.current = extraResult;
  const extra = missing.length > 0 ? (extraResult ?? lastExtra.current) : undefined;

  return useMemo(() => {
    const playerByFpid = new Map<number, DraftRoomPlayer>();
    const adpByFpid = new Map<number, AdpRow>();
    const rookieFpids = new Set<number>();
    if (!set || !custom) {
      return { players: undefined, playerByFpid, adpByFpid, rookieFpids };
    }
    for (const row of [...set.players, ...custom, ...(extra ?? [])]) {
      if (playerByFpid.has(row.fpid)) continue;
      playerByFpid.set(row.fpid, row);
      if (row.isRookie) rookieFpids.add(row.fpid);
    }
    for (const row of set.adp) adpByFpid.set(row.fpid, row);
    // The order the full projections list came in (position, then fpid), so
    // anything that sorts these with ties left to input order still lands
    // the same way.
    const players = [...playerByFpid.values()].sort(
      (a, b) =>
        POSITION_ORDER.get(a.position)! - POSITION_ORDER.get(b.position)! || a.fpid - b.fpid,
    );
    return { players, playerByFpid, adpByFpid, rookieFpids };
  }, [set, custom, extra]);
}
