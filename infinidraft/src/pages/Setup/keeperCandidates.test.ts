import { describe, expect, it } from "vitest";
import { roundKeeperValue } from "../../lib/keeperCost";
import { sortValuesDescending } from "../../lib/valueRank";
import type { Position } from "../../types";
import { isRecommended, orderKeeperCandidates } from "./keeperCandidates";

// Story 551: Pick keepers put waiver pickups and a kicker above Brock
// Bowers and Cam Skattebo in a 10-team, 17-round snake league.

const TEAMS = 10;
// A value curve like the real one: steep at the top, flat at the $1
// replacement floor for the last ~60 picks.
const pool = sortValuesDescending(
  Array.from({ length: TEAMS * 17 }, (_, i) => ({
    fpid: 10_000 + i,
    dollarValue: Math.max(1, Math.round(80 * Math.exp(-i / 30))),
  })),
);

type Row = {
  name: string;
  position: Position;
  isKept: boolean;
  sequence: number | null;
  surplus: number | null;
  value: number | null;
  gain: number | null;
  saves: boolean;
};

// A snake candidate the way PickKeepersStep builds it.
function snakeRow(name: string, position: Position, value: number, costRound: number): Row {
  const judged = roundKeeperValue(value, costRound, pool, TEAMS);
  return {
    name,
    position,
    isKept: false,
    sequence: null,
    surplus: judged.surplus,
    value,
    gain: judged.savingsRounds,
    saves: judged.savingsRounds !== null,
  };
}

describe("snake keeper suggestions (Moon River Rock)", () => {
  const rows = [
    snakeRow("Cam Little", "K", 1, 17),
    snakeRow("Emari Demercado", "RB", 1, 17),
    snakeRow("Dylan Sampson", "RB", 1, 17),
    snakeRow("Oronde Gadsden", "TE", 1, 17),
    snakeRow("Brock Bowers", "TE", 48, 5), // worth about round 2
    snakeRow("Cam Skattebo", "RB", 13, 10), // worth about round 6
  ];

  it("ranks the stars by value saved, ahead of $1 players and the kicker", () => {
    const ordered = orderKeeperCandidates(rows, "value");
    expect(ordered.slice(0, 2).map((r) => r.name)).toEqual(["Brock Bowers", "Cam Skattebo"]);
    expect(ordered.filter(isRecommended).map((r) => r.name)).toEqual([
      "Brock Bowers",
      "Cam Skattebo",
    ]);
    expect(ordered.at(-1)?.name).toBe("Cam Little");
  });

  it("shows no saving for replacement-level players at a last-round cost", () => {
    for (const row of rows.filter((r) => r.value === 1)) {
      expect(row.surplus).toBe(0);
      expect(row.gain).toBeNull();
    }
    expect(rows.find((r) => r.name === "Brock Bowers")?.gain).toBe(3);
    expect(rows.find((r) => r.name === "Cam Skattebo")?.gain).toBe(4);
  });

  it("puts the bigger dollar saving first, even at fewer rounds saved", () => {
    const bowers = rows.find((r) => r.name === "Brock Bowers")!;
    const skattebo = rows.find((r) => r.name === "Cam Skattebo")!;
    expect(bowers.gain!).toBeLessThan(skattebo.gain!);
    expect(bowers.surplus!).toBeGreaterThan(skattebo.surplus!);
  });
});

describe("what counts as a real bargain", () => {
  it("doesn't recommend a player kept at their own fair round", () => {
    // The best player in the pool, kept in round 1: above round 1's
    // average, but no round saved.
    const star = snakeRow("Round 1 star", "RB", 80, 1);
    expect(star.surplus!).toBeGreaterThan(0);
    expect(star.gain).toBeNull();
    expect(isRecommended(star)).toBe(false);
  });

  it("never recommends a kicker or defense, even with a real saving", () => {
    const kicker = snakeRow("Valuable kicker", "K", 13, 12);
    const defense = snakeRow("Valuable defense", "DST", 13, 12);
    expect(kicker.gain).not.toBeNull();
    expect(isRecommended(kicker)).toBe(false);
    expect(isRecommended(defense)).toBe(false);
    const skattebo = snakeRow("Cam Skattebo", "RB", 13, 10);
    expect(orderKeeperCandidates([kicker, skattebo, defense], "value").map((r) => r.name)).toEqual([
      "Cam Skattebo",
      "Valuable kicker",
      "Valuable defense",
    ]);
  });
});

describe("a team of $1 players (Staffordability)", () => {
  it("recommends nobody and shows no savings", () => {
    const rows = ["Tre Tucker", "Shedeur Sanders", "Gardner Minshew", "Quentin Johnston"].map(
      (name) => snakeRow(name, "WR", 1, 17),
    );
    expect(rows.filter(isRecommended)).toEqual([]);
    expect(rows.every((r) => r.gain === null)).toBe(true);
  });
});

describe("rounds past the end of the pool", () => {
  it("lists the player but recommends nothing", () => {
    const row = snakeRow("Deep Keeper", "WR", 20, 30);
    expect(row.surplus).toBeNull();
    expect(row.gain).toBeNull();
    expect(isRecommended(row)).toBe(false);
  });
});

describe("auction keeper suggestions", () => {
  const auctionRow = (name: string, position: Position, gain: number | null): Row => ({
    name,
    position,
    isKept: false,
    sequence: null,
    surplus: gain,
    value: gain === null ? null : 20 + gain,
    gain,
    saves: gain !== null && gain > 0,
  });

  it("still orders by dollars saved", () => {
    const rows = [
      auctionRow("Small bargain", "WR", 4),
      auctionRow("Overpay", "RB", -6),
      auctionRow("Big bargain", "RB", 22),
      auctionRow("Even", "TE", 0),
      auctionRow("No value", "QB", null),
    ];
    expect(orderKeeperCandidates(rows, "surplus").map((r) => r.name)).toEqual([
      "Big bargain",
      "Small bargain",
      "Even",
      "Overpay",
      "No value",
    ]);
  });

  it("keeps kept players first, in the order they were added", () => {
    const kept = (name: string, sequence: number): Row => ({
      ...auctionRow(name, "RB", 1),
      isKept: true,
      sequence,
    });
    const rows = [auctionRow("Big bargain", "RB", 22), kept("Second keeper", 2), kept("First keeper", 1)];
    expect(orderKeeperCandidates(rows, "surplus").map((r) => r.name)).toEqual([
      "First keeper",
      "Second keeper",
      "Big bargain",
    ]);
  });
});
