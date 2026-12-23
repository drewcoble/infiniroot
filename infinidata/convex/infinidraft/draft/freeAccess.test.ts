import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api } from "../../_generated/api";

/**
 * Story 496: every InfiniDraft feature is free. An account with no
 * subscription can create as many leagues as it likes, turn on keepers,
 * and reach AI insights without an upgrade wall.
 */

const newTest = () => convexTest(schema, modules);

const SCORING = {
  scoring: "PPR" as const,
  teScoring: "NONE" as const,
  sixPointPassTds: false,
};

const LEAGUE_ARGS = {
  teamCount: 4,
  salaryCap: 200,
  scoring: "PPR" as const,
  teScoring: "NONE" as const,
  sixPointPassTds: false,
  rosterSlots: {
    QB: 1,
    RB: 1,
    WR: 1,
    TE: 1,
    DST: 0,
    K: 0,
    FLEX: 0,
    SUPERFLEX: 0,
    BENCH: 1,
  },
  flexPositions: [],
  superflexPositions: [],
};

async function freeUser() {
  const t = newTest();
  const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
  const user = t.withIdentity({ subject: `${userId}|session` });
  return { t, userId, user };
}

describe("InfiniDraft is free (sc-496)", () => {
  it("creates more than five leagues a year with no subscription", async () => {
    const { t, userId, user } = await freeUser();
    for (let i = 0; i < 6; i++) {
      await user.mutation(api.leagues.createLeague, {
        ...LEAGUE_ARGS,
        name: `League ${i + 1}`,
      });
    }
    const leagues = await t.run(async (ctx) =>
      ctx.db
        .query("leagues")
        .withIndex("by_owner", (q) => q.eq("ownerId", userId))
        .collect(),
    );
    expect(leagues).toHaveLength(6);
    const grants = await t.run(async (ctx) =>
      ctx.db.query("freeLeagueGrants").collect(),
    );
    expect(grants).toHaveLength(0);
  });

  it("turns keepers on at creation and later with no subscription", async () => {
    const { t, user } = await freeUser();
    const seasonId = await user.mutation(api.leagues.createLeague, {
      ...LEAGUE_ARGS,
      name: "Keeper league",
      useKeepers: true,
    });
    const created = await t.run(async (ctx) => ctx.db.get(seasonId));
    expect(created?.useKeepers).toBe(true);

    await user.mutation(api.leagues.setUseKeepers, {
      id: seasonId,
      useKeepers: false,
    });
    await user.mutation(api.leagues.setUseKeepers, {
      id: seasonId,
      useKeepers: true,
    });
    const toggled = await t.run(async (ctx) => ctx.db.get(seasonId));
    expect(toggled?.useKeepers).toBe(true);
  });

  it("returns AI insights status ok, never an upgrade wall", async () => {
    const { user } = await freeUser();
    const seasonId = await user.mutation(api.leagues.createLeague, {
      ...LEAGUE_ARGS,
      name: "Insights league",
    });
    const report = await user.query(
      api.infinidraft.draft.insights.getPreDraftInsights,
      {
        seasonId,
        week: "draft",
        scoringConfig: SCORING,
      },
    );
    expect(report.status).toBe("ok");
  });

  it("serves the league's own values, with no generic league set up", async () => {
    const { user } = await freeUser();
    const seasonId = await user.mutation(api.leagues.createLeague, {
      ...LEAGUE_ARGS,
      name: "Values league",
    });
    // No genericLeagueConfig row exists here, so the old free-user path
    // would have thrown "Generic league isn't set up".
    const result = await user.query(api.draftValues.getDraftValues, {
      seasonId,
      week: "draft",
      scoringConfig: SCORING,
    });
    expect(result).not.toHaveProperty("isGeneric");
    expect(Array.isArray(result.values)).toBe(true);
  });

  it("returns the full report card for a free owner's finished draft", async () => {
    const { t, user } = await freeUser();
    const seasonId = await user.mutation(api.leagues.createLeague, {
      ...LEAGUE_ARGS,
      name: "Report league",
    });
    await t.run(async (ctx) => {
      const draft = await ctx.db
        .query("drafts")
        .withIndex("by_season_kind", (q) =>
          q.eq("seasonId", seasonId).eq("kind", "real"),
        )
        .first();
      await ctx.db.patch(draft!._id, { status: "complete", startedAt: 1 });
    });
    const report = await user.query(
      api.infinidraft.draft.reportCard.getDraftReportCardPublic,
      { seasonId, week: "draft", scoringConfig: SCORING },
    );
    expect(report.status).toBe("ok");
  });
});
