import { v } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { scoringValidator, scoringConfigValidator } from "../../scoring";
import { generateGeminiText, MODEL } from "./client";
import { resolveLeagueType } from "../../leagueType";
import {
  assignHooks,
  candidateHooks,
  closestStrategy,
  positionRuns,
  roundShape,
  scoringLabel,
  teamFacts,
  validateSummaries,
  recapShapeProblems,
  recapText,
  recapSectionsValidator,
  type RecapSections,
  type StoryTeam,
} from "./reportStory";

type ReportSummaryData = NonNullable<
  FunctionReturnType<typeof internal.infinidraft.draft.reportCard.getReportCardDataForSummary>
>;
type StoryContext = NonNullable<
  FunctionReturnType<typeof internal.infinidraft.gemini.reportSummary.getReportStoryContext>
>;

// League context, rookies and current injuries for the writeups (Drew,
// Dec 26). Reads the season, the rookie index and the injury list once per
// draft, when the recap is generated.
export const getReportStoryContext = internalQuery({
  args: { draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get(args.draftId);
    if (!draft) return null;
    const season = await ctx.db.get(draft.seasonId);
    if (!season) return null;
    const rookies = await ctx.db
      .query("players")
      .withIndex("by_years_exp", (q) => q.eq("yearsExp", 0))
      .collect();
    // The slim status table; only real absences count, not a Questionable
    // tag or a suspension.
    const injuries = (await ctx.db.query("injuryStatuses").collect()).filter((row) =>
      SERIOUS_INJURY_STATUSES.has(row.status),
    );
    const leagueType = resolveLeagueType(season);
    return {
      scoring: scoringLabel(season.scoring),
      superflex: season.rosterSlots.SUPERFLEX > 0 || season.rosterSlots.QB >= 2,
      leagueType:
        season.useKeepers && leagueType !== "dynasty" ? `${leagueType}, keeper` : leagueType,
      draftType: season.draftType ?? "auction",
      rookieFpids: rookies.map((player) => player.fpid),
      injuries: injuries.map((row) => ({ fpid: row.fpid, status: row.status })),
    };
  },
});

const SERIOUS_INJURY_STATUSES = new Set(["Out", "Doubtful", "IR", "PUP", "NFI"]);

// Short lines in the voice of Drew's report card headlines, so the trash
// talk sounds like the league.
const TONE_EXAMPLES = [
  "Let's gooooooo",
  "Not too shabby",
  "It's all uphill from here.",
  "Maybe the other teams will get hurt?",
  "yikes.",
];

export function storyTeams(data: ReportSummaryData): StoryTeam[] {
  return data.teams.map((team) => ({
    teamId: team.teamId,
    teamName: team.teamName,
    letter: team.letter,
    gradeScore: team.gradeScore,
    positionalRanks: team.positionalRanks,
    picks: team.picks.map((pick) => ({
      pickId: pick.pickId,
      name: pick.name,
      fpid: pick.fpid,
      position: pick.position,
      team: pick.team,
      teamId: pick.teamId,
      price: pick.price,
      slot: pick.slot,
      round: pick.round,
      sequence: pick.sequence,
      isKeeper: pick.isKeeper,
      surplus: pick.surplus,
      adpSurplus: pick.adpSurplus,
    })),
  }));
}

function formatSigned(amount: number): string {
  return amount >= 0
    ? `+$${Math.round(amount)}`
    : `-$${Math.round(Math.abs(amount))}`;
}

// Snake/linear's counterpart - a signed round count, never a dollar figure.
// Used ONLY for the team-level valueSurplus total (see buildSummaryPrompt) -
// individual notable picks use formatPickFacts' ADP-based signed spot count
// instead (formatSignedSpots below).
function formatSignedRounds(amount: number): string {
  const rounded = Math.round(amount);
  return rounded >= 0 ? `+${rounded}` : `${rounded}`;
}

// Same signed formatting, different unit - a raw ADP-spot count for
// formatPickFacts below.
function formatSignedSpots(amount: number): string {
  const rounded = Math.round(amount);
  return rounded >= 0 ? `+${rounded}` : `${rounded}`;
}

