import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 492: the commissioner ends a draft early with empty spots, and can
 * reopen it as long as no pick was added after.
 */

const newTest = () => convexTest(schema, modules);

// 2 roster spots per team (QB + one bench), 3 teams.
const ROSTER = {
  QB: 1,
  RB: 0,
  WR: 0,
  TE: 0,
  DST: 0,
  K: 0,
  FLEX: 0,
  SUPERFLEX: 0,
  BENCH: 1,
};

async function setup(draftType: "auction" | "snake" = "auction") {
  const t = newTest();
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", {
      ownerId: userId,
      name: "End draft",
      createdAt: 0,
    });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 3,
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      draftType,
      createdAt: 0,
    });
    const team = (name: string, order: number) =>
      ctx.db.insert("seasonTeams", { seasonId, name, isSelf: order === 0, order, createdAt: 0 });
    const teams = [await team("Champs", 0), await team("Tomb", 1), await team("Moon River", 2)];
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "in_progress",
      startedAt: 1,
      startedBy: "scheduled",
      ...(draftType === "snake" ? { draftOrder: teams } : {}),
      createdAt: 0,
    });
    for (const fpid of [101, 102, 103, 104]) {
      await ctx.db.insert("players", {
        fpid,
        name: `Player ${fpid}`,
        position: "QB",
        team: null,
        updatedAt: 0,
      });
    }
    return { userId, seasonId, draftId, teams };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  let sequence = 0;
  const addPick = (
    teamId: Id<"seasonTeams">,
    fpid: number,
    extra: { price?: number; round?: number; pickInRound?: number; isKeeper?: boolean } = {},
  ) =>
    t.run(async (ctx) =>
      ctx.db.insert("draftPicks", {
        draftId: ids.draftId,
        sequence: ++sequence,
        fpid,
        position: "QB",
        teamId,
        createdAt: 0,
        ...extra,
      }),
    );
  const season = () => t.run(async (ctx) => ctx.db.get(ids.seasonId));
  const draft = () => t.run(async (ctx) => ctx.db.get(ids.draftId));
  const updateSeason = async (patch: { salaryCap?: number; bench?: number; teamCount?: number }) => {
    const current = (await season())!;
    return owner.mutation(api.leagues.updateSeason, {
      id: ids.seasonId,
      name: "End draft",
      teamCount: patch.teamCount ?? current.teamCount,
      salaryCap: patch.salaryCap ?? current.salaryCap,
      scoring: current.scoring,
      teScoring: current.teScoring ?? "NONE",
      sixPointPassTds: current.sixPointPassTds ?? false,
      rosterSlots: { ...current.rosterSlots, BENCH: patch.bench ?? current.rosterSlots.BENCH },
      flexPositions: current.flexPositions,
      superflexPositions: current.superflexPositions,
    });
  };
  return { t, owner, ...ids, addPick, season, draft, updateSeason };
}

describe("End draft (story 492)", () => {
  it("previews the empty spots, then ends the draft as complete", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.addPick(s.teams[1]!, 102, { price: 10 });
    expect(
      await s.owner.query(api.infinidraft.draft.lifecycle.getEndDraftPreview, { seasonId: s.seasonId }),
    ).toEqual({ filled: 2, total: 6, empty: 4, teamsWithEmptySpots: 3 });

    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    const draft = await s.draft();
    expect(draft?.status).toBe("complete");
    expect(draft?.endedAt).toBeTypeOf("number");
    expect(draft?.endedAtSequence).toBe(2);
  });

  it("is commissioner only", async () => {
    const s = await setup();
    const otherId = await s.t.run(async (ctx) => ctx.db.insert("users", {}));
    const other = s.t.withIdentity({ subject: `${otherId}|session` });
    await expect(
      other.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow();
    expect((await s.draft())?.status).toBe("in_progress");
  });

  it("refuses a draft that hasn't started or is already complete", async () => {
    const s = await setup();
    await s.t.run(async (ctx) =>
      ctx.db.patch(s.draftId, { startedAt: undefined, startedBy: undefined, status: "pre_draft" }),
    );
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/hasn't started/);
    await s.t.run(async (ctx) => ctx.db.patch(s.draftId, { startedAt: 1, status: "complete" }));
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/already complete/);
  });

  it("takes the player off the auction block and gives the nominator the turn back", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("draftNominations", {
        draftId: s.draftId,
        fpid: 101,
        position: "QB",
        nominatingTeamId: s.teams[1]!,
        currentBid: 5,
        createdAt: 0,
      });
      await ctx.db.insert("draftNominationTurns", {
        draftId: s.draftId,
        currentTeamId: s.teams[2]!,
        direction: 1,
        updatedAt: 0,
      });
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    const left = await s.t.run(async (ctx) => ({
      nominations: await ctx.db.query("draftNominations").collect(),
      turn: await ctx.db.query("draftNominationTurns").first(),
    }));
    expect(left.nominations).toHaveLength(0);
    expect(left.turn?.currentTeamId).toBe(s.teams[1]);
  });

  it("refuses a keeper or a pick change while ended", async () => {
    const s = await setup();
    const pickId = await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.addKeeper, {
        seasonId: s.seasonId,
        teamId: s.teams[0]!,
        fpid: 103,
        price: 5,
      }),
    ).rejects.toThrow(/draft has ended/);
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.removePick, { pickId }),
    ).rejects.toThrow(/draft has ended/);
    await expect(
      s.owner.mutation(api.infinidraft.draft.picks.undoLastPick, { seasonId: s.seasonId }),
    ).rejects.toThrow(/draft has ended/);
  });

  it("refuses a draft with no real pick yet", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10, isKeeper: true });
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/No picks have been made/);
  });

  it("refuses a draft that follows a live Sleeper draft", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.t.run(async (ctx) => ctx.db.patch(s.draftId, { sleeperSyncEnabled: true }));
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/live draft/);
  });
});

