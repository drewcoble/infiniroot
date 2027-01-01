import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 570: with Auto Adjustments on, a win moves the live budget plan to
 * match its price. Removing or undoing that pick puts the plan back, and
 * keeps what was changed by hand after it.
 */

// Slots QB, RB, BN1, BN2. Plan: $100 + $80 + $10 + $10 = $200.
const ROSTER = { QB: 1, RB: 1, WR: 0, TE: 0, DST: 0, K: 0, FLEX: 0, SUPERFLEX: 0, BENCH: 2 };
const PLAN = { QB: 100, RB: 80, BN1: 10, BN2: 10 };

async function setup(overspendBehavior: "bench" | "spread" | "ask" = "bench") {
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
    const me = await ctx.db.insert("seasonTeams", { seasonId, name: "Mine", isSelf: true, order: 0, createdAt: 0 });
    const rival = await ctx.db.insert("seasonTeams", { seasonId, name: "Rival", isSelf: false, order: 1, createdAt: 0 });
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "pre_draft",
      createdAt: 0,
    });
    await ctx.db.insert("draftBudgetPlans", { draftId, amounts: PLAN, overspendBehavior, updatedAt: 0 });
    for (let fpid = 1; fpid <= 8; fpid++) {
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position: fpid % 2 === 1 ? "QB" : "RB",
        team: "KC",
        updatedAt: 0,
      });
    }
    return { userId, seasonId, draftId, me, rival };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  let nextFpid = 1;
  const win = async (teamId: Id<"seasonTeams">, price: number, planSlotKey?: string) => {
    const fpid = nextFpid++;
    await owner.mutation(api.infinidraft.draft.picks.nominate, { seasonId: ids.seasonId, fpid });
    return await owner.mutation(api.infinidraft.draft.picks.resolvePick, {
      seasonId: ids.seasonId,
      fpid,
      teamId,
      price,
      overrideWarnings: true,
      ...(planSlotKey ? { planSlotKey } : {}),
    });
  };
  const livePlan = async () =>
    (await owner.query(api.infinidraft.draft.plan.getLiveBudgetPlan, { seasonId: ids.seasonId }))!;
  const overrides = async () =>
    (await t.run((ctx) =>
      ctx.db
        .query("draftLiveBudgetOverrides")
        .withIndex("by_draft", (q) => q.eq("draftId", ids.draftId))
        .first(),
    ))?.overrides;
  return { t, owner, ...ids, win, livePlan, overrides };
}

const total = (amounts: Record<string, number>) =>
  Object.values(amounts).reduce((sum, amount) => sum + amount, 0);

