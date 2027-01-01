import { describe, expect, it } from "vitest";
import { snakePresetRounds, SNAKE_PRESETS } from "./snakePresets";
import type { RosterSlotCounts } from "./rosterSlots";

// Story 561: in leagues that start two QBs, every snake strategy plans a
// third QB in the middle rounds and never a fourth. 1-QB leagues keep the
// rounds they had (snapshot below, from before the change).

const SUPERFLEX: RosterSlotCounts = { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DST: 1, FLEX: 1, SUPERFLEX: 1, BENCH: 6 };
const TWO_QB: RosterSlotCounts = { ...SUPERFLEX, QB: 2, SUPERFLEX: 0 };
// Purdue Palz: 10 teams, superflex, no K or DST, 17 rounds.
const PURDUE: RosterSlotCounts = { QB: 1, RB: 2, WR: 2, TE: 1, K: 0, DST: 0, FLEX: 2, SUPERFLEX: 1, BENCH: 8 };
const SHORT_BENCH: RosterSlotCounts = { ...SUPERFLEX, BENCH: 3 };
const ONE_QB: RosterSlotCounts = { ...SUPERFLEX, SUPERFLEX: 0 };
const ONE_QB_NO_K: RosterSlotCounts = { QB: 1, RB: 2, WR: 3, TE: 1, K: 0, DST: 0, FLEX: 2, SUPERFLEX: 0, BENCH: 8 };

const qbRounds = (rounds: string[]) =>
  rounds.flatMap((position, i) => (position === "QB" ? [i + 1] : []));

describe("third QB in two-QB leagues", () => {
  for (const [name, slots] of [
    ["superflex", SUPERFLEX],
    ["2-QB", TWO_QB],
    ["Purdue Palz", PURDUE],
    ["short bench", SHORT_BENCH],
  ] as const) {
    for (const { value } of SNAKE_PRESETS) {
      it(`${value} plans three QBs, the third in the middle rounds (${name})`, () => {
        const rounds = snakePresetRounds(value, slots);
        const qbs = qbRounds(rounds);
        expect(qbs).toHaveLength(3);
        expect(qbs[2]).toBeGreaterThanOrEqual(6);
        expect(qbs[2]).toBeLessThanOrEqual(Math.ceil(rounds.length * 0.65));
      });
    }
  }

  it("puts Superflex heavy's third QB before the others'", () => {
    const third = (value: (typeof SNAKE_PRESETS)[number]["value"]) =>
      qbRounds(snakePresetRounds(value, SUPERFLEX))[2]!;
    for (const { value } of SNAKE_PRESETS) {
      if (value !== "superflexHeavy") expect(third(value)).toBeGreaterThan(third("superflexHeavy"));
    }
  });

  it("skips the third QB with a one-spot bench", () => {
    const rounds = snakePresetRounds("balanced", { ...SUPERFLEX, BENCH: 1 });
    expect(qbRounds(rounds)).toHaveLength(2);
  });
});

const BEFORE: Record<string, Record<string, string>> = {
  oneQb: {
    balanced: "RB,WR,RB,WR,RB,QB,TE,WR,RB,WR,RB,WR,UPSIDE,DST,K",
    heroRb: "RB,WR,WR,WR,RB,WR,QB,TE,RB,RB,WR,RB,UPSIDE,DST,K",
    zeroRb: "WR,WR,QB,WR,TE,RB,RB,RB,WR,RB,RB,WR,UPSIDE,DST,K",
    onesies: "RB,TE,QB,WR,WR,RB,RB,WR,WR,RB,RB,WR,RB,DST,K",
    superflexHeavy: "QB,RB,WR,RB,WR,RB,WR,TE,RB,WR,RB,WR,UPSIDE,DST,K",
  },
  oneQbNoK: {
    balanced: "RB,WR,RB,WR,RB,QB,TE,WR,RB,WR,RB,WR,RB,WR,RB,WR,UPSIDE",
    heroRb: "RB,WR,WR,WR,RB,WR,QB,TE,RB,RB,WR,RB,RB,WR,WR,WR,UPSIDE",
    zeroRb: "WR,WR,QB,WR,TE,RB,RB,RB,WR,RB,RB,WR,WR,WR,WR,RB,UPSIDE",
    onesies: "RB,TE,QB,WR,WR,RB,RB,WR,WR,RB,RB,WR,RB,RB,WR,WR,RB",
    superflexHeavy: "QB,RB,WR,RB,WR,RB,WR,TE,RB,WR,RB,WR,RB,WR,RB,WR,UPSIDE",
  },
};

describe("1-QB leagues", () => {
  for (const [name, slots] of [
    ["oneQb", ONE_QB],
    ["oneQbNoK", ONE_QB_NO_K],
  ] as const) {
    for (const { value } of SNAKE_PRESETS) {
      it(`${value} keeps its rounds (${name})`, () => {
        expect(snakePresetRounds(value, slots).join(",")).toBe(BEFORE[name]![value]);
      });
    }
  }
});