// One-line description of a notable pick, format-aware: auction states the
// $ paid and $ surplus (as before); snake/linear states the pick slot it
// was actually made at, its blended market ADP, and the ADP-based surplus
// between them (convex/infinidraft/draft/reportCard.ts's ResolvedPick.adp/adpSurplus) -
// never a $ amount. Deliberately ADP-based, not the value-implied-round
// model team-level valueSurplus uses (see that field's own comment): raw
// ADP is the more intuitive, market-grounded read of "was this actually a
// steal" for an individual pick, even though it's noisier than the value
// curve at the back of the draft - the value-curve version was reading
// routine 16th/17th-round fliers as if they were 8th/9th-round values, a
// philosophy difference rather than a real steal (2026-08-30).
function formatPickFacts(
  pick: { name: string; price: number; slot: number; adp: number | null },
  surplus: number | null,
  isAuction: boolean,
): string {
  if (isAuction) {
    return `${pick.name} ($${pick.price}, ${formatSigned(surplus ?? 0)})`;
  }
  const adpText = pick.adp !== null ? `ADP ${pick.adp.toFixed(1)}` : "no real ADP";
  const surplusText =
    surplus !== null ? `, ${formatSignedSpots(surplus)} vs ADP` : "";
  return `${pick.name} (pick #${pick.slot}, ${adpText}${surplusText})`;
}

// Forces Gemini's response into { leagueRecap, teamSummaries } instead of
// free-form prose - see https://ai.google.dev/gemini-api/docs/structured-output.
// `id` is echoed back per team so the response can be matched to a team
// without relying on (possibly duplicate) name strings.
const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    // Story 519: a short intro and a few short sections of bullets, which
    // the app lays out - not free markdown.
    leagueRecap: {
      type: "OBJECT",
      properties: {
        intro: { type: "STRING" },
        sections: {
          type: "ARRAY",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "OBJECT",
            properties: {
              title: { type: "STRING" },
              points: { type: "ARRAY", minItems: 1, maxItems: 3, items: { type: "STRING" } },
            },
            required: ["title", "points"],
            // Title before its points, as it reads.
            propertyOrdering: ["title", "points"],
          },
        },
      },
      required: ["intro", "sections"],
      propertyOrdering: ["intro", "sections"],
    },
    teamSummaries: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          summary: { type: "STRING" },
        },
        required: ["id", "summary"],
      },
    },
  },
  required: ["leagueRecap", "teamSummaries"],
};

