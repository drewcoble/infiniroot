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
    otherTeams: [],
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

  it("counts depth-chart starters for QB, real NFL starters for others", () => {
    const i = input({
      league: ONE_QB,
      ranked: order,
      qbStarters,
      drafted: new Set([1, 100]),
    });
    expect(startersLeft("QB", i)).toBe(3);
    // 20 WRs exist, all inside the NFL's 64 starters; 1 drafted.
    expect(startersLeft("WR", i)).toBe(19);
    // No depth chart: the top 32 QBs by rank stand in.
    expect(startersLeft("QB", { ...i, qbStarters: null })).toBe(3);
  });

  it("counts the NFL's starters, or more in a big league (story 528)", () => {
    // 40 of each position ranked.
    const deep = withDepth([]);
    const small = input({ league: { ...ONE_QB, teamCount: 2 }, ranked: deep });
    // A small league still counts the NFL's 32 RBs and TEs (and up to 64
    // WRs), not its own 4 RB and 2 TE slots.
    expect(startersLeft("RB", small)).toBe(32);
    expect(startersLeft("TE", small)).toBe(32);
    expect(startersLeft("WR", small)).toBe(40);
    const big = input({ league: { ...ONE_QB, teamCount: 18 }, ranked: deep });
    // 18 teams: RB counts 18 x (2 + 1) = 54 (all 40 ranked), TE 18 x 2 = 36.
    expect(startersLeft("RB", big)).toBe(40);
    expect(startersLeft("TE", big)).toBe(36);
    expect(startersLeft("QB", { ...big, qbStarters: null })).toBe(32);
  });

  it("goes to the position with fewer starters left first", () => {
    const league: AutopickLeague = { ...ONE_QB, teamCount: 2 };
    // Only 4 RBs and 2 TEs are ranked at all, so every one counts.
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
    // All 32 starter-level TEs drafted; a WR, then a backup TE (the 33rd).
    const tes = Array.from({ length: 32 }, () => "TE" as Position);
    const ranked2 = withDepth(rankingOf([...tes, "WR", "TE"]));
    const choice = chooseAutopick(
      input({
        league,
        ranked: ranked2,
        drafted: new Set(Array.from({ length: 32 }, (_, i) => i + 1)),
        picksBeforeNextTurn: 2,
        teamsBeforeNextTurn: [picks()],
      }),
    );
    expect(choice).toEqual({ fpid: 33, reason: "rank" });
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

describe("full autopick drafts (story 528)", () => {
  // A ranking shaped like real ADP: TEs and QBs at roughly their usual
  // overall ranks, RBs and WRs alternating around them, K and DST late.
  // "late" spaces superflex QBs the way real superflex ranks do: ten in
  // the first three rounds, then one every five picks, then every eight
  // (QB24 around pick 100, as in the Purdue Palz league on dev).
  function adpRanking(
    superflex: boolean,
    qbShape: "even" | "late" = "even",
  ): Array<{ fpid: number; position: Position }> {
    const te = [
      17, 20, 38, 48, 58, 66, 78, 88, 98, 108, 118, 128, 138, 146, 154, 162, 170, 178, 186, 194,
      202, 210, 218, 226, 234, 242, 250, 258, 266, 274, 282, 290, 298, 306, 314, 322, 330, 338,
      346, 354, 362, 370,
    ];
    const qb = superflex
      ? qbShape === "late"
        ? [
            ...Array.from({ length: 10 }, (_, i) => 1 + i * 3),
            ...Array.from({ length: 14 }, (_, i) => 35 + i * 5),
            ...Array.from({ length: 21 }, (_, i) => 110 + i * 8),
          ]
        : Array.from({ length: 45 }, (_, i) => Math.round(1 + i * 2.9 + (i % 3)))
      : [
          22, 26, 34, 44, 56, 64, 72, 82, 90, 97, 104, 112, 120, 130, 140, 150, 160, 172, 184,
          196, 206, 216, 228, 236, 246, 256, 268, 276, 284, 292, 300, 308,
        ];
    const fixed = new Map<number, Position>();
    for (const [ranks, position] of [
      [qb, "QB"],
      [te, "TE"],
    ] as const) {
      for (let rank of ranks) {
        while (fixed.has(rank)) rank++;
        fixed.set(rank, position);
      }
    }
    let flip = 0;
    return Array.from({ length: 420 }, (_, i) => {
      const rank = i + 1;
      const position: Position =
        fixed.get(rank) ??
        (rank > 200 && rank % 6 === 0
          ? "K"
          : rank > 200 && rank % 6 === 1
            ? "DST"
            : flip++ % 2
              ? "WR"
              : "RB");
      return { fpid: rank, position };
    });
  }

  // Every team on autopick, start to finish. Returns each team's picks in
  // order and every pick's reason.
  function draft(
    league: AutopickLeague,
    mode: "snake" | "linear",
    qbShape: "even" | "late" = "even",
  ) {
    const superflex = isSuperflexLeague(league);
    const ranked = adpRanking(superflex, qbShape);
    const positionByFpid = new Map(ranked.map((p) => [p.fpid, p.position] as const));
    const qbStarters = new Set(
      ranked.filter((p) => p.position === "QB").slice(0, 32).map((p) => p.fpid),
    );
    const s = league.rosterSlots;
    const rounds = s.QB + s.RB + s.WR + s.TE + s.DST + s.K + s.FLEX + s.SUPERFLEX + s.BENCH;
    const teams = league.teamCount;
    const order: number[] = [];
    for (let round = 0; round < rounds; round++) {
      for (let i = 0; i < teams; i++) {
        order.push(mode === "linear" || round % 2 === 0 ? i : teams - 1 - i);
      }
    }
    const rosters: AutopickRosterPick[][] = Array.from({ length: teams }, () => []);
    const positionsByTeam: Position[][] = Array.from({ length: teams }, () => []);
    const reasons: Array<{ position: Position; reason: string }> = [];
    const fpids: number[] = [];
    // Third starting QBs taken while another team still lacked a second
    // (story 561).
    const thirdQbConflicts: number[] = [];
    const drafted = new Set<number>();
    order.forEach((team, i) => {
      const next = order.indexOf(team, i + 1);
      const between = next < 0 ? [] : order.slice(i + 1, next);
      const others = [...new Set(between)].filter((t) => t !== team);
      const turn: AutopickInput = {
        league,
        ranked,
        drafted,
        unavailable: new Set(),
        avoid: new Set(),
        teamPicks: rosters[team]!,
        queue: [],
        picksLeft: rounds - rosters[team]!.length,
        positionByFpid,
        picksBeforeNextTurn: between.length,
        teamsBeforeNextTurn: others.map((t) => rosters[t]!),
        qbStarters,
        otherTeams: rosters.filter((_, t) => t !== team),
      };
      const choice = chooseAutopick(turn)!;
      const position = positionByFpid.get(choice.fpid)!;
      const qbs = (picks: AutopickRosterPick[]) => picks.filter((p) => p.position === "QB").length;
      if (position === "QB" && qbStarters.has(choice.fpid) && qbs(rosters[team]!) >= 2) {
        const leftAfter = startersLeft("QB", turn) - 1;
        const short = rosters.reduce(
          (sum, r, t) => (t === team ? sum : sum + Math.max(2 - qbs(r), 0)),
          0,
        );
        if (leftAfter < short) thirdQbConflicts.push(i + 1);
      }
      drafted.add(choice.fpid);
      fpids.push(choice.fpid);
      rosters[team]!.push({ position });
      positionsByTeam[team]!.push(position);
      reasons.push({ position, reason: choice.reason });
    });
    return { positionsByTeam, reasons, thirdQbConflicts, fpids };
  }

  for (const teamCount of [8, 10, 12]) {
    for (const mode of ["snake", "linear"] as const) {
      it(`takes no TE in round 1 of a ${teamCount}-team ${mode} draft, and every team gets one`, () => {
        const { positionsByTeam } = draft({ ...ONE_QB, teamCount }, mode);
        expect(positionsByTeam.map((team) => team[0])).not.toContain("TE");
        for (const team of positionsByTeam) expect(team).toContain("TE");
      });
    }
  }

  // Bigger leagues and deeper lineups: a 32-player pool would sit below
  // what these leagues start, and the same chain of reaches would return
  // for RBs (or TEs). No RB, WR or TE shortage picks at all.
  const bigLeagues: Array<[string, AutopickLeague]> = [
    ["14-team", { ...ONE_QB, teamCount: 14 }],
    ["16-team", { ...ONE_QB, teamCount: 16 }],
    ["18-team", { ...ONE_QB, teamCount: 18 }],
    ["20-team", { ...ONE_QB, teamCount: 20 }],
    ["12-team, 3 RB", { ...ONE_QB, rosterSlots: { ...ONE_QB.rosterSlots, RB: 3 } }],
    ["18-team, 2 TE", { ...ONE_QB, teamCount: 18, rosterSlots: { ...ONE_QB.rosterSlots, TE: 2 } }],
    ["18-team superflex", SUPERFLEX_18],
  ];
  for (const [name, league] of bigLeagues) {
    for (const mode of ["snake", "linear"] as const) {
      it(`makes no RB, WR or TE shortage reaches in a ${name} ${mode} draft`, () => {
        const { reasons } = draft(league, mode);
        const reaches = reasons.filter(
          (r) => r.reason === "shortage" && r.position !== "QB",
        );
        expect(reaches).toEqual([]);
      });
    }
  }

  it("still reacts to the QB shortage in an 18-team superflex draft", () => {
    const { positionsByTeam, reasons } = draft(SUPERFLEX_18, "snake");
    expect(reasons.some((r) => r.position === "QB" && r.reason === "shortage")).toBe(true);
    expect(reasons.some((r) => r.position === "TE" && r.reason === "shortage")).toBe(false);
    for (const team of positionsByTeam) {
      expect(team.filter((position) => position === "QB").length).toBeGreaterThanOrEqual(2);
    }
  });

  describe("superflex QB depth (story 561)", () => {
    const SUPERFLEX_12: AutopickLeague = { ...SUPERFLEX_18, teamCount: 12 };

    it("keeps the superflex spot for a second QB", () => {
      // QB, 2 RB, 2 WR, TE and FLEX are filled: only the superflex spot is
      // open. An RB ranked first would take it; a QB does instead.
      const ranked = withDepth(rankingOf(["RB", "QB", "WR"]));
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          teamPicks: picks("QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      expect(choice).toEqual({ fpid: 2, reason: "rank" });
    });

    it("lets a back take the superflex spot in a 1-QB league", () => {
      const ranked = withDepth(rankingOf(["RB", "QB", "WR"]));
      const choice = chooseAutopick(
        input({
          league: { ...SUPERFLEX_12, superflexPositions: ["RB", "WR", "TE"] },
          ranked,
          teamPicks: picks("QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      expect(choice?.fpid).toBe(1);
    });

    it("takes a third starting QB within a round of the best player left", () => {
      // Lineup full (2 QBs), bench open: the QB ranked 5th beats the RB.
      const ranked = withDepth(rankingOf(["RB", "WR", "RB", "WR", "QB"]));
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          teamPicks: picks("QB", "QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      expect(choice).toEqual({ fpid: 5, reason: "thirdQb" });
    });

    it("doesn't reach more than a round for the third QB", () => {
      const positions: Position[] = Array.from({ length: 13 }, (_, i) => (i % 2 ? "WR" : "RB"));
      const ranked = withDepth(rankingOf([...positions, "QB"]));
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          teamPicks: picks("QB", "QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      expect(choice).toEqual({ fpid: 1, reason: "rank" });
    });

    it("counts a team with no QB as needing two", () => {
      // Three starters left: one other team has none, one has one.
      const ranked = [
        { fpid: 1, position: "QB" as const },
        { fpid: 2, position: "RB" as const },
        { fpid: 3, position: "QB" as const },
        { fpid: 4, position: "QB" as const },
        ...Array.from({ length: 60 }, (_, i) => ({ fpid: 10 + i, position: (i % 2 ? "WR" : "RB") as Position })),
      ];
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          qbStarters: new Set([1, 3, 4]),
          teamPicks: picks("QB", "QB", "RB", "RB", "WR", "WR", "TE", "RB"),
          otherTeams: [picks("RB", "WR"), picks("QB", "WR")],
        }),
      );
      expect(choice).toEqual({ fpid: 2, reason: "rank" });
    });

    it("waits past the starters only for a backup QB within a round", () => {
      // No starters left; the best backup QB is ranked 30 picks down.
      const ranked = [
        ...Array.from({ length: 29 }, (_, i) => ({ fpid: i + 1, position: (i % 2 ? "WR" : "RB") as Position })),
        { fpid: 30, position: "QB" as const },
      ];
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          qbStarters: new Set([999]),
          drafted: new Set([999]),
          teamPicks: picks("QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      expect(choice?.fpid).toBe(1);
    });

    it("doesn't hold a superflex spot that QBs can't fill", () => {
      const ranked = withDepth(rankingOf(["RB", "QB", "WR"]));
      const choice = chooseAutopick(
        input({
          league: {
            ...SUPERFLEX_12,
            rosterSlots: { ...SUPERFLEX_12.rosterSlots, QB: 2 },
            superflexPositions: ["RB", "WR", "TE"],
          },
          ranked,
          teamPicks: picks("QB", "RB", "RB", "WR", "WR", "TE", "RB"),
        }),
      );
      // The second QB slot is open, but the ranking's RB can take the
      // superflex spot.
      expect(choice?.fpid).toBe(1);
    });

    it("leaves the last starting QBs for teams still short of a second", () => {
      // Two starters left, two other teams with one QB each.
      const ranked = [
        { fpid: 1, position: "QB" as const },
        { fpid: 2, position: "RB" as const },
        { fpid: 3, position: "QB" as const },
        ...Array.from({ length: 60 }, (_, i) => ({ fpid: 10 + i, position: (i % 2 ? "WR" : "RB") as Position })),
      ];
      const choice = chooseAutopick(
        input({
          league: SUPERFLEX_12,
          ranked,
          qbStarters: new Set([1, 3]),
          teamPicks: picks("QB", "QB", "RB", "RB", "WR", "WR", "TE", "RB"),
          otherTeams: [picks("QB", "RB"), picks("QB", "WR"), picks("QB", "QB")],
        }),
      );
      expect(choice).toEqual({ fpid: 2, reason: "rank" });
    });

    for (const teamCount of [10, 12]) {
      for (const mode of ["snake", "linear"] as const) {
        for (const qbShape of ["even", "late"] as const) {
          it(`gives every team two QBs in a ${teamCount}-team ${mode} superflex draft (${qbShape} QB ranks)`, () => {
            const { positionsByTeam, thirdQbConflicts } = draft(
              { ...SUPERFLEX_18, teamCount },
              mode,
              qbShape,
            );
            for (const team of positionsByTeam) {
              expect(team.filter((p) => p === "QB").length).toBeGreaterThanOrEqual(2);
            }
            expect(thirdQbConflicts).toEqual([]);
          });
        }
      }
    }

    it("gets most 10-team superflex teams a third QB", () => {
      const { positionsByTeam } = draft({ ...SUPERFLEX_18, teamCount: 10 }, "snake", "late");
      const withThree = positionsByTeam.filter((team) => team.filter((p) => p === "QB").length >= 3);
      expect(withThree.length).toBeGreaterThanOrEqual(8);
    });

    for (const mode of ["snake", "linear"] as const) {
      it(`finishes an 18-team ${mode} superflex draft with no third QB taken from a team that's short`, () => {
        const { positionsByTeam, reasons, thirdQbConflicts } = draft(SUPERFLEX_18, mode, "late");
        const rounds = 16;
        expect(reasons).toHaveLength(18 * rounds);
        expect(thirdQbConflicts).toEqual([]);
        expect(reasons.some((r) => r.position === "QB" && r.reason === "shortage")).toBe(true);
        // 32 starters can't cover 36 spots: the last teams start a backup,
        // since teams with two QBs leave the backups alone meanwhile.
        for (const team of positionsByTeam) {
          expect(team.filter((p) => p === "QB").length).toBeGreaterThanOrEqual(2);
        }
      });
    }

    // Every pick of two 1-QB drafts, recorded from the code before story
    // 561: the superflex rules must not change a single one.
    const ONE_QB_PICKS: Record<string, string> = {
      "12-snake": "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,51,50,53,52,55,54,56,57,58,59,60,64,61,62,66,63,72,78,65,82,68,67,70,90,88,98,108,69,97,118,71,104,73,112,128,74,75,76,77,79,80,81,83,84,85,86,87,89,91,92,93,94,95,96,99,100,101,102,103,105,106,107,109,110,111,113,114,115,116,117,119,120,121,122,123,124,125,126,127,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,204,205,211,217,222,223,229,235,240,241,247,252,253,264,270,259,288,294,312,265,318,324,336,271",
      "10-linear": "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,32,31,33,34,35,36,37,38,39,40,42,41,44,43,45,46,47,48,50,49,56,51,52,53,58,54,55,59,64,61,66,78,88,98,72,108,82,90,118,97,57,60,62,63,65,67,68,69,70,71,73,74,75,76,77,79,80,81,83,84,85,86,87,89,91,92,93,94,95,96,99,100,101,102,103,104,105,106,107,109,110,111,112,113,114,115,116,117,119,120,121,122,123,124,125,126,127,128,129,130,204,205,211,217,222,223,229,235,240,241,247,252,264,270,253,288,294,312,259,318",
    };
    it("makes the same picks as before in 1-QB drafts", () => {
      expect(draft({ ...ONE_QB, teamCount: 12 }, "snake").fpids.join(",")).toBe(ONE_QB_PICKS["12-snake"]);
      expect(draft({ ...ONE_QB, teamCount: 10 }, "linear").fpids.join(",")).toBe(ONE_QB_PICKS["10-linear"]);
    });

    it("leaves 1-QB drafts alone", () => {
      for (const teamCount of [10, 12]) {
        const { reasons } = draft({ ...ONE_QB, teamCount }, "snake");
        expect(reasons.some((r) => r.reason === "thirdQb")).toBe(false);
      }
    });
  });
});
