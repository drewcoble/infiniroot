import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { POSITIONS } from "../../positions";
import {
  filterRelevantPlayers,
  pointsForScoringConfig,
  type ScoringConfig,
} from "../../../../shared/relevantPlayers";
import { loadDraftRoomAdp } from "./roomPlayers";

/**
 * The draft room's player data (story 456): one stored document of
 * draft-relevant players in place of the whole projections, rankings and
 * players tables, plus small indexed reads for custom players and for picks
 * outside that set.
 */

const WEEK = "0";
const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;
type Position = (typeof POSITIONS)[number];

interface SeedPlayer {
  fpid: number;
  position: Position;
  points?: number;
  adp?: number | [number, number, number];
  yearsExp?: number;
  stats?: Record<string, number>;
  week?: string;
}

function adpTriple(adp: SeedPlayer["adp"]) {
  if (adp === undefined) return undefined;
  return Array.isArray(adp) ? adp : [adp, adp, adp];
}

async function seed(t: T, players: SeedPlayer[]) {
  await t.run(async (ctx) => {
    for (const p of players) {
      const name = `Player ${p.fpid}`;
      const week = p.week ?? WEEK;
      await ctx.db.insert("players", {
        fpid: p.fpid,
        name,
        position: p.position,
        team: "KC",
        ...(p.yearsExp !== undefined ? { yearsExp: p.yearsExp } : {}),
        updatedAt: 0,
      });
      const points = p.points ?? 100;
      await ctx.db.insert("projections", {
        fpid: p.fpid,
        season: "2027",
        week,
        position: p.position,
        name,
        team: "KC",
        pointsStd: points,
        pointsHalf: points + 10,
        pointsPpr: points + 20,
        stats: p.stats ?? { rec: 50, pass_td: 0, rush_yd: 400, rec_yd: 600 },
        fetchedAt: 0,
      });
      const adp = adpTriple(p.adp);
      if (adp) {
        await ctx.db.insert("rankings", {
          fpid: p.fpid,
          season: "2027",
          week,
          position: p.position,
          adpStd: adp[0]!,
          adpHalf: adp[1]!,
          adpPpr: adp[2]!,
          fetchedAt: 0,
        });
      }
    }
  });
}

async function storedSet(t: T) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("draftRoomPlayerSets")
      .withIndex("by_week", (q) => q.eq("week", WEEK))
      .unique(),
  );
}

