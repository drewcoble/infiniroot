import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BidBoardRow } from "@shared-core/useBidsBoard";
import type { MyBidDrops } from "@shared-core/useBidSheet";
import type { TieStatus } from "@shared-core/useTieStatus";
import { dropKey, nextClose, plannedDropLabel, splitMyBids } from "./myBids.ts";

function row(overrides: Partial<BidBoardRow>): BidBoardRow {
  return {
    fpid: 1,
    cycleId: "c1",
    cycleType: "weekly",
    closesAt: 1000,
    name: "Player",
    position: "RB",
    team: null,
    rosRank: 0,
    positionRank: 0,
    rosPpg: 0,
    actualPpg: 0,
    rosteredByTeamName: null,
    currentPrice: 5,
    leadingTeamName: "Mine",
    bidCount: 1,
    onWaiver: false,
    leaderShortDrop: false,
    myMaxBid: 10,
    myTeamId: "t1",
    myTeamName: "Mine",
    myTie: null,
    category: "winning",
    ...overrides,
  };
}

function drops(overrides: Partial<MyBidDrops>): MyBidDrops {
  return {
    cycleId: "c1",
    fpid: 1,
    maxBid: 10,
    dropFpids: [],
    shared: [],
    leading: true,
    shortDrop: false,
    plannedDrop: { openSpot: true },
    ...overrides,
  };
}

const tie = { leading: false } as TieStatus;

describe("splitMyBids", () => {
  test("puts invalid, tied and outbid bids in Need you, in that order", () => {
    const rows = [
      row({ fpid: 1, name: "Outbid", category: "outbid", leadingTeamName: "Tomb" }),
      row({ fpid: 2, name: "Winning", myMaxBid: 16 }),
      row({ fpid: 3, name: "Tied", category: "outbid", myTie: tie }),
      row({ fpid: 4, name: "Invalid", myMaxBid: 6 }),
      row({ fpid: 5, name: "Someone else's", myTeamId: null, myMaxBid: null, category: "other" }),
    ];
    const map = new Map([[dropKey("t1", "c1", 4), drops({ fpid: 4, shortDrop: true })]]);
    const split = splitMyBids(rows, map);
    assert.deepEqual(
      split.needYou.map((n) => [n.row.name, n.reason]),
      [
        ["Invalid", "invalid"],
        ["Tied", "tied"],
        ["Outbid", "outbid"],
      ],
    );
    assert.deepEqual(
      split.winning.map((r) => r.name),
      ["Winning"],
    );
    assert.deepEqual(split.counts, { winning: 2, outbid: 1, tied: 1, invalid: 1 });
    // The invalid bid's max stays held too.
    assert.equal(split.committed, 22);
  });

  test("sorts by earlier close, then higher price", () => {
    const rows = [
      row({ fpid: 1, name: "Late", closesAt: 2000, currentPrice: 30 }),
      row({ fpid: 2, name: "Cheap", closesAt: 1000, currentPrice: 2 }),
      row({ fpid: 3, name: "Pricey", closesAt: 1000, currentPrice: 9 }),
    ];
    assert.deepEqual(
      splitMyBids(rows, new Map()).winning.map((r) => r.name),
      ["Pricey", "Cheap", "Late"],
    );
  });
});

describe("plannedDropLabel", () => {
  const roster = new Map([[7, "Bench Guy"]]);
  test("names the drop, an empty spot, or a failed move", () => {
    assert.deepEqual(plannedDropLabel({ dropFpid: 7 }, roster), {
      text: "Bench Guy",
      fails: false,
    });
    assert.deepEqual(plannedDropLabel({ openSpot: true }, roster), {
      text: "Empty spot",
      fails: false,
    });
    assert.deepEqual(plannedDropLabel(null, roster), { text: "No drop left", fails: true });
    assert.deepEqual(plannedDropLabel(undefined, roster), { text: "—", fails: false });
  });
});

describe("nextClose", () => {
  test("is the soonest close, or null with no bids", () => {
    assert.equal(nextClose([{ closesAt: 30 }, { closesAt: 10 }, { closesAt: 20 }]), 10);
    assert.equal(nextClose([]), null);
  });
});
