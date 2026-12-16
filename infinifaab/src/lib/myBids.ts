import type { BidBoardRow } from "@shared-core/useBidsBoard";
import type { MyBidDrops, MyDropList } from "@shared-core/useBidSheet";

// Your own bids, sorted for the desktop Bids tab and the FAAB rail (story
// 104, design: story 100). Only your own teams' bids - getBidsBoard and
// getMyDropList never carry another team's max or drop list.

// Why a bid needs you: its drop list is a player short (flagged, still
// leading), you're tied at the top max but not winning, or you're outbid.
export type NeedReason = "invalid" | "tied" | "outbid";

export interface NeedYouRow {
  row: BidBoardRow;
  reason: NeedReason;
}

// One of your own bids with its drop list, when getMyDropList has it.
export function dropKey(teamId: string, cycleId: string, fpid: number): string {
  return `${teamId}:${cycleId}:${fpid}`;
}

export function dropsByBid(teams: readonly MyDropList[]): Map<string, MyBidDrops> {
  const map = new Map<string, MyBidDrops>();
  for (const team of teams) {
    for (const bid of team.bids) map.set(dropKey(team.teamId, bid.cycleId, bid.fpid), bid);
  }
  return map;
}

export function bidDrops(
  drops: ReadonlyMap<string, MyBidDrops>,
  row: Pick<BidBoardRow, "myTeamId" | "cycleId" | "fpid">,
): MyBidDrops | undefined {
  return row.myTeamId ? drops.get(dropKey(row.myTeamId, row.cycleId, row.fpid)) : undefined;
}

export function isTiedNotWinning(row: Pick<BidBoardRow, "myTie">): boolean {
  return row.myTie !== null && !row.myTie.leading;
}

const REASON_ORDER: Record<NeedReason, number> = { invalid: 0, tied: 1, outbid: 2 };

function byCloseThenPrice(a: BidBoardRow, b: BidBoardRow): number {
  if (a.closesAt !== b.closesAt) return a.closesAt - b.closesAt;
  if (a.currentPrice !== b.currentPrice) return b.currentPrice - a.currentPrice;
  return a.name.localeCompare(b.name);
}

export interface SplitBids {
  // Invalid bids first, then ties to settle, then outbids; earlier close
  // first within each.
  needYou: NeedYouRow[];
  // Winning bids with a full drop list (an invalid one sits in needYou).
  winning: BidBoardRow[];
  counts: { winning: number; outbid: number; tied: number; invalid: number };
  // Your maxes on the bids you lead, invalid ones included: held until
  // bidding closes.
  committed: number;
}

export function splitMyBids(
  rows: readonly BidBoardRow[],
  drops: ReadonlyMap<string, MyBidDrops>,
): SplitBids {
  const needYou: NeedYouRow[] = [];
  const winning: BidBoardRow[] = [];
  const counts = { winning: 0, outbid: 0, tied: 0, invalid: 0 };
  let committed = 0;
  for (const row of rows) {
    if (row.myTeamId === null) continue;
    if (row.category === "winning") {
      counts.winning += 1;
      committed += row.myMaxBid ?? 0;
      if (bidDrops(drops, row)?.shortDrop) {
        counts.invalid += 1;
        needYou.push({ row, reason: "invalid" });
      } else {
        winning.push(row);
      }
    } else if (row.category === "outbid") {
      if (isTiedNotWinning(row)) {
        counts.tied += 1;
        needYou.push({ row, reason: "tied" });
      } else {
        counts.outbid += 1;
        needYou.push({ row, reason: "outbid" });
      }
    }
  }
  needYou.sort(
    (a, b) => REASON_ORDER[a.reason] - REASON_ORDER[b.reason] || byCloseThenPrice(a.row, b.row),
  );
  winning.sort(byCloseThenPrice);
  return { needYou, winning, counts, committed };
}

// What a winning bid would drop if bidding closed now.
export function plannedDropLabel(
  plan: MyBidDrops["plannedDrop"] | undefined,
  rosterName: ReadonlyMap<number, string>,
): { text: string; fails: boolean } {
  if (plan === undefined) return { text: "—", fails: false };
  if (plan === null) return { text: "No drop left", fails: true };
  if ("openSpot" in plan) return { text: "Empty spot", fails: false };
  return { text: rosterName.get(plan.dropFpid) ?? `Player #${plan.dropFpid}`, fails: false };
}

// The soonest close among your open bids' runs, if any.
export function nextClose(rows: readonly Pick<BidBoardRow, "closesAt">[]): number | null {
  let soonest: number | null = null;
  for (const row of rows) {
    if (soonest === null || row.closesAt < soonest) soonest = row.closesAt;
  }
  return soonest;
}
