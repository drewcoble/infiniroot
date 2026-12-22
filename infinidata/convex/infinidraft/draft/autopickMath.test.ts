import { describe, expect, it } from "vitest";
import {
  chooseAutopick,
  isShort,
  isSuperflexLeague,
  startersLeft,
  type AutopickInput,
  type AutopickLeague,
  type AutopickRosterPick,
  type Position,
} from "./autopickMath";

/**
 * Story 459: autopick drafts like an average manager - queue first, then a
 * starter it's about to lose, then best available by consensus rank with
 * basic roster sense. Never smart enough to beat a manager who's there.
 */

const ONE_QB: AutopickLeague = {
  rosterSlots: {
    QB: 1,
    RB: 2,
    WR: 2,
    TE: 1,
    DST: 1,
    K: 1,
    FLEX: 1,
    SUPERFLEX: 0,
    BENCH: 6,
  },
  flexPositions: ["RB", "WR", "TE"],
  superflexPositions: [],
  teamCount: 12,
};

const SUPERFLEX_18: AutopickLeague = {
  ...ONE_QB,
  rosterSlots: { ...ONE_QB.rosterSlots, SUPERFLEX: 1 },
  superflexPositions: ["QB", "RB", "WR", "TE"],
  teamCount: 18,
};

// A ranking built from position codes, fpids 1..n in rank order.
function rankingOf(positions: Position[]) {
  return positions.map((position, i) => ({ fpid: i + 1, position }));
}

// Deep ranks behind the players a test cares about, so no position looks
// close to running out of starters (fpids 1000 and up).
function withDepth(ranked: Array<{ fpid: number; position: Position }>) {
  const depth = (["QB", "RB", "WR", "TE"] as const).flatMap((position, p) =>
    Array.from({ length: 40 }, (_, i) => ({ fpid: 1000 + p * 100 + i, position })),
  );
  return [...ranked, ...depth];
}

function input(
  overrides: Partial<AutopickInput> & { ranked: AutopickInput["ranked"] },
): AutopickInput {
  const positionByFpid = new Map(
    overrides.ranked.map((p) => [p.fpid, p.position] as const),
  );
  return {
    league: ONE_QB,
    drafted: new Set(),
    unavailable: new Set(),
    avoid: new Set(),
    teamPicks: [],
    queue: [],
    picksLeft: Infinity,
    positionByFpid,
    picksBeforeNextTurn: 0,
    teamsBeforeNextTurn: [],
    qbStarters: null,
    ...overrides,
  };
}

const picks = (...positions: Position[]): AutopickRosterPick[] =>
  positions.map((position) => ({ position }));

describe("queue", () => {
  it("takes the first queued player still on the board", () => {
    const ranked = rankingOf(["RB", "WR", "QB", "TE"]);
    const choice = chooseAutopick(
      input({ ranked, queue: [2, 4], drafted: new Set([2]) }),
    );
    expect(choice).toEqual({ fpid: 4, reason: "queue" });
  });

  it("skips a queued player who doesn't fit an open spot", () => {
    const league: AutopickLeague = {
      ...ONE_QB,
      rosterSlots: { ...ONE_QB.rosterSlots, BENCH: 0 },
    };
    const ranked = withDepth(rankingOf(["QB", "QB", "RB"]));
    const choice = chooseAutopick(
      input({ league, ranked, queue: [2], teamPicks: picks("QB") }),
    );
    // No bench: a second QB has nowhere to go, so ranking takes over.
    expect(choice).toEqual({ fpid: 3, reason: "rank" });
  });

  it("skips a queued player who can't play", () => {
    const ranked = withDepth(rankingOf(["RB", "WR"]));
    const choice = chooseAutopick(
      input({ ranked, queue: [2], unavailable: new Set([2]) }),
    );
    expect(choice).toEqual({ fpid: 1, reason: "rank" });
  });

  it("honors a queued kicker early - it's the manager's call", () => {
    const ranked = rankingOf(["RB", "K"]);
    expect(chooseAutopick(input({ ranked, queue: [2] }))).toEqual({
      fpid: 2,
      reason: "queue",
    });
  });
});