// Trims computeReportCardData's full output (which includes every pick,
// full price/value detail, per-position breakdowns, etc.) down to the
// handful of fields buildLeagueSummary/buildTeamSummary already treat as
// headline-worthy (src/lib/reportCardSummary.ts) - keeps the prompt (and
// therefore the token bill) small, and gives Gemini less surface area to
// hallucinate extra "facts" from.
function buildSummaryPrompt(data: ReportSummaryData, context: StoryContext | null): string {
  const isAuction = data.isAuction;
  const rookieFpids = new Set(context?.rookieFpids ?? []);
  const injuredByFpid = new Map((context?.injuries ?? []).map((row) => [row.fpid, row.status]));
  const story = storyTeams(data);
  // The app picks each team's lead angle here, before the model writes, so
  // no two writeups open the same way.
  const extras = new Map(
    story.map((team, index) => {
      const source = data.teams[index]!;
      const facts = teamFacts(team.picks, rookieFpids, injuredByFpid);
      const strategy = closestStrategy(team.picks, isAuction);
      const findPick = (pickId: string | undefined) =>
        team.picks.find((pick) => pick.pickId === pickId) ?? null;
      return [
        team.teamId,
        {
          facts,
          strategy,
          candidates: candidateHooks(
            team,
            facts,
            strategy,
            data.teams.length,
            isAuction,
            findPick(source.bestPick?.pickId),
            findPick(source.worstPick?.pickId),
          ),
          firstPicks: [...source.picks]
            .filter((pick) => !pick.isKeeper)
            .sort((a, b) => a.sequence - b.sequence)
            .slice(0, 4)
            .map((pick) =>
              isAuction
                ? `${pick.name} (${pick.position}, $${pick.price})`
                : `${pick.name} (${pick.position}, round ${pick.round})`,
            ),
          shape: roundShape(team.picks),
        },
      ];
    }),
  );
  const hooks = assignHooks(new Map([...extras].map(([id, extra]) => [id, extra.candidates])));
  const teams = data.teams.map((team) => ({
    id: team.teamId,
    name: team.teamName,
    grade: team.letter,
    valueSurplus: isAuction
      ? formatSigned(team.surplusTotal)
      : formatSignedRounds(team.surplusTotal),
    pointsAboveReplacement: Math.round(team.vorTotal),
    startersRank: team.startersRank,
    benchRank: team.benchRank,
    // 1-indexed league rank per starter category (1 = best) - e.g. a team
    // dead last at RB is good, specific material for a friendly jab.
    positionalRanks: team.positionalRanks.map(
      (p) => `${p.category}: ${p.rank}/${data.teams.length}`,
    ),
    bestPick: team.bestPick
      ? formatPickFacts(
          team.bestPick,
          isAuction ? team.bestPick.surplus : team.bestPick.adpSurplus,
          isAuction,
        )
      : null,
    worstPick: team.worstPick
      ? formatPickFacts(
          team.worstPick,
          isAuction ? team.worstPick.surplus : team.worstPick.adpSurplus,
          isAuction,
        )
      : null,
    bestKeeper: team.bestKeeper
      ? formatPickFacts(
          team.bestKeeper,
          isAuction ? team.bestKeeper.keeperSurplus : team.bestKeeper.adpSurplus,
          isAuction,
        )
      : null,
    reliablePlayers: team.reliableCount,
    boomBustPlayers: team.boomBustCount,
    leadAngle: hooks.get(team.teamId)?.angle ?? null,
    ...teamStoryFields(extras.get(team.teamId)!, isAuction),
  }));

  const payload = {
    totalTeams: data.teams.length,
    league: context
      ? {
          scoring: context.scoring,
          superflex: context.superflex,
          leagueType: context.leagueType,
          draftType: context.draftType,
        }
      : null,
    ...(isAuction ? {} : { positionRuns: positionRuns(story.flatMap((team) => team.picks)) }),
    teams,
    biggestSteal: data.leagueSteals[0]
      ? formatPickFacts(
          data.leagueSteals[0],
          isAuction ? data.leagueSteals[0].surplus : data.leagueSteals[0].adpSurplus,
          isAuction,
        )
      : null,
    biggestReach: data.leagueReaches[0]
      ? formatPickFacts(
          data.leagueReaches[0],
          isAuction ? data.leagueReaches[0].surplus : data.leagueReaches[0].adpSurplus,
          isAuction,
        )
      : null,
    mostReliableRoster: data.mostReliableRoster
      ? `${data.mostReliableRoster.teamName} (${data.mostReliableRoster.count} reliable players)`
      : null,
    mostVolatileRoster: data.mostVolatileRoster
      ? `${data.mostVolatileRoster.teamName} (${data.mostVolatileRoster.count} boom/bust players)`
      : null,
  };

  return [
    `You are writing content for a fantasy football ${isAuction ? "auction" : "snake"} draft's Report Card page, for a private league.`,
    "Use only the facts in the JSON data below - don't invent players, prices, stats, or draft positions that aren't there.",
    "Respond with JSON matching the given schema: a leagueRecap, plus one teamSummaries entry per team in the data (matched back by `id`, echoed verbatim).",
    "",
    "leagueRecap is read on a phone, so keep it easy to skim, 120-220 words in all:",
    "- intro: one or two sentences (under 40 words) with the draft's big story.",
    "- sections: 2 to 4 sections, each a short title (2-4 words, like \"Best hauls\", \"Biggest swings\", \"Position runs\" or \"Rough days\", in your own words) and 1 to 3 points.",
    "- Each point is one sentence of 8-30 words about one team or pick, naming them. No markdown, bullets or numbering inside the text; the app lays it out.",
    "Call out 2-3 standout teams or picks by name across the sections. Tone: witty and a little playful, like a league commissioner's newsletter.",
    "",
    "Each team has a leadAngle chosen for it: open that team's summary with that angle, in your own words, so every team leads differently. A team with no leadAngle can lead with anything in its data.",
    "Use the draft story where it helps: firstPicks, draftedLike (the strategy their picks most look like), roundShape (positions of their first 8 picks), stacks (a QB with pass catchers from one NFL team), handcuffs, rookies and alreadyInjured players. Weave league context (scoring, superflex, keeper or dynasty) and positionRuns into the leagueRecap when they matter. Write scoring as given, for example \"1 PPR\", never \"standard\" or \"half PPR\".",
    `Voice: short, punchy group-chat energy, like these lines: ${TONE_EXAMPLES.map((line) => `"${line}"`).join(", ")}. Don't copy them word for word.`,
    "Only name a player in a team's summary if that player is on that team.",
    "teamSummaries: one entry per team, 1-3 sentences each (roughly 25-45 words). These sit side by side on individual team cards, so make each one sound like it was written by a different corner of the commissioner's brain, not a filled-in template - vary the opening, the sentence structure, and which stat leads. Don't reuse the same phrase or sentence pattern across teams.",
    "If a team is genuinely bad at something (worst or near-worst grade, worst-ranked starters/bench, a near-last rank in positionalRanks, or a big reach), you can throw in a little light, good-natured trash talk about that specific weakness - teasing, not cruel, the kind of ribbing a friend would post in the league group chat. Don't force it onto every team; a team with no clear weak spot just gets a normal, upbeat blurb.",
    "Never invent a weakness that isn't in the data, and never make it personal (about the person, not the roster).",
    `Each team's startersRank/benchRank/positionalRanks are 1-indexed league ranks out of totalTeams (1 = best) comparing roster strength, not in-season lineup decisions - a draft doesn't set an actual lineup, so don't call this "lineup efficiency" or talk about points "left on the bench".`,
    ...(isAuction
      ? []
      : [
          `This is a snake/linear draft, not an auction - there is no money involved. NEVER mention dollars, prices, or budgets in any form. Two different units show up in this data, for two different things - keep them separate and use the right one: (1) each team's "valueSurplus" is a signed count of ROUNDS relative to the round their picks' own projected production is actually worth overall - describe this as e.g. "outperformed their draft slots by N rounds overall" or "reached N rounds early on average" when talking about the team's whole draft. (2) bestPick/worstPick/bestKeeper/biggestSteal/biggestReach each include an ADP (average draft position) and a signed spot count vs that ADP - describe these individual picks in terms of market ADP, e.g. "landed him three rounds after his ADP" or "reached 20 spots ahead of ADP." Never blend the two units in the same sentence (don't say a specific player was "X rounds vs expected" - that phrasing is for the team total only).`,
        ]),
    "",
    JSON.stringify(payload),
  ].join("\n");
}

