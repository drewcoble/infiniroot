import type { CycleType } from "@shared-core/CycleType";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";

// Shared labels for the bidding tabs (story 102): which run a player or bid
// belongs to, and when it closes. Times are Eastern, like the bid sheet's.

const RUN_LABEL: Record<CycleType, string> = {
  weekly: "Weekly run",
  daily: "Daily run",
  playerDrop: "Drop window",
  manual: "Commissioner run",
};

export function runLabel(type: CycleType): string {
  return RUN_LABEL[type];
}

// "Tue 10:00 PM ET".
export function formatCloseTime(at: number): string {
  return (
    new Date(at).toLocaleString("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }) + " ET"
  );
}

// "Tue, Dec 8".
export function formatRunDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

// A close within the hour reads in the warning color.
export const CLOSING_SOON_MS = 60 * 60 * 1000;

export function closingSoon(closesAt: number, now = Date.now()): boolean {
  return closesAt - now <= CLOSING_SOON_MS;
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function bidCountLabel(count: number): string {
  return count === 0 ? "No bids" : plural(count, "bid", "bids");
}

// One open run and its players or bids, in close order.
export interface RunGroup<T> {
  cycleId: string;
  cycleType: CycleType;
  closesAt: number;
  rows: T[];
}

export function groupByRun<T extends { cycleId: string; cycleType: CycleType; closesAt: number }>(
  rows: readonly T[],
): RunGroup<T>[] {
  const groups = new Map<string, RunGroup<T>>();
  for (const row of rows) {
    const group = groups.get(row.cycleId) ?? {
      cycleId: row.cycleId,
      cycleType: row.cycleType,
      closesAt: row.closesAt,
      rows: [],
    };
    group.rows.push(row);
    groups.set(row.cycleId, group);
  }
  return [...groups.values()].sort((a, b) => a.closesAt - b.closesAt);
}

// Your results first, then everyone's, most expensive first.
export function sortResults(rows: AuctionResultRow[]): AuctionResultRow[] {
  return [...rows].sort((a, b) => {
    const won = (row: AuctionResultRow) => (row.winnerTeamName ? 0 : 1);
    if (won(a) !== won(b)) return won(a) - won(b);
    return (b.price ?? 0) - (a.price ?? 0);
  });
}
