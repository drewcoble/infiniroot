import { describe, expect, it } from "vitest";
import { calloutKeeperValue, calloutValue, pickExtreme, rankedBySign } from "./reportCard";

/**
 * Story 530: the report card's best/worst pick, steals/reaches and keeper
 * callouts. A steal or best pick needs a plus callout value and a reach or
 * worst pick a minus one; a pick the callouts leave out is neither.
 */

type Pick = {
  name: string;
  surplus: number | null;
  keeperSurplus: number | null;
  adpSurplus: number | null;
  roundSurplus: number | null;
};

// A snake pick: ADP surplus shown, value-curve surplus as the veto.
const snake = (name: string, adpSurplus: number, roundSurplus: number): Pick => ({
  name,
  surplus: null,
  keeperSurplus: null,
  adpSurplus,
  roundSurplus,
});
// An auction pick or keeper: real $ surplus.
const auction = (name: string, surplus: number | null, keeperSurplus: number | null = null): Pick => ({
  name,
  surplus,
  keeperSurplus,
  adpSurplus: null,
  roundSurplus: null,
});

const names = (picks: Pick[]) => picks.map((p) => p.name);
const snakeValue = (p: Pick) => calloutValue(p, false);
const auctionValue = (p: Pick) => calloutValue(p, true);

describe("snake best and worst pick (QA Snake Superflex Dec 29, Team 1)", () => {
  // Goff -98 vs ADP, but the value curve reads him as a steal: left out.
  const goff = snake("Jared Goff", -98, 2);
  const warren = snake("Tyler Warren", -75, -3);
  const daniels = snake("Jayden Daniels", 4, 1);
  const team = [goff, warren, daniels];

  it("never picks a left-out pick, and best beats worst", () => {
    expect(snakeValue(goff)).toBeNull();
    expect(pickExtreme(team, snakeValue, "best")?.name).toBe("Jayden Daniels");
    expect(pickExtreme(team, snakeValue, "worst")?.name).toBe("Tyler Warren");
  });

  it("has no best pick when the team has no steal", () => {
    const noSteal = [goff, warren, snake("Kyren Williams", -10, -1)];
    expect(pickExtreme(noSteal, snakeValue, "best")).toBeUndefined();
    expect(pickExtreme(noSteal, snakeValue, "worst")?.name).toBe("Tyler Warren");
  });

  it("has no worst pick when the team has no reach", () => {
    const allSteals = [daniels, snake("Bijan Robinson", 12, 2)];
    expect(pickExtreme(allSteals, snakeValue, "worst")).toBeUndefined();
    expect(pickExtreme(allSteals, snakeValue, "best")?.name).toBe("Bijan Robinson");
  });
});

describe("league steals and reaches", () => {
  const picks = [
    snake("Puka Nacua", 15, 2),
    snake("Jayden Daniels", 4, 1),
    snake("Joe Burrow", -1, -1),
    snake("Trevor Lawrence", -10, -2),
    snake("James Cook", -11, -2),
    snake("Jared Goff", -98, 2),
    snake("Even Pick", 0, 0),
  ];

  it("lists only plus picks as steals, even when that's fewer than five", () => {
    expect(names(rankedBySign(picks, snakeValue, "best").slice(0, 5))).toEqual([
      "Puka Nacua",
      "Jayden Daniels",
    ]);
  });

  it("lists only minus picks as reaches, biggest first", () => {
    expect(names(rankedBySign(picks, snakeValue, "worst").slice(0, 5))).toEqual([
      "James Cook",
      "Trevor Lawrence",
      "Joe Burrow",
    ]);
  });

  it("keeps a pick the value curve disagrees with out of both lists", () => {
    const all = [...rankedBySign(picks, snakeValue, "best"), ...rankedBySign(picks, snakeValue, "worst")];
    expect(names(all)).not.toContain("Jared Goff");
    expect(names(all)).not.toContain("Even Pick");
  });

  it("returns nothing for a draft with no steals", () => {
    const reachesOnly = picks.filter((p) => (p.adpSurplus ?? 0) < 0);
    expect(rankedBySign(reachesOnly, snakeValue, "best")).toEqual([]);
  });
});

describe("auction", () => {
  const picks = [
    auction("Bargain RB", 14),
    auction("Fair WR", 0),
    auction("Small overpay", -3),
    auction("Big overpay", -22),
    auction("No value", null),
  ];

  it("uses dollar surplus with the same sign rule", () => {
    expect(names(rankedBySign(picks, auctionValue, "best"))).toEqual(["Bargain RB"]);
    expect(names(rankedBySign(picks, auctionValue, "worst"))).toEqual(["Big overpay", "Small overpay"]);
    expect(pickExtreme([picks[3]!, picks[2]!], auctionValue, "best")).toBeUndefined();
  });
});

describe("keepers (QA Linear Keeper Dec 30)", () => {
  it("never calls a +8 keeper the worst", () => {
    const henry = snake("Derrick Henry", 8, 1);
    const keeperValue = (p: Pick) => calloutKeeperValue(p, false);
    expect(pickExtreme([henry], keeperValue, "best")?.name).toBe("Derrick Henry");
    expect(pickExtreme([henry], keeperValue, "worst")).toBeUndefined();
    expect(rankedBySign([henry], keeperValue, "worst")).toEqual([]);
  });

  it("uses keeper surplus in an auction", () => {
    const keeperValue = (p: Pick) => calloutKeeperValue(p, true);
    const keepers = [auction("Cheap keeper", null, 12), auction("Pricey keeper", null, -6)];
    expect(pickExtreme(keepers, keeperValue, "best")?.name).toBe("Cheap keeper");
    expect(pickExtreme(keepers, keeperValue, "worst")?.name).toBe("Pricey keeper");
  });
});
