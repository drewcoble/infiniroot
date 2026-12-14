import { describe, expect, it } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  applyAdd,
  applyDrop,
  checkChanges,
  claimsCheckedFrom,
  coversAdd,
  evaluateCheck,
  FAAB_CHARGE_GRACE_MS,
  recheckSeenMove,
  type CheckDraft,
  type CheckFacts,
  type PlatformTransaction,
} from "./moveChecks";

const A = "teamA" as Id<"seasonTeams">;
const B = "teamB" as Id<"seasonTeams">;
const CLOSE = 1_000_000;

function draft(overrides: Partial<CheckDraft> = {}): CheckDraft {
  return {
    _id: "check" as Id<"faAuctionMoveChecks">,
    cycleId: "cycle" as Id<"faAuctionCycles">,
    teamId: A,
    fpid: 1,
    price: 10,
    dropFpid: 9,
    closedAt: CLOSE,
    deadlineAt: CLOSE + 1000,
    status: "waiting",
    problems: [],
    ...overrides,
  };
}

function facts(overrides: Partial<CheckFacts> = {}): CheckFacts {
  return {
    now: CLOSE + 10,
    rosterTeamId: null,
    dropStillOnTeam: true,
    onWaivers: true,
    faabPending: false,
    ...overrides,
  };
}

function txn(moves: PlatformTransaction["moves"], extra: Partial<PlatformTransaction> = {}) {
  return { transactionId: "yahoo:1", at: CLOSE + 5, moves, ...extra };
}

describe("coversAdd", () => {
  it("a waiting check covers adds after its close only", () => {
    expect(coversAdd(draft(), CLOSE + 1)).toBe(true);
    expect(coversAdd(draft(), CLOSE - 1)).toBe(false);
  });

  it("a done check covers only the add the roster saw first", () => {
    const viaRoster = draft({ status: "done", addedAt: CLOSE + 50 });
    expect(coversAdd(viaRoster, CLOSE + 40)).toBe(true);
    expect(coversAdd(viaRoster, CLOSE + 60)).toBe(false);
    const viaTxn = draft({ status: "done", addedAt: CLOSE + 50, addTransactionId: "yahoo:1" });
    expect(coversAdd(viaTxn, CLOSE + 40)).toBe(false);
  });

  it("a closed check covers adds until it was closed", () => {
    const closed = draft({ status: "closed", doneAt: CLOSE + 50 });
    expect(coversAdd(closed, CLOSE + 50)).toBe(true);
    expect(coversAdd(closed, CLOSE + 51)).toBe(false);
  });
});

describe("applyAdd / applyDrop", () => {
  it("an add to another team with no team mapped keeps the platform's name", () => {
    const next = applyAdd(
      draft(),
      txn([]),
      { fpid: 1, kind: "add", source: "freeagents", platformTeamName: "Team X" },
    );
    expect(next.problems).toEqual([
      { kind: "otherTeam", at: CLOSE + 5, platformTeamName: "Team X" },
    ]);
  });

  it("an add after the move landed doesn't flag another team", () => {
    const next = applyAdd(draft({ addedAt: CLOSE + 1 }), txn([]), {
      fpid: 1,
      kind: "add",
      teamId: B,
    });
    expect(next.problems).toEqual([]);
  });

  it("an open-spot win flags any drop made in the same move", () => {
    const move = txn([
      { fpid: 1, kind: "add", teamId: A },
      { fpid: 4, kind: "drop", teamId: A },
    ]);
    const openSpotWin = draft({ openSpot: true });
    delete openSpotWin.dropFpid;
    const next = applyAdd(openSpotWin, move, move.moves[0]!);
    expect(next.problems).toMatchObject([{ kind: "wrongDrop", fpid: 4 }]);
  });

  it("the same price from the platform is no problem", () => {
    const move = txn([{ fpid: 1, kind: "add", teamId: A }], { faabBid: 10 });
    expect(applyAdd(draft(), move, move.moves[0]!).problems).toEqual([]);
  });

  it("a drop by another team, of another player, or before close changes nothing", () => {
    const check = draft();
    expect(applyDrop(check, txn([]), { fpid: 9, kind: "drop", teamId: B })).toBe(check);
    expect(applyDrop(check, txn([]), { fpid: 8, kind: "drop", teamId: A })).toBe(check);
    expect(
      applyDrop(check, txn([], { at: CLOSE - 1 }), { fpid: 9, kind: "drop", teamId: A }),
    ).toBe(check);
  });
});