describe("ranking with roster sense", () => {
  it("takes the best available player", () => {
    const ranked = withDepth(rankingOf(["RB", "WR", "QB"]));
    expect(chooseAutopick(input({ ranked, drafted: new Set([1]) }))).toEqual({
      fpid: 2,
      reason: "rank",
    });
  });

  it("skips players listed Out or on IR", () => {
    const ranked = withDepth(rankingOf(["RB", "WR"]));
    expect(chooseAutopick(input({ ranked, unavailable: new Set([1]) }))?.fpid).toBe(2);
  });

  it("fills starting spots before stacking a position", () => {
    // RB, RB, WR, WR, FLEX taken by RBs/WRs; QB and TE still open.
    const ranked = withDepth(rankingOf(["RB", "WR", "QB", "TE"]));
    const choice = chooseAutopick(
      input({ ranked, teamPicks: picks("RB", "RB", "RB", "WR", "WR") }),
    );
    // The RB and WR would only go to the bench.
    expect(choice?.fpid).toBe(3);
  });

  it("goes to the bench once the starters are full, under the caps", () => {
    const full = picks("QB", "RB", "RB", "WR", "WR", "TE", "RB");
    const ranked = withDepth(rankingOf(["TE", "QB", "RB"]));
    const teamPicks = [...full, ...picks("TE", "TE")];
    // Three TEs is the cap, so the next TE is passed over.
    expect(chooseAutopick(input({ ranked, teamPicks }))?.fpid).toBe(2);
  });

  it("caps QBs at 3, or 4 in superflex", () => {
    const full = picks("RB", "RB", "WR", "WR", "TE", "RB");
    const ranked = withDepth(rankingOf(["QB", "RB"]));
    expect(
      chooseAutopick(input({ ranked, teamPicks: [...full, ...picks("QB", "QB", "QB")] }))
        ?.fpid,
    ).toBe(2);
    expect(
      chooseAutopick(
        input({
          league: SUPERFLEX_18,
          ranked,
          teamPicks: [...full, ...picks("QB", "QB", "QB")],
        }),
      )?.fpid,
    ).toBe(1);
  });

  it("leaves K and DST to the last two picks", () => {
    const ranked = withDepth(rankingOf(["K", "DST", "RB"]));
    const starters = picks("QB", "RB", "RB", "WR", "WR", "TE", "RB");
    // 15 spots, 7 filled: 8 left, so no K yet.
    expect(chooseAutopick(input({ ranked, teamPicks: starters }))?.fpid).toBe(3);
    // 2 left (K and DST open): now the K.
    const nearlyFull = [...starters, ...picks("RB", "RB", "WR", "WR", "QB", "TE")];
    expect(chooseAutopick(input({ ranked, teamPicks: nearlyFull }))?.fpid).toBe(1);
  });

  it("never takes a backup K or DST", () => {
    const ranked = withDepth(rankingOf(["K", "WR"]));
    const teamPicks = picks(
      "QB", "RB", "RB", "WR", "WR", "TE", "RB", "RB", "WR", "WR", "QB", "TE", "K",
    );
    expect(chooseAutopick(input({ ranked, teamPicks }))?.fpid).toBe(2);
  });

  it("uses the last spots on open starters, not the bench", () => {
    const ranked = withDepth(rankingOf(["RB", "TE"]));
    // 13 picks, TE still open plus K: 2 spots left, both must be starters.
    const teamPicks = picks(
      "QB", "RB", "RB", "WR", "WR", "RB", "RB", "RB", "WR", "WR", "QB", "WR", "DST",
    );
    expect(chooseAutopick(input({ ranked, teamPicks }))?.fpid).toBe(2);
  });

  it("passes over the team's avoid tags", () => {
    const ranked = withDepth(rankingOf(["RB", "WR"]));
    expect(chooseAutopick(input({ ranked, avoid: new Set([1]) }))?.fpid).toBe(2);
  });

  it("goes by the team's picks left when it traded its last pick away", () => {
    const ranked = withDepth(rankingOf(["RB", "K", "DST"]));
    // 13 of 15 spots filled, K and DST open, but only one pick left: it
    // has to fill a starter, and the RB would go to the bench.
    const teamPicks = picks(
      "QB", "RB", "RB", "WR", "WR", "TE", "RB", "RB", "RB", "WR", "WR", "QB", "TE",
    );
    expect(chooseAutopick(input({ ranked, teamPicks, picksLeft: 1 }))?.fpid).toBe(2);
    // With both picks it takes the K first too, but a bench RB with 8 left.
    expect(
      chooseAutopick(input({ ranked, teamPicks: teamPicks.slice(0, 7), picksLeft: 8 }))
        ?.fpid,
    ).toBe(1);
  });

  it("never falls back to a player who can't play while others are left", () => {
    // A full roster with extra picks: nothing fits anywhere.
    const league: AutopickLeague = {
      ...ONE_QB,
      rosterSlots: { ...ONE_QB.rosterSlots, BENCH: 0, FLEX: 0, K: 0, DST: 0 },
    };
    const ranked = rankingOf(["RB", "WR"]);
    const teamPicks = picks("QB", "RB", "RB", "WR", "WR", "TE");
    expect(
      chooseAutopick(input({ league, ranked, teamPicks, unavailable: new Set([1]) })),
    ).toEqual({ fpid: 2, reason: "fallback" });
  });

  it("falls back to anyone who fits when no rule can be met", () => {
    // Only a TE slot... and no TEs left. Bench is full.
    const league: AutopickLeague = {
      ...ONE_QB,
      rosterSlots: { ...ONE_QB.rosterSlots, BENCH: 0, FLEX: 0, K: 0, DST: 0 },
    };
    const ranked = rankingOf(["RB", "QB"]);
    const teamPicks = picks("QB", "RB", "RB", "WR", "WR");
    expect(chooseAutopick(input({ league, ranked, teamPicks }))).toEqual({
      fpid: 1,
      reason: "fallback",
    });
  });
});

