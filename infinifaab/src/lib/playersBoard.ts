import type { SortDir } from "@shared/SortArrow";
import type { AuctionBoardRow } from "@shared-core/useAuctionBoardState";
import type { BidBoardRow } from "@shared-core/useBidsBoard";
import type { WaiverPlayerRow } from "@shared-core/useWaiverEligiblePlayers";

// The desktop Players board's sorting and formatting (story 103), kept
// apart from its components.

export type SortKey = "player" | "rank" | "price" | "leader" | "bids" | "closes";

// The direction a column sorts in when it's first picked: the order a
// manager is most likely to want from it.
export const FIRST_DIR: Record<SortKey, SortDir> = {
  player: "asc",
  rank: "asc",
  price: "desc",
  leader: "asc",
  bids: "desc",
  closes: "asc",
};

export interface BoardRow {
  player: WaiverPlayerRow;
  board: AuctionBoardRow | undefined;
  mine: BidBoardRow | undefined;
  myMax: number | undefined;
  canBid: boolean;
}

export function boardKey(cycleId: string, fpid: number): string {
  return `${cycleId}:${fpid}`;
}

// "Tue 10 PM", in league time (ET) like every other close time in the app.
export function formatCloseShort(at: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const minute = part("minute");
  const time = minute === "00" ? part("hour") : `${part("hour")}:${minute}`;
  return `${part("weekday")} ${time} ${part("dayPeriod")}`;
}

function compareRows(a: BoardRow, b: BoardRow, key: SortKey, startingBid: number): number {
  switch (key) {
    case "player":
      return a.player.name.localeCompare(b.player.name);
    case "rank":
      return a.player.rosRank - b.player.rosRank;
    case "price":
      return (a.board?.currentPrice ?? startingBid) - (b.board?.currentPrice ?? startingBid);
    case "leader": {
      // Players with no leader sort after every led player, both ways.
      const an = a.board?.leadingTeamName ?? null;
      const bn = b.board?.leadingTeamName ?? null;
      if (an === null || bn === null) return 0;
      return an.localeCompare(bn);
    }
    case "bids":
      return (a.board?.bidCount ?? 0) - (b.board?.bidCount ?? 0);
    case "closes":
      return (
        (a.player.closesAt ?? Number.POSITIVE_INFINITY) -
        (b.player.closesAt ?? Number.POSITIVE_INFINITY)
      );
  }
}

export function sortBoardRows(
  rows: BoardRow[],
  key: SortKey,
  dir: SortDir,
  startingBid: number,
): BoardRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "leader") {
      const aNone = !a.board?.leadingTeamName;
      const bNone = !b.board?.leadingTeamName;
      if (aNone !== bNone) return aNone ? 1 : -1;
    }
    if (key === "closes") {
      const aNone = a.player.closesAt === undefined;
      const bNone = b.player.closesAt === undefined;
      if (aNone !== bNone) return aNone ? 1 : -1;
      if (aNone && bNone) return a.player.rosRank - b.player.rosRank;
    }
    const primary = compareRows(a, b, key, startingBid) * sign;
    // Ties keep the overall rank order, whichever way the column runs.
    return primary !== 0 ? primary : a.player.rosRank - b.player.rosRank;
  });
}

