import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "./schema";
import { modules } from "./test.setup";
import { api } from "./_generated/api";
import type { RosterSlotCounts } from "./lib/rosterSlots";

/**
 * Story 565: in a league that starts two QBs, values count a third QB per
 * team, up to the NFL's 32 starters. Before, every QB past two per team
 * was worth $1 (QB21 and down in a 10-team superflex league).
 */

const SUPERFLEX: RosterSlotCounts = { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DST: 1, FLEX: 1, SUPERFLEX: 1, BENCH: 6 };
const ONE_QB: RosterSlotCounts = { ...SUPERFLEX, SUPERFLEX: 0 };
const TWO_QB: RosterSlotCounts = { ...SUPERFLEX, QB: 2, SUPERFLEX: 0 };

// Points fall steadily down each position, so every rank is distinct.
const POOL: Record<string, { count: number; top: number; step: number }> = {
  QB: { count: 60, top: 420, step: 5 },
  RB: { count: 100, top: 330, step: 2.6 },
  WR: { count: 120, top: 340, step: 2.2 },
  TE: { count: 50, top: 260, step: 4 },
  K: { count: 32, top: 160, step: 1.5 },
  DST: { count: 32, top: 150, step: 1.5 },
};

async function values(
  rosterSlots: RosterSlotCounts,
  teamCount: number,
  keptQbs = 0,
): Promise<Map<string, number>> {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", { ownerId: userId, name: "Values", createdAt: 0 });
    const superflex = rosterSlots.SUPERFLEX > 0;
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount,
      draftType: "auction",
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots,
      flexPositions: ["RB", "WR", "TE"],
      superflexPositions: superflex ? ["QB", "RB", "WR", "TE"] : [],
      createdAt: 0,
    });
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "pre_draft",
      createdAt: 0,
    });
    // Every team's $200 counts toward the money in the room.
    const teamIds = [];
    for (let i = 0; i < teamCount; i++) {
      teamIds.push(
        await ctx.db.insert("seasonTeams", { seasonId, name: `Team ${i + 1}`, isSelf: i === 0, order: i, createdAt: 0 }),
      );
    }
    const teamId = teamIds[0]!;
    let fpid = 1;
    for (const [position, { count, top, step }] of Object.entries(POOL)) {
      for (let i = 0; i < count; i++) {
        const points = top - i * step;
        const id = fpid++;
        await ctx.db.insert("projections", {
          fpid: id,
          season: "2027",
          week: "0",
          position: position as "QB",
          name: `${position}${i + 1}`,
          team: "KC",
          pointsStd: points,
          pointsHalf: points,
          pointsPpr: points,
          stats: {},
          fetchedAt: 0,
        });
        if (position === "QB" && i < keptQbs) {
          await ctx.db.insert("draftPicks", {
            draftId,
            sequence: i + 1,
            fpid: id,
            position: "QB",
            teamId,
            price: 40,
            isKeeper: true,
            createdAt: 0,
          });
        }
      }
    }
    return { userId, seasonId };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  const result = await owner.query(api.draftValues.getDraftValues, {
    seasonId: ids.seasonId,
    week: "0",
    scoringConfig: { scoring: "PPR", teScoring: "NONE", sixPointPassTds: false },
  });
  return new Map(result.values.map((row) => [row.name, row.dollarValue]));
}

const worthMore = (value: number | undefined) => (value ?? 0) > 1.001;

describe("superflex QB values", () => {
  it("values QBs past two per team in a 10-team superflex league", async () => {
    const v = await values(SUPERFLEX, 10);
    // 10 QB spots + 10 superflex spots + a third QB each.
    for (const rank of [21, 24, 30]) expect(worthMore(v.get(`QB${rank}`))).toBe(true);
    expect(v.get("QB31")).toBeCloseTo(1);
  });

  it("stops at the NFL's 32 starting QBs in a 12-team league", async () => {
    const v = await values(SUPERFLEX, 12);
    expect(worthMore(v.get("QB32"))).toBe(true);
    expect(v.get("QB33")).toBeCloseTo(1);
  });

  it("adds nothing when the starting spots already pass 32 (18 teams)", async () => {
    const v = await values(SUPERFLEX, 18);
    expect(worthMore(v.get("QB36"))).toBe(true);
    expect(v.get("QB37")).toBeCloseTo(1);
  });

  it("counts kept QBs toward the 32", async () => {
    const v = await values(SUPERFLEX, 12, 2);
    // QB1 and QB2 are kept, so QB3..QB32 are the 30 starters left.
    expect(worthMore(v.get("QB32"))).toBe(true);
    expect(v.get("QB33")).toBeCloseTo(1);
  });

  it("does the same for a 2-QB league", async () => {
    const v = await values(TWO_QB, 10);
    expect(worthMore(v.get("QB30"))).toBe(true);
    expect(v.get("QB31")).toBeCloseTo(1);
  });

  it("leaves a 1-QB league alone", async () => {
    const v = await values(ONE_QB, 12);
    expect(worthMore(v.get("QB12"))).toBe(true);
    expect(v.get("QB13")).toBeCloseTo(1);
  });
});