// The optional per-team story fields, left out when empty to keep the
// prompt lean.
function teamStoryFields(
  extra: {
    strategy: string;
    firstPicks: string[];
    shape: string;
    facts: { stacks: string[]; handcuffs: string[]; rookies: string[]; injured: string[] };
  },
  isAuction: boolean,
) {
  return {
    draftedLike: extra.strategy,
    firstPicks: extra.firstPicks,
    ...(isAuction ? {} : { roundShape: extra.shape }),
    ...(extra.facts.stacks.length > 0 ? { stacks: extra.facts.stacks } : {}),
    ...(extra.facts.handcuffs.length > 0 ? { handcuffs: extra.facts.handcuffs } : {}),
    ...(extra.facts.rookies.length > 0 ? { rookies: extra.facts.rookies } : {}),
    ...(extra.facts.injured.length > 0 ? { alreadyInjured: extra.facts.injured } : {}),
  };
}

export const hasCachedSummary = internalQuery({
  args: {
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("draftReportSummaries")
      .withIndex("by_draft_week_scoring", (q) =>
        q
          .eq("draftId", args.draftId)
          .eq("week", args.week)
          .eq("scoring", args.scoring),
      )
      .unique();
    return existing !== null;
  },
});

export const saveSummary = internalMutation({
  args: {
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
    summary: v.string(),
    // The recap's sections (story 519); summary holds the same as text.
    recap: v.optional(recapSectionsValidator),
    teamSummaries: v.array(
      v.object({ teamId: v.id("seasonTeams"), summary: v.string() }),
    ),
    model: v.string(),
    // When the recap's snapshot was in hand. A Reopen (story 492) clears
    // the snapshot, and ending again builds a newer one, so a recap that
    // finishes after either is about picks that may have changed: skip it.
    requestedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (args.requestedAt !== undefined) {
      const draft = await ctx.db.get(args.draftId);
      if (!draft || draft.status !== "complete") return;
      const snapshot = await ctx.db
        .query("draftReportCardSnapshots")
        .withIndex("by_draft_week_scoring", (q) =>
          q.eq("draftId", args.draftId).eq("week", args.week).eq("scoring", args.scoring),
        )
        .first();
      if (!snapshot || snapshot.generatedAt > args.requestedAt) return;
    }
    const existing = await ctx.db
      .query("draftReportSummaries")
      .withIndex("by_draft_week_scoring", (q) =>
        q
          .eq("draftId", args.draftId)
          .eq("week", args.week)
          .eq("scoring", args.scoring),
      )
      .collect();
    for (const row of existing) await ctx.db.delete(row._id);

    await ctx.db.insert("draftReportSummaries", {
      draftId: args.draftId,
      week: args.week,
      scoring: args.scoring,
      summary: args.summary,
      ...(args.recap ? { recap: args.recap } : {}),
      teamSummaries: args.teamSummaries,
      model: args.model,
      generatedAt: Date.now(),
    });
  },
});

