import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 569: an auction win over the team's max bid, or onto a full
 * roster, waits for the host to confirm it. resolvePick refuses with a
 * coded error the app turns into a warning, and records the win once it
 * comes back with overrideWarnings.
 */

// 4 spots per team, $200 budget: max bid starts at $197.
const ROSTER = { QB: 1, RB: 1, WR: 0, TE: 0, DST: 0, K: 0, FLEX: 0, SUPERFLEX: 0, BENCH: 2 };

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", { ownerId: userId, name: "Auction", createdAt: 0 });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 2,
      draftType: "auction",
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      createdAt: 0,
    });
    const team = (name: string, order: number, salaryCapOverride?: number) =>
      ctx.db.insert("seasonTeams", {
        seasonId,
        name,
        isSelf: order === 0,
        order,
        createdAt: 0,
        ...(salaryCapOverride !== undefined ? { salaryCapOverride } : {}),
      });
    const a = await team("Alpha", 0);
    const b = await team("Bravo", 1, 50);
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "pre_draft",
      createdAt: 0,
    });
    for (let fpid = 1; fpid <= 12; fpid++) {
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position: fpid % 2 === 0 ? "QB" : "RB",
        team: "KC",
        updatedAt: 0,
      });
    }
    return { userId, seasonId, draftId, a, b };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  let nextFpid = 1;
  // Nominates the next player and tries to record the win.
  const win = async (
    teamId: Id<"seasonTeams">,
    price: number,
    overrideWarnings?: boolean,
  ) => {
    const fpid = nextFpid++;
    await owner.mutation(api.infinidraft.draft.picks.nominate, { seasonId: ids.seasonId, fpid });
    return await owner.mutation(api.infinidraft.draft.picks.resolvePick, {
      seasonId: ids.seasonId,
      fpid,
      teamId,
      price,
      ...(overrideWarnings !== undefined ? { overrideWarnings } : {}),
    });
  };
  const picks = () =>
    t.run((ctx) =>
      ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) => q.eq("draftId", ids.draftId))
        .collect(),
    );
  const nomination = () =>
    t.run((ctx) =>
      ctx.db
        .query("draftNominations")
        .withIndex("by_draft", (q) => q.eq("draftId", ids.draftId))
        .first(),
    );
  // Records the player already on the block.
  const resolveBlock = async (teamId: Id<"seasonTeams">, price: number, overrideWarnings?: boolean) => {
    const block = (await nomination())!;
    return await owner.mutation(api.infinidraft.draft.picks.resolvePick, {
      seasonId: ids.seasonId,
      fpid: block.fpid,
      teamId,
      price,
      ...(overrideWarnings !== undefined ? { overrideWarnings } : {}),
    });
  };
  return { t, owner, ...ids, win, picks, nomination, resolveBlock };
}

async function warningOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ConvexError);
    const data = (err as ConvexError<{ code: string; message: string; warnings: string[] }>).data;
    expect(data.code).toBe("auctionWinWarning");
    return data;
  }
  throw new Error("Expected a warning, but the win was recorded.");
}

