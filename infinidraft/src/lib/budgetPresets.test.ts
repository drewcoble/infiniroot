import { describe, expect, it } from "vitest";
import { BUDGET_PRESETS, generatePresetAmounts } from "./budgetPresets";
import type { RosterSlotCounts } from "./rosterSlots";

// Story 561: in leagues that start two QBs, the first bench spot carries
// money for a third QB. 1-QB leagues keep the amounts they had (snapshot
// below, from before the change).

const SUPERFLEX: RosterSlotCounts = { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DST: 1, FLEX: 1, SUPERFLEX: 1, BENCH: 6 };
const TWO_QB: RosterSlotCounts = { ...SUPERFLEX, QB: 2, SUPERFLEX: 0 };
const ONE_QB: RosterSlotCounts = { ...SUPERFLEX, SUPERFLEX: 0 };

const total = (amounts: Record<string, number>) => Object.values(amounts).reduce((a, b) => a + b, 0);

describe("third-QB money in two-QB leagues", () => {
  for (const [name, slots] of [
    ["superflex", SUPERFLEX],
    ["2-QB", TWO_QB],
  ] as const) {
    for (const { value } of BUDGET_PRESETS) {
      it(`${value} funds the first bench spot above the rest (${name})`, () => {
        const amounts = generatePresetAmounts(value, slots, 200);
        expect(total(amounts)).toBe(200);
        expect(amounts.BN1!).toBeGreaterThan(amounts.BN2!);
        expect(amounts.BN2!).toBeLessThanOrEqual(3);
      });
    }
  }

  it("gives Balanced about a FLEX player's money for it", () => {
    const amounts = generatePresetAmounts("balanced", SUPERFLEX, 200);
    expect(amounts.BN1!).toBeGreaterThanOrEqual(10);
  });
});

const BEFORE: Record<string, Record<string, number>> = {
  "starsAndScrubs": {
    "QB": 22,
    "RB1": 39,
    "RB2": 34,
    "WR1": 35,
    "WR2": 30,
    "FLEX": 11,
    "TE": 14,
    "DST": 3,
    "K": 3,
    "BN1": 2,
    "BN2": 2,
    "BN3": 2,
    "BN4": 1,
    "BN5": 1,
    "BN6": 1
  },
  "balanced": {
    "QB": 19,
    "RB1": 32,
    "RB2": 29,
    "WR1": 30,
    "WR2": 25,
    "FLEX": 17,
    "TE": 21,
    "DST": 5,
    "K": 5,
    "BN1": 4,
    "BN2": 3,
    "BN3": 3,
    "BN4": 3,
    "BN5": 2,
    "BN6": 2
  },
  "zeroRb": {
    "QB": 19,
    "RB1": 16,
    "RB2": 14,
    "WR1": 39,
    "WR2": 34,
    "FLEX": 23,
    "TE": 28,
    "DST": 5,
    "K": 5,
    "BN1": 4,
    "BN2": 3,
    "BN3": 3,
    "BN4": 3,
    "BN5": 2,
    "BN6": 2
  },
  "heroRb": {
    "QB": 15,
    "RB1": 57,
    "RB2": 11,
    "WR1": 30,
    "WR2": 26,
    "FLEX": 18,
    "TE": 21,
    "DST": 4,
    "K": 4,
    "BN1": 3,
    "BN2": 3,
    "BN3": 2,
    "BN4": 2,
    "BN5": 2,
    "BN6": 2
  },
  "superflexHeavy": {
    "QB": 38,
    "RB1": 30,
    "RB2": 26,
    "WR1": 27,
    "WR2": 23,
    "FLEX": 16,
    "TE": 19,
    "DST": 4,
    "K": 4,
    "BN1": 3,
    "BN2": 2,
    "BN3": 2,
    "BN4": 2,
    "BN5": 2,
    "BN6": 2
  }
};

describe("1-QB leagues", () => {
  for (const { value } of BUDGET_PRESETS) {
    it(`${value} keeps its amounts`, () => {
      expect(generatePresetAmounts(value, ONE_QB, 200)).toEqual(BEFORE[value]);
    });
  }
});

describe("2-QB leagues", () => {
  it("funds both starting QBs above the third-QB bench spot", () => {
    const amounts = generatePresetAmounts("balanced", TWO_QB, 200);
    expect(amounts.QB2!).toBeGreaterThan(amounts.BN1!);
  });
});