// Gemini's recap, rebuilt from only the fields the schema asks for (the
// database check on save refuses anything extra), with any list marker or
// markdown bold the model added taken off - the app draws the bullets.
// Null when it isn't that shape at all.
function toRecapSections(value: unknown): RecapSections | null {
  if (typeof value !== "object" || value === null) return null;
  const recap = value as { intro?: unknown; sections?: unknown };
  if (typeof recap.intro !== "string" || !Array.isArray(recap.sections)) return null;
  const clean = (text: string) =>
    text
      .replace(/\*\*/g, "")
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
      .trim();
  const sections: RecapSections["sections"] = [];
  for (const section of recap.sections as unknown[]) {
    if (typeof section !== "object" || section === null) return null;
    const { title, points } = section as { title?: unknown; points?: unknown };
    if (typeof title !== "string" || !Array.isArray(points)) return null;
    if (!points.every((point): point is string => typeof point === "string")) return null;
    sections.push({ title: clean(title), points: points.map(clean) });
  }
  return { intro: clean(recap.intro), sections };
}

// One Gemini call for the recap and team blurbs, parsed. Null when the call
// fails or the answer isn't the expected JSON. A recap in the wrong shape
// comes back as a null leagueRecap, so the team blurbs still count and the
// retry is told what was wrong.
async function requestSummaries(
  prompt: string,
): Promise<{
  leagueRecap: RecapSections | null;
  teamSummaries: Array<{ id: string; summary: string }>;
} | null> {
  let raw: string;
  try {
    raw = await generateGeminiText(prompt, {
      // The sectioned recap (story 519) plus a 1-3 sentence blurb per team,
      // as JSON - a dozen-team league easily clears the original 600-token
      // budget for the old single-paragraph recap. Sized well above that estimate
      // because client.ts can't zero out gemini-3.6-flash's thinking
      // budget for a structured-output request (see its comment), so
      // unmetered thinking tokens draw from this same pool before the
      // visible answer does.
      maxOutputTokens: 6000,
      responseSchema: RESPONSE_SCHEMA,
    });
  } catch (err) {
    console.error("Gemini report summary generation failed", err);
    return null;
  }
  let parsed: { leagueRecap?: unknown; teamSummaries?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error("Gemini report summary returned invalid JSON", err, raw);
    return null;
  }
  if (!Array.isArray(parsed.teamSummaries)) {
    console.error("Gemini report summary JSON missing expected fields", parsed);
    return null;
  }
  const leagueRecap = toRecapSections(parsed.leagueRecap);
  if (!leagueRecap) console.error("Gemini report summary recap in the wrong shape", parsed.leagueRecap);
  const teamSummaries = (parsed.teamSummaries as Array<{ id?: unknown; summary?: unknown }>)
    .filter((t) => typeof t?.id === "string" && typeof t?.summary === "string")
    .map((t) => ({ id: t.id as string, summary: t.summary as string }));
  return { leagueRecap, teamSummaries };
}