describe("auction win warnings", () => {
  it("records a win at the max bid with no warning", async () => {
    const s = await setup();
    await s.win(s.a, 197);
    expect((await s.picks()).map((p) => p.price)).toEqual([197]);
  });

  it("warns before a win over the max bid and records nothing", async () => {
    const s = await setup();
    await s.win(s.a, 60);
    // $140 left, 3 open spots: max bid $138.
    const data = await warningOf(s.win(s.a, 139));
    expect(data.warnings).toEqual([
      "Alpha's max bid is $138. At $139, it couldn't fill its other 2 open spots at $1 each.",
    ]);
    expect(await s.picks()).toHaveLength(1);
    expect(await s.nomination()).not.toBeNull();
  });

  it("says how far over the budget a win goes", async () => {
    const s = await setup();
    await s.win(s.a, 69);
    // $131 left, 3 open spots: max bid $129.
    const data = await warningOf(s.win(s.a, 150));
    expect(data.warnings).toEqual([
      "Alpha's max bid is $129. It has $131 left, so $150 would put it $19 over its budget.",
    ]);
    // A page still on the old app shows only the message.
    expect(data.message).toBe(
      "Alpha's max bid is $129. It has $131 left, so $150 would put it $19 over its budget. Reload the page to record it anyway.",
    );
  });

  it("counts a priced keeper's spot and price", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
      seasonId: s.seasonId,
      teamId: s.a,
      fpid: 12,
      price: 100,
    });
    // $100 left, 3 open spots: max bid $98.
    const data = await warningOf(s.win(s.a, 99));
    expect(data.warnings).toEqual([
      "Alpha's max bid is $98. At $99, it couldn't fill its other 2 open spots at $1 each.",
    ]);
    await s.resolveBlock(s.a, 98);
    // $2 left, 2 open spots: max bid $1, and 1 other spot.
    expect(await warningOf(s.win(s.a, 2))).toMatchObject({
      warnings: ["Alpha's max bid is $1. At $2, it couldn't fill its other 1 open spot at $1 each."],
    });
  });

  it("shows a max bid below $0 as $0", async () => {
    const s = await setup();
    // Bravo's own budget is $50. $49 leaves $1 for 3 open spots.
    await warningOf(s.win(s.b, 49));
    await s.resolveBlock(s.b, 49, true);
    let data = await warningOf(s.win(s.b, 1));
    expect(data.warnings).toEqual([
      "Bravo's max bid is $0. At $1, it couldn't fill its other 2 open spots at $1 each.",
    ]);
    await s.resolveBlock(s.b, 1, true);
    data = await warningOf(s.win(s.b, 5));
    expect(data.warnings).toEqual([
      "Bravo's max bid is $0. It has no money left, so $5 would put it $5 over its budget.",
    ]);
  });

  it("uses the team's own budget", async () => {
    const s = await setup();
    const data = await warningOf(s.win(s.b, 48));
    expect(data.warnings).toEqual([
      "Bravo's max bid is $47. At $48, it couldn't fill its other 3 open spots at $1 each.",
    ]);
  });

  it("warns before a win for a team with a full roster", async () => {
    const s = await setup();
    for (let i = 0; i < 4; i++) await s.win(s.a, 10);
    const data = await warningOf(s.win(s.a, 15));
    expect(data.warnings).toEqual(["Alpha's roster is full, with 4 of 4 spots filled."]);
    expect(await s.picks()).toHaveLength(4);
  });

  it("records the win once the host overrides the warning", async () => {
    const s = await setup();
    for (let i = 0; i < 4; i++) await s.win(s.a, 10);
    await expect(s.win(s.a, 15)).rejects.toThrow();
    await s.resolveBlock(s.a, 15, true);
    expect(await s.picks()).toHaveLength(5);
    expect(await s.nomination()).toBeNull();

    await warningOf(s.win(s.b, 60));
    await s.resolveBlock(s.b, 60, true);
    expect((await s.picks()).at(-1)?.price).toBe(60);
  });

  it("checks the team belongs to this draft", async () => {
    const s = await setup();
    const stranger = await s.t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", { ownerId: s.userId, name: "Other", createdAt: 0 });
      const seasonId = await ctx.db.insert("seasons", {
        leagueId,
        year: "2027",
        teamCount: 1,
        salaryCap: 200,
        scoring: "PPR",
        rosterSlots: ROSTER,
        flexPositions: [],
        superflexPositions: [],
        createdAt: 0,
      });
      return await ctx.db.insert("seasonTeams", { seasonId, name: "Other", isSelf: false, order: 0, createdAt: 0 });
    });
    await expect(s.win(stranger, 5, true)).rejects.toThrow("Team not found in this draft.");
  });
});
