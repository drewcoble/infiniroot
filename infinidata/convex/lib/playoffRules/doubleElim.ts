import { bracketRoundCount } from "./bracketMath";

// A double elimination that ends in a grand final (format.ts's
// DoubleElimStage with ending "grandFinal"): a seeded winners bracket, one
// round a week, and a losers bracket fed by its losers. The losers side
// alternates "minor" rounds (its survivors pair off) and "major" rounds
// (its survivors meet the teams just dropped from the winners side), one a
// week, a week behind. Then the two brackets' champions meet. The field is
// a power of two - no byes.

export type LosersRound = { kind: "minor" } | { kind: "major"; winnersRound: number };

export function losersRounds(size: number): LosersRound[] {
  const winnersRounds = bracketRoundCount(size);
  if (winnersRounds < 2) return [];
  // Round 1's losers pair off first.
  const rounds: LosersRound[] = [{ kind: "minor" }];
  let survivors = size / 4;
  for (let round = 2; round <= winnersRounds; round++) {
    const drops = size / 2 ** round;
    while (survivors > drops) {
      rounds.push({ kind: "minor" });
      survivors /= 2;
    }
    rounds.push({ kind: "major", winnersRound: round });
  }
  return rounds;
}

// Weeks before the grand final: the winners' first round, then a losers
// round a week.
export function grandFinalBracketWeeks(size: number): number {
  return losersRounds(size).length + 1;
}

// Games on each side, bracket week by bracket week.
export function grandFinalWeekCounts(size: number): { winners: number; losers: number }[] {
  const winnersRounds = bracketRoundCount(size);
  const rounds = losersRounds(size);
  let survivors = size / 2;
  return Array.from({ length: rounds.length + 1 }, (_, i) => {
    const winners = i < winnersRounds ? size / 2 ** (i + 1) : 0;
    const round = i > 0 ? rounds[i - 1] : undefined;
    let losers = 0;
    if (round?.kind === "minor") {
      losers = survivors / 2;
      survivors /= 2;
    } else if (round?.kind === "major") {
      losers = survivors;
    }
    return { winners, losers };
  });
}

export function isPowerOfTwo(n: number): boolean {
  return n >= 2 && (n & (n - 1)) === 0;
}

// The InfiniRumble's games on each side, week by week, and who's left for
// the Rumble. Reseeded, each side pairs off every week (the best seed
// sitting out an odd field). Not, the unbeaten side is a seeded bracket:
// the top seeds take round 1's byes in a field short of a power of two,
// then it halves every week. The once-beaten side always pairs off.
export function rumbleWeekCounts(
  size: number,
  weekCount: number,
  reseed: boolean,
): { weeks: { winners: number; losers: number }[]; unbeaten: number; onceBeaten: number } {
  let unbeaten = size;
  let onceBeaten = 0;
  let slots = 2 ** Math.ceil(Math.log2(Math.max(1, size)));
  const weeks = Array.from({ length: weekCount }, () => {
    const winners = reseed
      ? Math.floor(unbeaten / 2)
      : slots > 1
        ? unbeaten - slots / 2
        : 0;
    const losers = Math.floor(onceBeaten / 2);
    onceBeaten = losers + (onceBeaten % 2) + winners;
    unbeaten -= winners;
    slots = Math.max(1, slots / 2);
    return { winners, losers };
  });
  return { weeks, unbeaten, onceBeaten };
}