describe("draft room player set", () => {
  it("keeps only players some league's relevance filter could show", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "RB", adp: 10 },
      // Under the ceiling in PPR only.
      { fpid: 2, position: "WR", adp: [400, 380, 300] },
      // Past the ceiling in every format, and no ADP at all.
      { fpid: 3, position: "WR", adp: 360 },
      { fpid: 4, position: "TE" },
      // DST always; K only when it projects above 0.
      { fpid: 90001, position: "DST", adp: 999 },
      { fpid: 5, position: "K", points: 120, adp: 999 },
      { fpid: 6, position: "K", points: -20, adp: 999, stats: {} },
      // Another week, and a custom player: neither belongs in this set.
      { fpid: 7, position: "QB", adp: 5, week: "3" },
      { fpid: -100, position: "QB", points: 0, stats: {} },
    ]);

    const result = await t.query(api.infinidraft.draft.roomPlayers.getDraftRoomPlayers, {
      week: WEEK,
    });
    expect(result.players.map((p) => p.fpid)).toEqual([1, 2, 5, 90001]);
    expect(result.adp.map((a) => a.fpid)).toEqual([1, 2]);
  });

  it("carries only the bonus stats and the rookie flag", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "TE", adp: 10, yearsExp: 0, stats: { rec: 80, rec_yd: 900 } },
      { fpid: 2, position: "QB", adp: 20, yearsExp: 3, stats: { pass_td: 30, pass_yd: 4000 } },
    ]);
    const { players } = await t.query(
      api.infinidraft.draft.roomPlayers.getDraftRoomPlayers,
      { week: WEEK },
    );
    expect(players).toEqual([
      {
        fpid: 1,
        name: "Player 1",
        team: "KC",
        position: "TE",
        pointsStd: 100,
        pointsHalf: 110,
        pointsPpr: 120,
        stats: { rec: 80 },
        isRookie: true,
      },
      {
        fpid: 2,
        name: "Player 2",
        team: "KC",
        position: "QB",
        pointsStd: 100,
        pointsHalf: 110,
        pointsPpr: 120,
        stats: { pass_td: 30 },
        isRookie: false,
      },
    ]);
  });

  it("serves the stored document once refreshed, and computes it live before", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "RB", adp: 10 },
      { fpid: 2, position: "WR", adp: 20 },
    ]);
    const live = await t.query(api.infinidraft.draft.roomPlayers.getDraftRoomPlayers, {
      week: WEEK,
    });
    expect(await storedSet(t)).toBeNull();

    const refreshed = await t.mutation(
      internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers,
      { week: WEEK },
    );
    expect(refreshed).toEqual({ written: true, players: 2, adp: 2 });
    const stored = await t.query(api.infinidraft.draft.roomPlayers.getDraftRoomPlayers, {
      week: WEEK,
    });
    expect(stored).toEqual(live);

    // Reading the stored set is one document, not the tables behind it.
    const metrics = await t.run(async (ctx) => {
      await ctx.db
        .query("draftRoomPlayerSets")
        .withIndex("by_week", (q) => q.eq("week", WEEK))
        .unique();
      return await ctx.meta.getTransactionMetrics();
    });
    expect(metrics.documentsRead.used).toBe(1);
  });

  it("writes nothing when a refresh finds no change, and rewrites on a change", async () => {
    const t = newTest();
    await seed(t, [{ fpid: 1, position: "RB", adp: 10 }]);
    await t.mutation(internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers, {
      week: WEEK,
    });
    const first = await storedSet(t);

    const again = await t.mutation(
      internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers,
      { week: WEEK },
    );
    expect(again.written).toBe(false);
    expect((await storedSet(t))!.computedAt).toBe(first!.computedAt);

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("projections")
        .withIndex("by_position_week_fpid", (q) =>
          q.eq("position", "RB").eq("week", WEEK).eq("fpid", 1),
        )
        .unique();
      await ctx.db.patch(row!._id, { pointsPpr: 250 });
    });
    const changed = await t.mutation(
      internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers,
      { week: WEEK },
    );
    expect(changed.written).toBe(true);
    const stored = await storedSet(t);
    expect(stored!._id).toBe(first!._id);
    expect(stored!.players[0]!.pointsPpr).toBe(250);
  });

  it("reads custom players on their own", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "RB", adp: 10 },
      { fpid: -100, position: "QB", points: 0, stats: {} },
      { fpid: -101, position: "K", points: 0, stats: {} },
    ]);
    const custom = await t.query(
      api.infinidraft.draft.roomPlayers.getCustomDraftPlayers,
      { week: WEEK },
    );
    expect(custom.map((p) => [p.fpid, p.position, p.isRookie])).toEqual([
      [-100, "QB", false],
      [-101, "K", false],
    ]);
  });

  it("looks up picks outside the set by fpid", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "RB", adp: 10 },
      { fpid: 2, position: "WR", adp: 500, yearsExp: 0 },
      { fpid: 3, position: "RB", adp: 500 },
    ]);
    const found = await t.query(
      api.infinidraft.draft.roomPlayers.getDraftRoomPlayersByFpids,
      {
        week: WEEK,
        players: [
          { fpid: 2, position: "WR" },
          { fpid: 2, position: "WR" },
          // Stored under RB, but the pick says WR (a platform position).
          { fpid: 3, position: "WR" },
          // No projection at all.
          { fpid: 99, position: "QB" },
        ],
      },
    );
    expect(found.map((p) => [p.fpid, p.position, p.isRookie])).toEqual([
      [2, "WR", true],
      [3, "RB", false],
    ]);
  });

  it("feeds the board's tiers the same ADP before and after a refresh", async () => {
    const t = newTest();
    await seed(t, [
      { fpid: 1, position: "RB", adp: 10 },
      { fpid: 2, position: "WR", adp: 360 },
    ]);
    const before = await t.run(async (ctx) => loadDraftRoomAdp(ctx, WEEK));
    await t.mutation(internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers, {
      week: WEEK,
    });
    const after = await t.run(async (ctx) => loadDraftRoomAdp(ctx, WEEK));
    expect(after).toEqual(before);
    expect(after.map((a) => a.fpid)).toEqual([1]);
  });
});

// A pool shaped like a preseason Sleeper pull: a few hundred players at each
// skill position with a long ADP tail, 32 DSTs, a few dozen kickers, and a
// realistic stats blob on every projection.
function preseasonPool(): SeedPlayer[] {
  const counts: Record<Position, number> = { QB: 110, RB: 210, WR: 320, TE: 180, DST: 32, K: 45 };
  const players: SeedPlayer[] = [];
  let fpid = 1000;
  for (const position of POSITIONS) {
    for (let i = 0; i < counts[position]; i += 1) {
      fpid += 1;
      const stats: Record<string, number> = {};
      for (let s = 0; s < 24; s += 1) stats[`stat_${s}`] = (i * 7 + s) % 97;
      stats.rec = (i * 3) % 90;
      stats.pass_td = position === "QB" ? (i * 5) % 35 : 0;
      players.push({
        fpid: position === "DST" ? 90000 + i : fpid,
        position,
        points: position === "K" && i % 5 === 0 ? 0 : 300 - i,
        // ADP rises through the position; the deep half has none worth keeping.
        adp: position === "DST" || position === "K" ? 999 : [i * 4 + 3, i * 4 + 1, i * 4],
        yearsExp: i % 8 === 0 ? 0 : 3,
        stats,
      });
    }
  }
  return players;
}