describe("story 210 false alarms", () => {
  it("a drop of the team's other win in the same run isn't a wrong drop", () => {
    const add = { fpid: 1, kind: "add" as const, teamId: A };
    const swapped = txn([add, { fpid: 8, kind: "drop", teamId: A }]);
    expect(applyAdd(draft(), swapped, add, new Set([8])).problems).toEqual([]);
    // Any other drop still is.
    expect(applyAdd(draft(), swapped, add, new Set([7])).problems).toMatchObject([
      { kind: "wrongDrop", fpid: 8 },
    ]);
  });

  it("recheckSeenMove keeps the transaction and the sticky problems only", () => {
    const seen = draft({ status: "done", addedAt: CLOSE + 50, dropDoneAt: CLOSE + 50, doneAt: CLOSE + 50 });
    const add = { fpid: 1, kind: "add" as const, teamId: A, source: "waivers" as const };
    const next = recheckSeenMove(seen, txn([add, { fpid: 7, kind: "drop", teamId: A }], { faabBid: 12 }), add);
    expect(next.problems).toMatchObject([
      { kind: "priceDiffers", platformPrice: 12 },
      { kind: "wrongDrop", fpid: 7 },
    ]);
    expect(checkChanges(seen, next)).toEqual({ addTransactionId: "yahoo:1", problems: next.problems });

    // Price and drop as the win said: only the transaction id is written.
    const clean = recheckSeenMove(seen, txn([add, { fpid: 9, kind: "drop", teamId: A }], { faabBid: 10 }), add);
    expect(checkChanges(seen, clean)).toEqual({ addTransactionId: "yahoo:1" });
  });

  it("claims count from when the auction was turned on, or bidding opens", () => {
    const now = 5_000;
    expect(claimsCheckedFrom({ enabledAt: 1_000, biddingOpensAt: undefined, firstPoll: true, now })).toBe(1_000);
    expect(claimsCheckedFrom({ enabledAt: 1_000, biddingOpensAt: 2_000, firstPoll: false, now })).toBe(2_000);
    // Turned on before enabledAt existed: the first poll only logs the feed.
    expect(claimsCheckedFrom({ enabledAt: undefined, biddingOpensAt: undefined, firstPoll: true, now })).toBe(now);
    expect(claimsCheckedFrom({ enabledAt: undefined, biddingOpensAt: undefined, firstPoll: false, now })).toBe(0);
  });
});

describe("evaluateCheck", () => {
  it("leaves a fresh waiting check alone", () => {
    const check = draft();
    const next = evaluateCheck(check, facts());
    expect(checkChanges(check, next)).toBeNull();
  });

  it("the roster shows the add and drop: done", () => {
    const next = evaluateCheck(draft(), facts({ rosterTeamId: A, dropStillOnTeam: false }));
    expect(next).toMatchObject({ status: "done", addedAt: CLOSE + 10, dropDoneAt: CLOSE + 10 });
  });

  it("done keeps only the problems that stay", () => {
    const check = draft({
      problems: [
        { kind: "wrongDrop", at: 1, fpid: 4 },
        { kind: "late", at: 2 },
        { kind: "priceDiffers", at: 3, platformPrice: 12 },
      ],
    });
    const next = evaluateCheck(check, facts({ rosterTeamId: A, dropStillOnTeam: false }));
    expect(next.problems.map((p) => p.kind)).toEqual(["wrongDrop", "priceDiffers"]);
  });

  it("late covers a missing drop too", () => {
    const next = evaluateCheck(
      draft({ addedAt: CLOSE + 1 }),
      facts({ now: CLOSE + 1000, rosterTeamId: A }),
    );
    expect(next.status).toBe("waiting");
    expect(next.problems).toMatchObject([{ kind: "late" }]);
  });

  it("an unchanged problem keeps its time, so nothing is rewritten", () => {
    const first = evaluateCheck(draft(), facts({ onWaivers: false }));
    const second = evaluateCheck(first, facts({ now: CLOSE + 20, onWaivers: false }));
    expect(checkChanges(first, second)).toBeNull();
  });

  it("keeps the waiver-claim mark a transaction put on the same team", () => {
    const check = draft({
      problems: [{ kind: "otherTeam", at: 5, teamId: B, viaWaiverClaim: true }],
    });
    const next = evaluateCheck(check, facts({ rosterTeamId: B }));
    expect(next.problems).toEqual(check.problems);
  });

  it("waits on the platform's FAAB and flags it after the grace", () => {
    const check = draft({ addedAt: CLOSE, dropDoneAt: CLOSE });
    expect(evaluateCheck(check, facts({ faabPending: true })).status).toBe("waiting");
    const late = evaluateCheck(
      check,
      facts({ now: CLOSE + FAAB_CHARGE_GRACE_MS, faabPending: true }),
    );
    expect(late.problems).toMatchObject([{ kind: "faabNotCharged" }]);
  });

  it("doesn't touch a check that isn't waiting", () => {
    const check = draft({ status: "closed" });
    expect(evaluateCheck(check, facts({ onWaivers: false }))).toBe(check);
  });
});