describe("Reopen (story 492)", () => {
  it("puts the draft back in progress and clears the report card built at the end", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("draftReportCardSnapshots", {
        draftId: s.draftId,
        week: "0",
        scoring: "PPR",
        data: {},
        generatedAt: 0,
      });
      await ctx.db.insert("draftReportSummaries", {
        draftId: s.draftId,
        week: "0",
        scoring: "PPR",
        summary: "Recap",
        model: "test",
        generatedAt: 0,
      });
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.reopenDraft, { seasonId: s.seasonId });
    const draft = await s.draft();
    expect(draft?.status).toBe("in_progress");
    expect(draft?.endedAt).toBeUndefined();
    const left = await s.t.run(async (ctx) => ({
      snapshots: await ctx.db.query("draftReportCardSnapshots").collect(),
      summaries: await ctx.db.query("draftReportSummaries").collect(),
    }));
    expect(left.snapshots).toHaveLength(0);
    expect(left.summaries).toHaveLength(0);
  });

  it("refuses once a pick was added after the end", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    // A live-synced platform pick is the only kind that can land after.
    await s.addPick(s.teams[1]!, 102, { price: 10 });
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.reopenDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/pick was added after/);
    expect((await s.draft())?.status).toBe("complete");
  });

  it("keeps the report card when the roster filled up meanwhile", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.addPick(s.teams[1]!, 102, { price: 10 });
    await s.addPick(s.teams[2]!, 103, { price: 10 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    await s.t.run(async (ctx) => {
      const season = (await ctx.db.get(s.seasonId))!;
      await ctx.db.patch(s.seasonId, { rosterSlots: { ...season.rosterSlots, BENCH: 0 } });
      await ctx.db.insert("draftReportCardSnapshots", {
        draftId: s.draftId,
        week: "0",
        scoring: "PPR",
        data: {},
        generatedAt: 0,
      });
    });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.reopenDraft, { seasonId: s.seasonId });
    expect((await s.draft())?.status).toBe("complete");
    const snapshots = await s.t.run(async (ctx) => ctx.db.query("draftReportCardSnapshots").collect());
    expect(snapshots).toHaveLength(1);
  });

  it("skips an AI recap that finishes after a Reopen", async () => {
    const s = await setup();
    await s.addPick(s.teams[0]!, 101, { price: 10 });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.endDraft, { seasonId: s.seasonId });
    await s.owner.mutation(api.infinidraft.draft.lifecycle.reopenDraft, { seasonId: s.seasonId });
    await s.t.mutation(internal.infinidraft.gemini.reportSummary.saveSummary, {
      draftId: s.draftId,
      week: "0",
      scoring: "PPR",
      summary: "Stale",
      teamSummaries: [],
      model: "test",
      requestedAt: 1,
    });
    const summaries = await s.t.run(async (ctx) => ctx.db.query("draftReportSummaries").collect());
    expect(summaries).toHaveLength(0);
  });

  it("has nothing to reopen for a draft that filled up", async () => {
    const s = await setup();
    await expect(
      s.owner.mutation(api.infinidraft.draft.lifecycle.reopenDraft, { seasonId: s.seasonId }),
    ).rejects.toThrow(/wasn't ended early/);
  });
});