describe("draft room player set against the full tables", () => {
  const configs: ScoringConfig[] = [
    { scoring: "STD", teScoring: "NONE", sixPointPassTds: false },
    { scoring: "HALF", teScoring: "HALF", sixPointPassTds: false },
    { scoring: "PPR", teScoring: "FULL", sixPointPassTds: true },
  ];
  const leagues: Position[][] = [
    [...POSITIONS],
    ["QB", "RB", "WR", "TE"],
  ];

  it("shows every league the same players and points the full lists did", async () => {
    const t = newTest();
    await seed(t, preseasonPool());
    await t.mutation(internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers, {
      week: WEEK,
    });
    const set = await t.query(api.infinidraft.draft.roomPlayers.getDraftRoomPlayers, {
      week: WEEK,
    });
    const full = await t.run(async (ctx) => {
      const projections: Doc<"projections">[] = [];
      const rankings: Doc<"rankings">[] = [];
      for (const position of POSITIONS) {
        projections.push(
          ...(await ctx.db
            .query("projections")
            .withIndex("by_position_week_fpid", (q) =>
              q.eq("position", position).eq("week", WEEK),
            )
            .collect()),
        );
        rankings.push(
          ...(await ctx.db
            .query("rankings")
            .withIndex("by_position_week_fpid", (q) =>
              q.eq("position", position).eq("week", WEEK),
            )
            .collect()),
        );
      }
      return { projections, rankings };
    });
    const fullAdp = new Map(full.rankings.map((row) => [row.fpid, row]));
    const setAdp = new Map(set.adp.map((row) => [row.fpid, row]));

    for (const config of configs) {
      for (const active of leagues) {
        const shown = (
          rows: { fpid: number; position: Position; pointsStd: number; pointsHalf: number; pointsPpr: number; stats: Record<string, number> }[],
          adp: typeof fullAdp | typeof setAdp,
        ) =>
          filterRelevantPlayers(rows, active, config.scoring, adp, (row) =>
            pointsForScoringConfig(row, config),
          )
            .map((row) => [row.fpid, pointsForScoringConfig(row, config)])
            // The stored set is in fpid order; the client puts it back in
            // the full list's position order (useDraftRoomPlayers).
            .sort((a, b) => a[0]! - b[0]!);
        expect(shown(set.players, setAdp)).toEqual(shown(full.projections, fullAdp));
      }
    }
  });

  it("reads one document on page load instead of every row (story 456 numbers)", async () => {
    const t = convexTest(schema, modules);
    const pool = preseasonPool();
    await seed(t, pool);
    await t.mutation(internal.infinidraft.draft.roomPlayers.refreshDraftRoomPlayers, {
      week: WEEK,
    });

    // What a draft tab used to read: getAllProjections, getAllRankings and
    // getRookieFpids (every players row).
    const before = await t.run(async (ctx) => {
      for (const position of POSITIONS) {
        for (const table of ["projections", "rankings"] as const) {
          await ctx.db
            .query(table)
            .withIndex("by_position_week_fpid", (q) =>
              q.eq("position", position).eq("week", WEEK),
            )
            .collect();
        }
      }
      await ctx.db.query("players").collect();
      return await ctx.meta.getTransactionMetrics();
    });
    // What it reads now: the stored set and the (empty) custom-player
    // ranges; the by-fpid lookup is skipped with no out-of-set picks.
    const after = await t.run(async (ctx) => {
      await ctx.db
        .query("draftRoomPlayerSets")
        .withIndex("by_week", (q) => q.eq("week", WEEK))
        .unique();
      for (const position of POSITIONS) {
        await ctx.db
          .query("projections")
          .withIndex("by_position_week_fpid", (q) =>
            q.eq("position", position).eq("week", WEEK).lt("fpid", 0),
          )
          .collect();
      }
      return await ctx.meta.getTransactionMetrics();
    });

    console.log(
      `story 456 page-load reads on a ${pool.length}-player fixture: ` +
        `before ${before.documentsRead.used} docs / ${before.bytesRead.used} bytes, ` +
        `after ${after.documentsRead.used} docs / ${after.bytesRead.used} bytes`,
    );
    expect(before.documentsRead.used).toBe(pool.length * 3);
    expect(after.documentsRead.used).toBe(1);
    expect(after.bytesRead.used).toBeLessThan(before.bytesRead.used / 5);
  });
});
