import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";

/**
 * Story 519: the report card's league recap comes back in short sections
 * (an intro line, then titled groups of bullets), is checked for that
 * shape, and is saved alongside the same recap as text.
 */

const ROSTER = {
  QB: 1,
  RB: 0,
  WR: 0,
  TE: 0,
  DST: 0,
  K: 0,
  FLEX: 0,
  SUPERFLEX: 0,
  BENCH: 0,
};

const SCORING = { scoring: "PPR" as const, teScoring: "NONE" as const, sixPointPassTds: false };

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const leagueId = await ctx.db.insert("leagues", { ownerId: userId, name: "Recap", createdAt: 0 });
    const seasonId = await ctx.db.insert("seasons", {
      leagueId,
      year: "2027",
      teamCount: 2,
      salaryCap: 200,
      scoring: "PPR",
      rosterSlots: ROSTER,
      flexPositions: [],
      superflexPositions: [],
      draftType: "auction",
      createdAt: 0,
    });
    const teamA = await ctx.db.insert("seasonTeams", {
      seasonId,
      name: "Champs",
      isSelf: true,
      order: 0,
      createdAt: 0,
    });
    const teamB = await ctx.db.insert("seasonTeams", {
      seasonId,
      name: "Tomb",
      isSelf: false,
      order: 1,
      createdAt: 0,
    });
    const draftId = await ctx.db.insert("drafts", {
      seasonId,
      kind: "real",
      name: "2027",
      status: "complete",
      startedAt: 1,
      startedBy: "scheduled",
      createdAt: 0,
    });
    let sequence = 0;
    for (const [fpid, teamId, name] of [
      [101, teamA, "Joe Burrow"],
      [102, teamB, "Lamar Jackson"],
    ] as const) {
      await ctx.db.insert("players", { fpid, name, position: "QB", team: null, updatedAt: 0 });
      await ctx.db.insert("draftPicks", {
        draftId,
        sequence: ++sequence,
        fpid,
        position: "QB",
        teamId,
        price: 30,
        createdAt: 0,
      });
    }
    return { userId, seasonId, draftId, teamA, teamB };
  });
  const owner = t.withIdentity({ subject: `${ids.userId}|session` });
  return { t, owner, ...ids };
}

const sentence = (words: number) => Array.from({ length: words }, (_, i) => `word${i}`).join(" ");

