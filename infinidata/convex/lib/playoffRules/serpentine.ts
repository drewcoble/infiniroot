// Groups dealt out by seed in serpentine order (1-2-3-3-2-1-...: for two
// groups of four, A gets 1, 4, 5, 8 and B 2, 3, 6, 7), each playing a
// circle-method round robin - best seed vs worst the first week - over
// its weeks. Weeks past a full round robin repeat it from the top, so a
// group of four's fourth week is a seeded rematch (1 v 8, 4 v 5 again).
// Shared by the engine and the settings preview, which runs it on seed
// labels.

export interface SeededGroup<T> {
  teamIds: T[];
  // Week -> the week's pairs.
  pairs: Map<number, [T, T][]>;
}

export function serpentineSchedule<T>(
  groupCount: number,
  entrants: T[],
  weeks: number[],
): SeededGroup<T>[] {
  const groups: SeededGroup<T>[] = Array.from({ length: groupCount }, () => ({
    teamIds: [],
    pairs: new Map(),
  }));
  entrants.forEach((teamId, i) => {
    const lap = Math.floor(i / groupCount);
    const pos = i % groupCount;
    groups[lap % 2 === 0 ? pos : groupCount - 1 - pos]!.teamIds.push(teamId);
  });
  for (const group of groups) {
    const ring: (T | null)[] = [...group.teamIds];
    if (ring.length % 2 === 1) ring.push(null);
    weeks.forEach((week, w) => {
      const pairs: [T, T][] = [];
      const turn = w % Math.max(ring.length - 1, 1);
      const rotated = [ring[0]!, ...rotate(ring.slice(1), turn)];
      for (let i = 0; i < rotated.length / 2; i++) {
        const a = rotated[i];
        const b = rotated[rotated.length - 1 - i];
        if (a != null && b != null) pairs.push([a, b]);
      }
      group.pairs.set(week, pairs);
    });
  }
  return groups;
}

function rotate<T>(values: T[], by: number): T[] {
  if (values.length === 0) return values;
  const k = by % values.length;
  return [...values.slice(values.length - k), ...values.slice(0, values.length - k)];
}

// Weeks a full round robin takes: one per opponent, plus one for the byes
// in an odd group.
export function roundRobinWeeks(groupSize: number): number {
  return groupSize % 2 === 0 ? groupSize - 1 : groupSize;
}
