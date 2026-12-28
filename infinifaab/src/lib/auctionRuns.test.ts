import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";
import { possessive, resultDetail, resultWinner, soonestOpenRun } from "./auctionRuns.ts";

// Runs with Node's own test runner (`npm test -w infinifaab`), no extra
// packages: Node strips the types, and the only alias import is type-only.

function row(overrides: Partial<AuctionResultRow>): AuctionResultRow {
  return {
    cycleId: "c1",
    closesAt: 0,
    cycleType: "weekly",
    fpid: 1,
    playerName: "Player One",
    position: "RB",
    bidCount: 3,
    mine: null,
    winnerTeamName: null,
    price: null,
    howWon: null,
    waiverPosition: null,
    dropPlayerName: null,
    usedOpenSpot: false,
    failedTeamName: null,
    failure: null,
    clearedEarly: false,
    finishBy: null,
    voidedTeamName: null,
    voidedAt: null,
    ...overrides,
  };
}

describe("resultDetail", () => {
  test("a win shows the winner, how it was won and the bid count", () => {
    assert.equal(
      resultDetail(row({ winnerTeamName: "Gridiron", price: 12, howWon: "tieWaiver", waiverPosition: 4 })),
      "Gridiron · tie, waiver #4 · 3 bids",
    );
    assert.equal(
      resultDetail(row({ winnerTeamName: "Gridiron", price: 12, howWon: "outbid", bidCount: 1 })),
      "Gridiron · 1 bid",
    );
  });

  // Bug 414: voided and failed results left the bid count out.
  test("a voided win keeps the bid count", () => {
    assert.equal(
      resultDetail(row({ voidedTeamName: "Train Enthusiasts", voidedAt: 1 })),
      "No winner - the commissioner voided Train Enthusiasts' win · 3 bids",
    );
    assert.equal(
      resultDetail(row({ voidedTeamName: "Gridiron", voidedAt: 1, bidCount: 1 })),
      "No winner - the commissioner voided Gridiron's win · 1 bid",
    );
  });

  test("a failed move keeps the bid count", () => {
    assert.equal(
      resultDetail(row({ failedTeamName: "Gridiron", failure: "noDrop", bidCount: 2 })),
      "Move failed · back in the next run · 2 bids",
    );
  });

  test("a player who cleared waivers early keeps the bid count", () => {
    assert.equal(
      resultDetail(row({ clearedEarly: true, bidCount: 0 })),
      "No winner - cleared waivers before close · No bids",
    );
  });

  test("no winner shows the bid count", () => {
    assert.equal(resultDetail(row({ bidCount: 0 })), "No winner · No bids");
  });

  test("every kind of result ends with the bid count", () => {
    const rows = [
      row({ winnerTeamName: "Gridiron", price: 5 }),
      row({ voidedTeamName: "Gridiron" }),
      row({ failedTeamName: "Gridiron" }),
      row({ clearedEarly: true }),
      row({}),
    ];
    for (const r of rows) assert.match(resultDetail(r), / · 3 bids$/);
  });
});

describe("possessive", () => {
  test("adds an apostrophe alone after a final s", () => {
    assert.equal(possessive("Train Enthusiasts"), "Train Enthusiasts'");
    assert.equal(possessive("Gridiron"), "Gridiron's");
  });
});

describe("resultWinner", () => {
  test("names the winner and how they won", () => {
    assert.deepEqual(
      resultWinner(
        row({ winnerTeamName: "Tomb", price: 12, howWon: "tieWaiver", waiverPosition: 3 }),
      ),
      { winner: "Tomb", note: "tie, waiver #3" },
    );
    assert.deepEqual(resultWinner(row({ winnerTeamName: "Tomb", price: 12, howWon: "outbid" })), {
      winner: "Tomb",
      note: null,
    });
  });

  test("says why no one won", () => {
    assert.deepEqual(resultWinner(row({ voidedTeamName: "Train Enthusiasts" })), {
      winner: null,
      note: "The commissioner voided Train Enthusiasts' win",
    });
    assert.deepEqual(resultWinner(row({ failedTeamName: "Tomb", failure: "noDrop" })), {
      winner: null,
      note: "Move failed · back in the next run",
    });
    assert.deepEqual(resultWinner(row({ clearedEarly: true })), {
      winner: null,
      note: "Cleared waivers before close",
    });
    assert.deepEqual(resultWinner(row({})), { winner: null, note: null });
  });
});

describe("soonestOpenRun", () => {
  const weekly = { id: "weekly", closesAt: 500 };
  const daily = { id: "daily", closesAt: 200 };

  test("picks the open run that closes first", () => {
    assert.equal(soonestOpenRun([weekly, daily], 100)?.id, "daily");
  });

  test("skips a run past its close time while it's being closed", () => {
    assert.equal(soonestOpenRun([weekly, daily], 300)?.id, "weekly");
  });

  test("falls back to the soonest past-due run when every run is past due", () => {
    assert.equal(soonestOpenRun([weekly, daily], 600)?.id, "daily");
  });

  test("is null with no open run", () => {
    assert.equal(soonestOpenRun([], 100), null);
  });
});