function geminiAnswer(answer: unknown) {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function answerFor(teamA: Id<"seasonTeams">, teamB: Id<"seasonTeams">, sections: unknown[]) {
  return {
    leagueRecap: { intro: "Champs and Tomb both went quarterback first, and only one regrets it.", sections },
    teamSummaries: [
      { id: teamA, summary: "Champs grabbed their quarterback early and never looked back at all." },
      { id: teamB, summary: "Tomb paid up for a quarterback and called it a strategy this year." },
    ],
  };
}

const GOOD_SECTIONS = [
  { title: "Best hauls", points: [sentence(20), sentence(18)] },
  { title: "Rough days", points: [sentence(22), sentence(16)] },
  { title: "League notes", points: [sentence(20)] },
];

describe("sectioned recap (story 519)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("saves the recap's sections, with the same recap as text, and serves both", async () => {
    const s = await setup();
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => geminiAnswer(answerFor(s.teamA, s.teamB, GOOD_SECTIONS))),
    );
    await s.t.action(internal.infinidraft.gemini.reportSummary.generateReportSummary, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    const [row] = await s.t.run((ctx) => ctx.db.query("draftReportSummaries").collect());
    expect(row?.recap?.sections.map((section) => section.title)).toEqual([
      "Best hauls",
      "Rough days",
      "League notes",
    ]);
    expect(row?.summary.startsWith("Champs and Tomb both went quarterback first")).toBe(true);
    expect(row?.summary).toContain("Best hauls: ");

    const report = await s.owner.query(api.infinidraft.draft.reportCard.getDraftReportCardPublic, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(report.status).toBe("ok");
    if (report.status === "ok") {
      expect(report.data.aiRecap?.intro).toBe(row?.recap?.intro);
      expect(report.data.aiSummary).toBe(row?.summary);
    }
  });

  it("asks again when the recap comes back as one long block, and keeps the retry", async () => {
    const s = await setup();
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        geminiAnswer(answerFor(s.teamA, s.teamB, [{ title: "Everything", points: [sentence(120)] }])),
      )
      .mockResolvedValueOnce(geminiAnswer(answerFor(s.teamA, s.teamB, GOOD_SECTIONS)));
    vi.stubGlobal("fetch", fetchMock);
    await s.t.action(internal.infinidraft.gemini.reportSummary.generateReportSummary, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryPrompt = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)).contents[0].parts[0]
      .text as string;
    expect(retryPrompt).toContain("1 sections, not 2-4");
    const [row] = await s.t.run((ctx) => ctx.db.query("draftReportSummaries").collect());
    expect(row?.recap?.sections).toHaveLength(3);
  });

  it("keeps the team writeups and asks again when the recap isn't sections at all", async () => {
    const s = await setup();
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const bad = { ...answerFor(s.teamA, s.teamB, []), leagueRecap: "One long paragraph again." };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(geminiAnswer(bad))
      .mockResolvedValueOnce(
        geminiAnswer({
          ...answerFor(s.teamA, s.teamB, [
            // Markers and bold the model adds come off, and extra keys don't reach the save.
            { title: "**Best hauls**", points: [`- ${sentence(20)}`, `2. ${sentence(18)}`], extra: 1 },
            { title: "Rough days", points: [`• ${sentence(20)}`] },
          ]),
          teamSummaries: [],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await s.t.action(internal.infinidraft.gemini.reportSummary.generateReportSummary, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    const retryPrompt = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)).contents[0].parts[0]
      .text as string;
    expect(retryPrompt).toContain("not an intro plus sections of title and points");
    const [row] = await s.t.run((ctx) => ctx.db.query("draftReportSummaries").collect());
    expect(row?.recap?.sections[0]).toEqual({
      title: "Best hauls",
      points: [sentence(20), sentence(18)],
    });
    expect(row?.recap?.sections[1]!.points).toEqual([sentence(20)]);
    // The first answer's writeups passed, so they stay.
    expect(row?.teamSummaries).toHaveLength(2);
  });

  it("saves nothing when both answers are one long block, so the templated recap shows", async () => {
    const s = await setup();
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        geminiAnswer(answerFor(s.teamA, s.teamB, [{ title: "Everything", points: [sentence(120)] }])),
      ),
    );
    await s.t.action(internal.infinidraft.gemini.reportSummary.generateReportSummary, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    const rows = await s.t.run((ctx) => ctx.db.query("draftReportSummaries").collect());
    expect(rows).toHaveLength(0);
  });

  it("still serves a recap saved before sections as plain text", async () => {
    const s = await setup();
    await s.t.mutation(internal.infinidraft.draft.reportCard.snapshotReportCard, {
      draftId: s.draftId,
      week: "0",
      scoringConfig: SCORING,
    });
    await s.t.mutation(internal.infinidraft.gemini.reportSummary.saveSummary, {
      draftId: s.draftId,
      week: "0",
      scoring: "PPR",
      summary: "One long paragraph from before.",
      teamSummaries: [],
      model: "test",
    });
    const report = await s.owner.query(api.infinidraft.draft.reportCard.getDraftReportCardPublic, {
      seasonId: s.seasonId,
      week: "0",
      scoringConfig: SCORING,
    });
    if (report.status !== "ok") throw new Error("report not ready");
    expect(report.data.aiRecap).toBeNull();
    expect(report.data.aiSummary).toBe("One long paragraph from before.");
  });
});
