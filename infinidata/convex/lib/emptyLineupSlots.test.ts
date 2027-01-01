import { describe, expect, it } from "vitest";
import { emptyLineupSlots } from "./emptyLineupSlots";

const SLOTS = { QB: 1, SUPERFLEX: 1, RB: 2, WR: 2, FLEX: 1, TE: 1, DST: 1, K: 0, BENCH: 2 };
const STARTERS = ["QB", "SUPERFLEX", "RB", "RB", "WR", "WR", "FLEX", "TE", "DST"];
const FULL = [...STARTERS, "BENCH", "BENCH"];

describe("emptyLineupSlots", () => {
  it("finds nothing open in a full lineup, whoever's on IR", () => {
    expect(emptyLineupSlots(FULL, SLOTS)).toEqual([]);
    expect(emptyLineupSlots([...FULL, "IR"], SLOTS)).toEqual([]);
  });

  it("finds the second RB spot when a starter is benched", () => {
    const lineup = FULL.filter((_, index) => index !== 2);
    expect(emptyLineupSlots(lineup, SLOTS)).toEqual(["RB"]);
  });

  it("finds open bench spots, after any open starting ones", () => {
    expect(emptyLineupSlots([...STARTERS, "BENCH"], SLOTS)).toEqual(["BENCH"]);
    expect(emptyLineupSlots(STARTERS.slice(1), SLOTS)).toEqual(["QB", "BENCH", "BENCH"]);
  });

  it("adds nothing when there's no lineup to read", () => {
    expect(emptyLineupSlots([], SLOTS)).toEqual([]);
    expect(emptyLineupSlots([undefined, undefined], SLOTS)).toEqual([]);
  });

  it("ignores more players in a slot than the league counts", () => {
    expect(emptyLineupSlots([...FULL, "RB", "K", "BENCH"], SLOTS)).toEqual([]);
  });
});
