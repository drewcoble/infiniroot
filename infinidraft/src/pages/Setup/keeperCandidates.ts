import type { Position } from "../../types";

// Story 551: how Pick keepers orders a team's options from last season.
// Kept separate from the step so the order can be tested on its own.

export interface RankableCandidate {
  position: Position;
  isKept: boolean;
  // Keeper number order, for kept players.
  sequence: number | null;
  // Dollars saved (see PickKeepersStep's CandidateRow.surplus); null
  // without a value to judge by.
  surplus: number | null;
  // A real saving: dollars under value (auction), or a round actually
  // saved with real dollars behind it (snake/linear: roundKeeperValue's
  // savingsRounds). A player kept at their own fair round can still sit
  // above their round's average, but saves nothing, so isn't one.
  saves: boolean;
  // This season's value, to order players with no saving.
  value: number | null;
}

const isKdst = (position: Position) => position === "K" || position === "DST";

// Highest first, with no value last (and two missing values tied, not NaN).
function descending(a: number | null, b: number | null): number {
  if (a === null || b === null) return a === null ? (b === null ? 0 : 1) : -1;
  return b - a;
}

// A real bargain worth recommending: a real saving, and not a kicker or
// defense (a last-round kicker is never the keeper to make).
export function isRecommended(row: RankableCandidate): boolean {
  return row.saves && row.surplus !== null && row.surplus > 0 && !isKdst(row.position);
}

// Kept players first, in the order they were added (so a row doesn't jump
// while its cost is edited). Then real bargains, most dollars saved first.
// Then everyone else, kickers and defenses last: by dollars saved in an
// auction (the order it always had), by player value in snake/linear,
// where a replacement-level player at a last-round cost "saves" $0 and
// would otherwise sit above a star kept at a fair price.
export function orderKeeperCandidates<T extends RankableCandidate>(
  rows: readonly T[],
  restBy: "surplus" | "value",
): T[] {
  const tier = (row: T) => (row.isKept ? 0 : isRecommended(row) ? 1 : isKdst(row.position) ? 3 : 2);
  return [...rows].sort((a, b) => {
    const byTier = tier(a) - tier(b);
    if (byTier !== 0) return byTier;
    if (a.isKept) return (a.sequence ?? 0) - (b.sequence ?? 0);
    if (isRecommended(a) || restBy === "surplus") return descending(a.surplus, b.surplus);
    return descending(a.value, b.value);
  });
}
