import { describe, expect, it } from "vitest";
import { chooseDrop, coverInOrder, planDrops } from "./dropMatching";

// Drew's example (story 301): RB A drop X; RB B drop X, then Y; QB C drop Z.
const X = 901;
const Y = 902;
const Z = 903;
const A = { key: "A", list: [X] };
const B = { key: "B", list: [X, Y] };
const C = { key: "C", list: [Z] };

describe("coverInOrder", () => {
  it("covers Drew's example whichever bid comes first", () => {
    for (const order of [
      [A, B, C],
      [B, A, C],
      [C, B, A],
      [B, C, A],
    ]) {
      const result = coverInOrder(order, 0);
      expect(result.short).toEqual([]);
      expect(result.assignment.get("A")).toEqual({ dropFpid: X });
      expect(result.assignment.get("B")).toEqual({ dropFpid: Y });
      expect(result.assignment.get("C")).toEqual({ dropFpid: Z });
    }
  });

  it("leaves the lowest-priority bid short when two bids have only one player", () => {
    const second = { key: "A2", list: [X] };
    expect(coverInOrder([A, second], 0).short).toEqual(["A2"]);
    expect(coverInOrder([second, A], 0).short).toEqual(["A"]);
  });

  it("lets an open spot cover any bid", () => {
    const second = { key: "A2", list: [X] };
    const result = coverInOrder([A, second, { key: "none", list: [] }], 1);
    expect(result.short).toEqual(["none"]);
    expect(coverInOrder([A, second], 1).short).toEqual([]);
  });

  it("skips players already used", () => {
    expect(coverInOrder([A, B], 0, new Set([X])).short).toEqual(["A"]);
  });
});

describe("chooseDrop", () => {
  it("takes the first choice when nothing else needs it", () => {
    expect(chooseDrop(B, [C], 0)).toEqual({ dropFpid: X });
  });

  it("passes over a first choice a later bid needs", () => {
    expect(chooseDrop(B, [A, C], 0)).toEqual({ dropFpid: Y });
  });

  it("prefers an open spot, unless a later bid needs the spot", () => {
    expect(chooseDrop(A, [C], 1)).toEqual({ openSpot: true });
    const noList = { key: "none", list: [] };
    expect(chooseDrop(A, [noList], 1)).toEqual({ dropFpid: X });
  });

  it("still takes a drop when a later bid can't be covered either way", () => {
    const second = { key: "A2", list: [X] };
    expect(chooseDrop(A, [second], 0)).toEqual({ dropFpid: X });
  });

  it("keeps a higher-priority later bid covered over a lower one", () => {
    // Taking X leaves P2 short; taking Y leaves P3 short. P2 comes first.
    const first = { key: "P1", list: [X, Y] };
    const p2 = { key: "P2", list: [X] };
    const p3 = { key: "P3", list: [Y] };
    expect(chooseDrop(first, [p2, p3], 0)).toEqual({ dropFpid: Y });
  });

  it("returns null when nothing is left", () => {
    expect(chooseDrop(A, [], 0, new Set([X]))).toBeNull();
  });
});

describe("planDrops", () => {
  it("plans Drew's example with B first", () => {
    const plan = planDrops([B, A, C], 0);
    expect(plan.get("B")).toEqual({ dropFpid: Y });
    expect(plan.get("A")).toEqual({ dropFpid: X });
    expect(plan.get("C")).toEqual({ dropFpid: Z });
  });

  it("marks a bid with nothing left as failing", () => {
    const plan = planDrops([A, { key: "A2", list: [X] }], 0);
    expect(plan.get("A")).toEqual({ dropFpid: X });
    expect(plan.get("A2")).toBeNull();
  });
});