describe("removing a pick puts the budget plan back", () => {
  it("removePick restores the plan from before the pick", async () => {
    const s = await setup();
    const pickId = await s.win(s.me, 150, "QB");
    // $50 over: the bench drops to $1 each ($18), the rest comes off RB.
    expect((await s.livePlan()).amounts).toEqual({ QB: 150, RB: 48, BN1: 1, BN2: 1 });

    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId });
    expect((await s.livePlan()).amounts).toEqual(PLAN);
    // Back to mirroring the pre-draft plan, not a copy of it.
    expect(await s.overrides()).toEqual({});
  });

  it("undoLastPick restores it too", async () => {
    const s = await setup();
    await s.win(s.me, 150, "QB");
    await s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, { seasonId: s.seasonId });
    expect((await s.livePlan()).amounts).toEqual(PLAN);
  });

  it("puts back a slot that was already changed by hand before the pick", async () => {
    const s = await setup();
    await s.owner.mutation(api.infinidraft.draft.plan.upsertLiveBudgetOverrides, {
      seasonId: s.seasonId,
      overrides: { RB: 70, BN1: 20 },
    });
    const pickId = await s.win(s.me, 120, "QB");
    expect((await s.livePlan()).amounts).toEqual({ QB: 120, RB: 70, BN1: 9, BN2: 1 });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId });
    expect(await s.overrides()).toEqual({ RB: 70, BN1: 20 });
  });

  it("keeps a change made by hand after the pick", async () => {
    const s = await setup();
    const pickId = await s.win(s.me, 150, "QB");
    // Raised RB from $48 to $60 on the Budget tab after the win.
    await s.owner.mutation(api.infinidraft.draft.plan.upsertLiveBudgetOverrides, {
      seasonId: s.seasonId,
      overrides: { QB: 150, RB: 60, BN1: 1, BN2: 1 },
    });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId });
    // The win's $32 comes back to RB, on top of the $12 added by hand.
    expect((await s.livePlan()).amounts).toEqual({ QB: 100, RB: 92, BN1: 10, BN2: 10 });
  });

  it("leaves a slot that a later pick filled at that pick's price", async () => {
    const s = await setup();
    const first = await s.win(s.me, 150, "QB");
    // RB planned at $48 now, won for $40: the $8 goes to the bench.
    await s.win(s.me, 40, "RB");
    expect((await s.livePlan()).amounts).toEqual({ QB: 150, RB: 40, BN1: 5, BN2: 5 });

    const second = (await s.t.run((ctx) => ctx.db.query("draftPicks").collect())).at(-1)!._id;

    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: first });
    // RB keeps its $40 price; the $32 the first win took from it goes to
    // the bench, so the plan still adds up to $200.
    expect((await s.livePlan()).amounts).toEqual({ QB: 100, RB: 40, BN1: 30, BN2: 30 });

    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: second });
    expect((await s.livePlan()).amounts).toEqual({ QB: 100, RB: 48, BN1: 26, BN2: 26 });
  });

  it("keeps the plan's total with Spread, whichever pick goes first", async () => {
    for (const order of ["older first", "newer first"] as const) {
      const s = await setup("spread");
      const qb = await s.win(s.me, 150, "QB");
      const bench = await s.win(s.me, 20, "BN1");
      expect((await s.livePlan()).amounts).toEqual({ QB: 150, RB: 29, BN1: 20, BN2: 1 });
      const [a, b] = order === "older first" ? [qb, bench] : [bench, qb];
      await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: a });
      expect(total((await s.livePlan()).amounts)).toBe(200);
      await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: b });
      const amounts = (await s.livePlan()).amounts;
      expect(total(amounts)).toBe(200);
      // Newest first takes each win back exactly.
      if (order === "newer first") expect(amounts).toEqual(PLAN);
    }
  });

  it("takes money back elsewhere when a slot is already at the $1 floor", async () => {
    const s = await setup();
    // $40 under plan: the bench gets $20 each.
    const pickId = await s.win(s.me, 60, "QB");
    expect((await s.livePlan()).amounts).toEqual({ QB: 60, RB: 80, BN1: 30, BN2: 30 });
    // BN1 lowered to $1 by hand, $29 off the plan's total.
    await s.owner.mutation(api.infinidraft.draft.plan.upsertLiveBudgetOverrides, {
      seasonId: s.seasonId,
      overrides: { QB: 60, BN1: 1, BN2: 30 },
    });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId });
    const amounts = (await s.livePlan()).amounts;
    // BN1 can't give back its $20, so it comes off the other slots.
    expect(amounts.BN1).toBe(1);
    expect(total(amounts)).toBe(171);
  });

  it("does nothing after the plan was reset", async () => {
    const s = await setup();
    const pickId = await s.win(s.me, 150, "QB");
    await s.owner.mutation(api.infinidraft.draft.plan.resetLiveBudgetPlan, { seasonId: s.seasonId });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId });
    expect((await s.livePlan()).amounts).toEqual(PLAN);
    expect(await s.overrides()).toBeUndefined();
  });

  it("leaves the plan alone for a pick that didn't change it", async () => {
    const s = await setup("ask");
    const mine = await s.win(s.me, 150, "QB");
    const theirs = await s.win(s.rival, 30);
    await s.owner.mutation(api.infinidraft.draft.plan.upsertLiveBudgetOverrides, {
      seasonId: s.seasonId,
      overrides: { RB: 50 },
    });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: theirs });
    await s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId: mine });
    expect(await s.overrides()).toEqual({ RB: 50 });
  });
});
