import type { SortDir } from "@shared/SortArrow";
import type { AuctionDashboardRow } from "@shared-core/useAuctionDashboard";

// Sorting for the desktop Dashboard's league FAAB table (story 104), kept
// apart from the component so it can be tested.

export type LeagueFaabSortKey = "team" | "remaining" | "spent" | "winning" | "waiver";

type Row = Pick<
  AuctionDashboardRow,
  "teamName" | "faabRemaining" | "faabSpent" | "activeWinningBids" | "waiverPosition"
>;

function compare(a: Row, b: Row, key: LeagueFaabSortKey): number {
  switch (key) {
    case "team":
      return a.teamName.localeCompare(b.teamName);
    case "remaining":
      return a.faabRemaining - b.faabRemaining;
    case "spent":
      return a.faabSpent - b.faabSpent;
    case "winning":
      return a.activeWinningBids - b.activeWinningBids;
    case "waiver":
      return (a.waiverPosition ?? 0) - (b.waiverPosition ?? 0);
  }
}

// Ties fall back to team name, A to Z, either direction. Teams with no
// waiver spot sort after every team that has one, both ways.
export function sortLeagueFaab<T extends Row>(
  rows: readonly T[],
  key: LeagueFaabSortKey,
  dir: SortDir,
): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "waiver") {
      const an = a.waiverPosition === null;
      const bn = b.waiverPosition === null;
      if (an !== bn) return an ? 1 : -1;
    }
    return sign * compare(a, b, key) || a.teamName.localeCompare(b.teamName);
  });
}