// Scheduled once by convex/infinidraft/draft/status.ts's syncDraftStatus, right when a
// real draft first transitions into status "complete". Best-effort: any
// failure (missing API key, Gemini error, safety block) is caught and
// logged rather than thrown - nothing is waiting synchronously on this,
// and the Report Card's free templated recap
// (src/lib/reportCardSummary.ts) is always there as a fallback.
export const generateReportSummary = internalAction({
  args: {
    draftId: v.id("drafts"),
    week: v.string(),
    scoringConfig: scoringConfigValidator,
  },
  handler: async (ctx, args) => {
    // draftReportSummaries stays keyed on base scoring only (see its schema
    // comment) - deliberately not widened to the full ScoringConfig.
    const scoring = args.scoringConfig.scoring;

    // Guards against a flapping syncDraftStatus (complete -> in_progress ->
    // complete, e.g. a commissioner correction) scheduling a second paid
    // call for a draft that's already got a cached recap.
    const alreadyGenerated: boolean = await ctx.runQuery(
      internal.infinidraft.gemini.reportSummary.hasCachedSummary,
      { draftId: args.draftId, week: args.week, scoring },
    );
    if (alreadyGenerated) return;

    // Ensures (idempotently) that the frozen numbers snapshot this recap
    // will be written against already exists - convex/infinidraft/draft/status.ts also
    // schedules snapshotReportCard directly, but scheduling order between
    // two same-tick jobs isn't guaranteed, and this recap must be built
    // from the exact same snapshot getDraftReportCardPublic will later read, not
    // a separate live computation of its own (see draftReportCardSnapshots'
    // schema comment on why those two can drift).
    await ctx.runMutation(internal.infinidraft.draft.reportCard.snapshotReportCard, args);
    const requestedAt = Date.now();

    const data = await ctx.runQuery(
      internal.infinidraft.draft.reportCard.getReportCardDataForSummary,
      args,
    );
    if (!data) return; // draft not complete, or a mock draft

    // Best-effort like the rest of the recap: without the extra context the
    // prompt still works.
    let context: StoryContext | null = null;
    try {
      context = await ctx.runQuery(internal.infinidraft.gemini.reportSummary.getReportStoryContext, {
        draftId: args.draftId,
      });
    } catch (err) {
      console.error("Report story context failed", err);
    }
    const prompt = buildSummaryPrompt(data, context);
    const teams = storyTeams(data);

    // One call, checked against the data. If anything fails (a player from
    // another roster, money talk in a snake draft, a missing team, far off
    // length), one retry with the problems listed. The best of the two is
    // kept: the newest league recap that passed, and for each team the
    // newest blurb that passed. A team with no passing blurb falls back to
    // the templated text; with no passing league recap, nothing is saved.
    let recap: RecapSections | null = null;
    const passingBlurbs = new Map<string, string>();
    let feedback = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await requestSummaries(prompt + feedback);
      if (!answer) continue;
      // The recap's text gets the same checks as before, plus its shape.
      const answerRecap = answer.leagueRecap;
      const { recapProblems, teamProblems } = validateSummaries(
        {
          leagueRecap: answerRecap ? recapText(answerRecap) : "",
          teamSummaries: answer.teamSummaries,
        },
        teams,
        data.isAuction,
      );
      if (answerRecap) {
        recapProblems.push(...recapShapeProblems(answerRecap));
      } else {
        // Its text checks ran on nothing; the shape is the problem to fix.
        recapProblems.length = 0;
        recapProblems.push("not an intro plus sections of title and points");
      }
      if (answerRecap && recapProblems.length === 0) recap = answerRecap;
      for (const entry of answer.teamSummaries) {
        if (teams.some((team) => team.teamId === entry.id) && !teamProblems.has(entry.id)) {
          passingBlurbs.set(entry.id, entry.summary);
        }
      }
      if (recapProblems.length === 0 && teamProblems.size === 0) break;
      console.warn("Gemini report summary failed checks", {
        recapProblems,
        teamProblems: [...teamProblems],
      });
      feedback = [
        "",
        "",
        "Your last answer had these problems. Fix them and answer again:",
        ...recapProblems.map((problem) => `- leagueRecap: ${problem}`),
        ...[...teamProblems].map(([teamId, problems]) => `- team ${teamId}: ${problems.join("; ")}`),
      ].join("\n");
    }
    if (recap === null) return;

    const teamSummaries = [...passingBlurbs].map(([teamId, summary]) => ({
      teamId: teamId as Id<"seasonTeams">,
      summary,
    }));
    await ctx.runMutation(internal.infinidraft.gemini.reportSummary.saveSummary, {
      draftId: args.draftId,
      week: args.week,
      scoring,
      summary: recapText(recap),
      recap,
      teamSummaries,
      model: MODEL,
      requestedAt,
    });
  },
});
