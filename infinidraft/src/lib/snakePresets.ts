import type { RosterSlotCounts } from "./rosterSlots";

// Story 495 (design S13): snake/linear strategy presets, the snake
// counterpart of the auction budget presets (budgetPresets.ts). A preset is
// the position each round leans toward, built from the league's roster so
// it always has one entry per round (one round per roster spot). It shapes
// pick suggestions (story 471) and never autopick (story 459), which stays
// on consensus rank by design. Static: no reads.

export type SnakePreset = "balanced" | "heroRb" | "zeroRb" | "onesies" | "superflexHeavy";
// UPSIDE is one late, high-upside QB or TE pick (Drew, Dec 23: in leagues
// that start one of each, a backup there is only worth it as an upside
// swing in the late rounds, never just to have one).
export type LeanPosition = "QB" | "RB" | "WR" | "TE" | "K" | "DST" | "UPSIDE";

export const SNAKE_PRESETS: ReadonlyArray<{
  value: SnakePreset;
  label: string;
  blurb: string;
}> = [
  { value: "balanced", label: "Balanced", blurb: "Trade off RB and WR early, QB and TE later." },
  { value: "heroRb", label: "Hero RB", blurb: "One RB in round 1, then WRs." },
  { value: "zeroRb", label: "Zero RB", blurb: "Elite QB and WRs early, then a TE, RBs later." },
  {
    value: "onesies",
    label: "Onesies",
    blurb: "An elite QB and TE early, with RB and WR around them.",
  },
  {
    value: "superflexHeavy",
    label: "Superflex heavy",
    blurb: "Two QBs early to fill the superflex.",
  },
];

// Drew (Dec 23): Onesies goes after the "onesie" positions (QB, TE) early
// with RB and WR around them. Zero RB skips RBs early to land an elite QB
// (round 3), WRs and a TE (round 5). Balanced and Hero RB wait on QB and TE.
// A preset says which round each QB and TE starter leans
// toward, and the order RB and WR take every other round. Kickers and
// defenses always go last.
interface PresetShape {
  // Target round for each QB starter, first QB first. A superflex spot
  // counts as a second QB. More QBs than listed follow the last one.
  qbRounds: number[];
  // Target round for one QB past the starters, in leagues that start two
  // (story 561). Drew, Dec 30: most superflex teams want at least three
  // quality QBs, since they're so hard to replace, and a fourth is only
  // trade leverage, so no preset plans one.
  depthQbRound: number;
  // Target round for each TE starter.
  teRounds: number[];
  // RB/WR order for every other round, repeated.
  rbWr: Array<"RB" | "WR">;
}

const SHAPES: Record<SnakePreset, PresetShape> = {
  balanced: { qbRounds: [6, 8], depthQbRound: 10, teRounds: [7], rbWr: ["RB", "WR"] },
  heroRb: {
    qbRounds: [7, 9],
    depthQbRound: 11,
    teRounds: [8],
    rbWr: ["RB", "WR", "WR", "WR", "RB", "WR", "RB", "RB", "WR", "RB"],
  },
  zeroRb: {
    qbRounds: [3, 7],
    depthQbRound: 9,
    teRounds: [5],
    rbWr: ["WR", "WR", "WR", "RB", "RB", "RB", "WR", "RB", "RB", "WR"],
  },
  onesies: {
    qbRounds: [3, 9],
    depthQbRound: 11,
    teRounds: [2],
    rbWr: ["RB", "WR", "WR", "RB", "RB", "WR", "WR", "RB", "RB", "WR", "RB"],
  },
  superflexHeavy: { qbRounds: [1, 3], depthQbRound: 6, teRounds: [8], rbWr: ["RB", "WR"] },
};

// The position each round leans toward, round 1 first. Length is always
// the league's total roster spots.
export function snakePresetRounds(
  preset: SnakePreset,
  slots: RosterSlotCounts,
): LeanPosition[] {
  const total =
    slots.QB + slots.RB + slots.WR + slots.TE + slots.K + slots.DST +
    slots.FLEX + slots.SUPERFLEX + slots.BENCH;
  const rounds: Array<LeanPosition | null> = new Array(total).fill(null);
  const shape = SHAPES[preset];

  // Kickers and defenses take the last rounds (DST, then K).
  let last = total - 1;
  for (let i = 0; i < slots.K && last >= 0; i++) rounds[last--] = "K";
  for (let i = 0; i < slots.DST && last >= 0; i++) rounds[last--] = "DST";

  // Puts a position in the free round nearest its target, later first.
  // With noLater, the target is as late as it may go: the nearest free
  // round at or before it, and a later one only if none is free.
  const place = (position: LeanPosition, target: number, noLater = false) => {
    const start = Math.min(Math.max(target - 1, 0), total - 1);
    if (noLater) {
      for (let index = start; index >= 0; index--) {
        if (rounds[index] === null) {
          rounds[index] = position;
          return;
        }
      }
    }
    for (let offset = 0; offset < total; offset++) {
      for (const index of [start + offset, start - offset]) {
        if (index >= 0 && index < total && rounds[index] === null) {
          rounds[index] = position;
          return;
        }
      }
    }
  };
  const placeAll = (position: LeanPosition, count: number, targets: number[]) => {
    for (let i = 0; i < count; i++) {
      const target = targets[i] ?? (targets[targets.length - 1] ?? 1) + 2 * (i - targets.length + 1);
      place(position, target);
    }
  };

  const qbStarters = slots.QB + slots.SUPERFLEX;
  placeAll("QB", qbStarters, shape.qbRounds);
  placeAll("TE", slots.TE, shape.teRounds);
  // No backup QB or TE just to have one. A league that starts two QBs
  // takes a third in the middle rounds (story 561): starting QBs are gone
  // long before the last rounds, and a bye or injury there costs a starter.
  // Middle means no later than about two thirds of the way through, in a
  // short draft too. Otherwise a deeper bench gets one late upside swing at
  // QB or TE, except Onesies, whose QB and TE are already elite.
  const lastPick = total - slots.K - slots.DST;
  if (qbStarters >= 2) {
    const latest = Math.ceil(total * 0.65);
    if (slots.BENCH >= 2) place("QB", Math.min(shape.depthQbRound, latest), shape.depthQbRound >= latest);
  } else if (slots.BENCH >= 4 && lastPick > 0) {
    if (preset !== "onesies" && (qbStarters > 0 || slots.TE > 0)) place("UPSIDE", lastPick);
  }

  // RB and WR take every other round, skipping either one the league
  // doesn't start.
  let fill: LeanPosition[] = shape.rbWr.filter((position) =>
    position === "RB" ? slots.RB > 0 || slots.FLEX > 0 : slots.WR > 0 || slots.FLEX > 0,
  );
  if (fill.length === 0) {
    fill = (["QB", "TE"] as LeanPosition[]).filter((position) =>
      position === "QB" ? qbStarters > 0 : slots.TE > 0,
    );
  }
  if (fill.length === 0) fill = ["RB", "WR"];
  let next = 0;
  for (let i = 0; i < total; i++) {
    if (rounds[i] === null) rounds[i] = fill[next++ % fill.length]!;
  }
  return rounds as LeanPosition[];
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