describe("superflex", () => {
  it("knows a superflex or 2-QB league", () => {
    expect(isSuperflexLeague(ONE_QB)).toBe(false);
    expect(isSuperflexLeague(SUPERFLEX_18)).toBe(true);
    expect(
      isSuperflexLeague({
        rosterSlots: { ...ONE_QB.rosterSlots, QB: 2 },
        superflexPositions: [],
      }),
    ).toBe(true);
    // A superflex slot QBs can't fill isn't superflex.
    expect(
      isSuperflexLeague({
        rosterSlots: { ...ONE_QB.rosterSlots, SUPERFLEX: 1 },
        superflexPositions: ["RB", "WR"],
      }),
    ).toBe(false);
  });
});

describe("starter shortage", () => {
  // Drew's 18-team superflex league: rankings put plenty of WRs ahead of
  // the QBs that are left, but most teams still need a second QB.
  const qbStarters = new Set([1, 2, 3, 4]);
  const ranked = [
    ...rankingOf(["QB", "QB", "QB", "QB"]),
    ...Array.from({ length: 20 }, (_, i) => ({ fpid: 100 + i, position: "WR" as Position })),
  ];
  // The 4 QB starters sit behind 20 WRs in this ranking.
  const order = [...ranked.slice(4), ...ranked.slice(0, 4)];
  const needsQb = picks("QB", "RB", "RB", "WR", "WR", "TE", "RB");

  it("takes a QB when the teams ahead could empty the starters", () => {
    const choice = chooseAutopick(
      input({
        league: SUPERFLEX_18,
        ranked: order,
        qbStarters,
        teamPicks: needsQb,
        picksBeforeNextTurn: 10,
        teamsBeforeNextTurn: [needsQb, needsQb, needsQb],
      }),
    );
    // 4 starters left, 3 teams ahead need one: 1 would be left.
    expect(choice).toEqual({ fpid: 1, reason: "shortage" });
  });

  it("waits when enough would be left at its next turn", () => {
    const choice = chooseAutopick(
      input({
        league: SUPERFLEX_18,
        ranked: order,
        qbStarters,
        teamPicks: needsQb,
        picksBeforeNextTurn: 10,
        teamsBeforeNextTurn: [needsQb, needsQb],
      }),
    );
    expect(choice?.reason).toBe("rank");
  });

  it("caps the teams ahead at the picks in between", () => {
    const base = {
      league: SUPERFLEX_18,
      ranked: order,
      qbStarters,
      teamPicks: needsQb,
      teamsBeforeNextTurn: [needsQb, needsQb, needsQb, needsQb],
    };
    // Back-to-back picks at the turn: nobody picks in between.
    expect(isShort("QB", input({ ...base, picksBeforeNextTurn: 0 }))).toBe(false);
    expect(isShort("QB", input({ ...base, picksBeforeNextTurn: 3 }))).toBe(true);
  });

  it("doesn't count teams whose QB spots are full", () => {
    const fullQb = picks("QB", "QB", "RB", "RB", "WR", "WR", "TE");
    expect(
      isShort(
        "QB",
        input({
          league: SUPERFLEX_18,
          ranked: order,
          qbStarters,
          picksBeforeNextTurn: 10,
          teamsBeforeNextTurn: [fullQb, fullQb, fullQb],
        }),
      ),
    ).toBe(false);
  });

  it("counts depth-chart starters for QB, top teams x slots for others", () => {
    const i = input({
      league: ONE_QB,
      ranked: order,
      qbStarters,
      drafted: new Set([1, 100]),
    });
    expect(startersLeft("QB", i)).toBe(3);
    // 12 teams x 2 WR slots = top 24 WRs; 20 exist, 1 drafted.
    expect(startersLeft("WR", i)).toBe(19);
    // No depth chart: the top 32 QBs by rank stand in.
    expect(startersLeft("QB", { ...i, qbStarters: null })).toBe(3);
  });

  it("goes to the position with fewer starters left first", () => {
    const league: AutopickLeague = { ...ONE_QB, teamCount: 2 };
    // 2 teams x 1 TE = top 2 TEs; 2 teams x 2 RB = top 4 RBs.
    const ranked2 = rankingOf(["WR", "WR", "WR", "RB", "RB", "RB", "RB", "TE", "TE"]);
    const base = {
      league,
      ranked: ranked2,
      picksBeforeNextTurn: 2,
      teamsBeforeNextTurn: [picks()],
    };
    // RB: 2 left, 1 after the team ahead (short). TE: 1 left, 0 after
    // (short). TE has fewer left, so it goes first.
    expect(chooseAutopick(input({ ...base, drafted: new Set([4, 5, 8]) }))).toEqual({
      fpid: 9,
      reason: "shortage",
    });
    // Both at 2 left: slot order breaks the tie (RB before TE).
    expect(chooseAutopick(input({ ...base, drafted: new Set([4, 5]) }))).toEqual({
      fpid: 6,
      reason: "shortage",
    });
  });

  it("lets the ranking decide once a position's starters are gone", () => {
    const league: AutopickLeague = { ...ONE_QB, teamCount: 2 };
    // 2 teams x 1 TE: both starter TEs drafted, a backup TE ranked last.
    const ranked2 = withDepth(rankingOf(["TE", "TE", "WR", "TE"]));
    const choice = chooseAutopick(
      input({
        league,
        ranked: ranked2,
        drafted: new Set([1, 2]),
        picksBeforeNextTurn: 2,
        teamsBeforeNextTurn: [picks()],
      }),
    );
    expect(choice).toEqual({ fpid: 3, reason: "rank" });
  });

  it("takes a starting QB, not a backup ranked above the starters", () => {
    // fpid 50 is a backup QB ranked first; the depth-chart starters follow.
    const ranked2 = [{ fpid: 50, position: "QB" as Position }, ...order];
    const choice = chooseAutopick(
      input({
        league: SUPERFLEX_18,
        ranked: ranked2,
        qbStarters,
        teamPicks: needsQb,
        picksBeforeNextTurn: 10,
        teamsBeforeNextTurn: [needsQb, needsQb, needsQb],
      }),
    );
    expect(choice).toEqual({ fpid: 1, reason: "shortage" });
  });

  it("counts the team's avoid tags as starters still on the board", () => {
    const base = {
      league: SUPERFLEX_18,
      ranked: order,
      qbStarters,
      teamPicks: needsQb,
      picksBeforeNextTurn: 10,
      teamsBeforeNextTurn: [needsQb, needsQb],
    };
    // 4 starters, 2 teams ahead: 2 left, not short - avoiding one doesn't
    // make it short. Can't play does.
    expect(isShort("QB", input({ ...base, avoid: new Set([1]) }))).toBe(false);
    expect(isShort("QB", input({ ...base, unavailable: new Set([1]) }))).toBe(true);
  });

  it("is skipped for K and DST", () => {
    const ranked2 = rankingOf(["RB", "K"]);
    const choice = chooseAutopick(
      input({
        ranked: ranked2,
        picksBeforeNextTurn: 20,
        teamsBeforeNextTurn: Array.from({ length: 11 }, () => picks()),
      }),
    );
    expect(choice?.fpid).toBe(1);
  });
});
