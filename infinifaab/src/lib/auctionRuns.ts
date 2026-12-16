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

// The open run that closes next (story 427), for the FAAB rail's "Next
// close": a run still open past its close time is being closed, so a run
// that closes later wins over it. Null when no run is open.
export function soonestOpenRun<T extends { closesAt: number }>(
  runs: readonly T[],
  now = Date.now(),
): T | null {
  let soonest: T | null = null;
  let soonestPast: T | null = null;
  for (const run of runs) {
    if (run.closesAt > now) {
      if (soonest === null || run.closesAt < soonest.closesAt) soonest = run;
    } else if (soonestPast === null || run.closesAt < soonestPast.closesAt) {
      soonestPast = run;
    }
  }
  return soonest ?? soonestPast;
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

// "Train Enthusiasts'" or "Gridiron's".
export function possessive(name: string): string {
  return name.endsWith("s") ? `${name}'` : `${name}'s`;
}

function howWonNote(row: AuctionResultRow): string | null {
  if (row.howWon === "tieWaiver") {
    return row.waiverPosition !== null ? `tie, waiver #${row.waiverPosition}` : "tie, waiver";
  }
  if (row.howWon === "tieBidFirst") return "tie, bid first";
  return null;
}

// The detail line of one "All results" row: the winner (or why there's no
// winner), then the bid count, which every row shows (bug 414).
export function resultDetail(row: AuctionResultRow): string {
  const bids = bidCountLabel(row.bidCount);
  if (row.winnerTeamName) {
    return [row.winnerTeamName, howWonNote(row), bids].filter(Boolean).join(" · ");
  }
  const reason = row.voidedTeamName
    ? `No winner - the commissioner voided ${possessive(row.voidedTeamName)} win`
    : row.failedTeamName
      ? "Move failed · back in the next run"
      : row.clearedEarly
        ? "No winner - cleared waivers before close"
        : "No winner";
  return `${reason} · ${bids}`;
}

// Who a closed player went to, for the desktop Results table (story 104):
// the winner and how they won, or why no one did.
export function resultWinner(row: AuctionResultRow): {
  winner: string | null;
  note: string | null;
} {
  if (row.winnerTeamName) return { winner: row.winnerTeamName, note: howWonNote(row) };
  const note = row.voidedTeamName
    ? `The commissioner voided ${possessive(row.voidedTeamName)} win`
    : row.failedTeamName
      ? "Move failed · back in the next run"
      : row.clearedEarly
        ? "Cleared waivers before close"
        : null;
  return { winner: null, note };
}
