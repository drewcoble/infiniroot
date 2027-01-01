import { describe, expect, it } from "vitest";
import { emptyStarterSlots } from "./emptyStarterSlots";

const SLOTS = { QB: 1, SUPERFLEX: 1, RB: 2, WR: 2, FLEX: 1, TE: 1, DST: 1, K: 0, BENCH: 6 };
const FULL = ["QB", "SUPERFLEX", "RB", "RB", "WR", "WR", "FLEX", "TE", "DST"];

describe("emptyStarterSlots", () => {
  it("finds nothing open in a full lineup, whatever's on the bench", () => {
    expect(emptyStarterSlots(FULL, SLOTS)).toEqual([]);
    expect(emptyStarterSlots([...FULL, "BENCH", "IR"], SLOTS)).toEqual([]);
  });

  it("finds the second RB spot when a starter is benched", () => {
    const lineup = FULL.filter((_, index) => index !== 2);
    expect(emptyStarterSlots([...lineup, "BENCH"], SLOTS)).toEqual(["RB"]);
  });

  it("opens every starting spot when everyone is benched", () => {
    expect(emptyStarterSlots(["BENCH", "IR"], SLOTS)).toEqual(FULL);
  });

  it("adds nothing when there's no lineup to read", () => {
    expect(emptyStarterSlots([], SLOTS)).toEqual([]);
    expect(emptyStarterSlots([undefined, undefined], SLOTS)).toEqual([]);
  });

  it("ignores more players in a slot than the league counts", () => {
    expect(emptyStarterSlots([...FULL, "RB", "K"], SLOTS)).toEqual([]);
  });
});
