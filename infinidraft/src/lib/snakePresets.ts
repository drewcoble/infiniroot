import type { RosterSlotCounts } from "./rosterSlots";

// Story 495 (design S13): snake/linear strategy presets, the snake
// counterpart of the auction budget presets (budgetPresets.ts). A preset is
// the position each round leans toward, built from the league's roster so
// it always has one entry per round (one round per roster spot). It shapes
// pick suggestions (story 471) and never autopick (story 459), which stays
// on consensus rank by design. Static: no reads.

export type SnakePreset = "balanced" | "heroRb" | "zeroRb" | "superflexHeavy";
export type LeanPosition = "QB" | "RB" | "WR" | "TE" | "K" | "DST";

export const SNAKE_PRESETS: ReadonlyArray<{
  value: SnakePreset;
  label: string;
  blurb: string;
}> = [
  { value: "balanced", label: "Balanced", blurb: "Trade off RB and WR early." },
  { value: "heroRb", label: "Hero RB", blurb: "One RB in round 1, then WRs." },
  { value: "zeroRb", label: "Zero RB", blurb: "WRs early, RBs later." },
  {
    value: "superflexHeavy",
    label: "Superflex heavy",
    blurb: "Two QBs early to fill the superflex.",
  },
];

// The order each preset fills starters in, repeated until every starter
// spot (flex and superflex included) has a lean. Positions a league
// doesn't start are skipped.
const STARTER_PATTERN: Record<SnakePreset, LeanPosition[]> = {
  balanced: ["RB", "WR", "RB", "WR", "QB", "TE", "WR", "RB"],
  heroRb: ["RB", "WR", "WR", "WR", "QB", "TE", "WR", "RB"],
  zeroRb: ["WR", "WR", "WR", "TE", "QB", "WR", "WR", "RB", "RB", "RB"],
  superflexHeavy: ["QB", "RB", "QB", "WR", "RB", "WR", "TE", "WR"],
};

// Which way a flex spot leans for each preset.
const FLEX_LEAN: Record<SnakePreset, LeanPosition[]> = {
  balanced: ["RB", "WR"],
  heroRb: ["WR", "RB"],
  zeroRb: ["WR", "RB"],
  superflexHeavy: ["RB", "WR"],
};

// Bench depth: running backs first for Zero RB (they come late), then the
// usual RB/WR back-and-forth, with one backup QB and TE in deeper benches.
const BENCH_PATTERN: Record<SnakePreset, LeanPosition[]> = {
  balanced: ["RB", "WR", "RB", "WR", "QB", "TE"],
  heroRb: ["WR", "RB", "WR", "RB", "QB", "TE"],
  zeroRb: ["RB", "RB", "WR", "RB", "QB", "TE"],
  superflexHeavy: ["RB", "WR", "QB", "RB", "WR", "TE"],
};

// The position each round leans toward, round 1 first. Length is always
// the league's total roster spots. Kickers and defenses go last.
export function snakePresetRounds(
  preset: SnakePreset,
  slots: RosterSlotCounts,
): LeanPosition[] {
  // Starter needs. A superflex spot leans QB; a flex spot leans RB or WR.
  const need: Record<LeanPosition, number> = {
    QB: slots.QB + slots.SUPERFLEX,
    RB: slots.RB,
    WR: slots.WR,
    TE: slots.TE,
    K: slots.K,
    DST: slots.DST,
  };
  const flexLean = FLEX_LEAN[preset];
  for (let i = 0; i < slots.FLEX; i++) {
    need[flexLean[i % flexLean.length]!] += 1;
  }

  // Bench rounds only lean toward positions the league starts.
  const started = new Set<LeanPosition>(
    (["QB", "RB", "WR", "TE"] as const).filter((position) => need[position] > 0),
  );

  const rounds: LeanPosition[] = [];
  const pattern = STARTER_PATTERN[preset];
  const starterTotal = need.QB + need.RB + need.WR + need.TE;
  // Walk the pattern until every QB/RB/WR/TE starter spot has a round.
  // Every pattern holds all four positions, so this always finishes.
  for (let step = 0; rounds.length < starterTotal; step++) {
    const position = pattern[step % pattern.length]!;
    if (need[position] > 0) {
      rounds.push(position);
      need[position] -= 1;
    }
  }

  // Bench depth, then kickers and defenses in the last rounds.
  const benchPattern = BENCH_PATTERN[preset].filter((position) => started.has(position));
  const bench = benchPattern.length > 0 ? benchPattern : (["RB", "WR"] as LeanPosition[]);
  for (let i = 0; i < slots.BENCH; i++) {
    rounds.push(bench[i % bench.length]!);
  }
  for (let i = 0; i < need.DST; i++) rounds.push("DST");
  for (let i = 0; i < need.K; i++) rounds.push("K");
  return rounds;
}

// Only leagues that start two QBs (a superflex spot, or 2QB) get the
// superflex preset.
export function snakePresetsFor(slots: RosterSlotCounts) {
  return SNAKE_PRESETS.filter(
    (preset) => preset.value !== "superflexHeavy" || slots.SUPERFLEX > 0 || slots.QB >= 2,
  );
}

// The saved preset, if this roster still offers it (a league that drops
// its superflex spot falls back to Balanced instead of a hidden choice).
export function offeredSnakePreset(
  saved: SnakePreset | null | undefined,
  slots: RosterSlotCounts,
): SnakePreset | null {
  if (!saved) return null;
  return snakePresetsFor(slots).some((preset) => preset.value === saved) ? saved : null;
}
