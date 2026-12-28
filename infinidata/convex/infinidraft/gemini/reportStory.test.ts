import { describe, expect, it } from "vitest";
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
  type Hook,
  type StoryPick,
  type StoryTeam,
} from "./reportStory";

let sequence = 0;
function pick(
  teamId: string,
  name: string,
  position: string,
  extra: Partial<StoryPick> = {},
): StoryPick {
  sequence++;
  return {
    name,
    fpid: sequence,
    position,
    team: null,
    teamId,
    price: 1,
    slot: sequence,
    round: 1,
    sequence,
    isKeeper: false,
    surplus: 0,
    adpSurplus: 0,
    ...extra,
  };
}

function team(teamId: string, picks: StoryPick[], extra: Partial<StoryTeam> = {}): StoryTeam {
  return {
    teamId,
    teamName: `Team ${teamId}`,
    letter: "B",
    gradeScore: 50,
    positionalRanks: [],
    picks,
    ...extra,
  };
}

describe("closestStrategy", () => {
  it("reads snake picks like the presets", () => {
    const zeroRb = ["WR", "WR", "QB", "WR", "TE", "RB"].map((p, i) => pick("a", `P${i}`, p));
    expect(closestStrategy(zeroRb, false)).toBe("Zero RB");
    const onesies = ["RB", "TE", "QB", "WR"].map((p, i) => pick("a", `P${i}`, p));
    expect(closestStrategy(onesies, false)).toBe("Onesies");
    const heroRb = ["RB", "WR", "WR", "WR", "WR"].map((p, i) => pick("a", `P${i}`, p));
    expect(closestStrategy(heroRb, false)).toBe("Hero RB");
    const superflex = ["QB", "RB", "QB", "WR"].map((p, i) => pick("a", `P${i}`, p));
    expect(closestStrategy(superflex, false)).toBe("Superflex heavy");
    const balanced = ["RB", "WR", "RB", "WR"].map((p, i) => pick("a", `P${i}`, p));
    expect(closestStrategy(balanced, false)).toBe("Balanced");
  });

  it("reads an auction by where the money went", () => {
    const zeroRb = [
      pick("a", "W1", "WR", { price: 60 }),
      pick("a", "W2", "WR", { price: 50 }),
      pick("a", "R1", "RB", { price: 10 }),
      pick("a", "Q1", "QB", { price: 10 }),
    ];
    expect(closestStrategy(zeroRb, true)).toBe("Zero RB");
    const heroRb = [
      pick("a", "R1", "RB", { price: 60 }),
      pick("a", "W1", "WR", { price: 50 }),
      pick("a", "W2", "WR", { price: 40 }),
      pick("a", "R2", "RB", { price: 5 }),
    ];
    expect(closestStrategy(heroRb, true)).toBe("Hero RB");
  });

  it("ignores keepers", () => {
    const picks = [pick("a", "K", "RB", { isKeeper: true }), ...["WR", "WR", "QB", "WR"].map((p, i) => pick("a", `P${i}`, p))];
    expect(closestStrategy(picks, false)).toBe("Zero RB");
  });
});

describe("story facts", () => {
  it("finds stacks, handcuffs, rookies and injured players", () => {
    const picks = [
      pick("a", "Joe Burrow", "QB", { team: "CIN" }),
      pick("a", "Ja'Marr Chase", "WR", { team: "CIN" }),
      pick("a", "Bijan Robinson", "RB", { team: "ATL" }),
      pick("a", "Tyler Allgeier", "RB", { team: "ATL" }),
    ];
    const facts = teamFacts(picks, new Set([picks[3]!.fpid]), new Map([[picks[2]!.fpid, "Questionable"]]));
    expect(facts.stacks).toEqual(["Joe Burrow + Ja'Marr Chase"]);
    expect(facts.handcuffs).toEqual(["Bijan Robinson + Tyler Allgeier"]);
    expect(facts.rookies).toEqual(["Tyler Allgeier"]);
    expect(facts.injured).toEqual(["Bijan Robinson (Questionable)"]);
  });

  it("finds position runs of three or more", () => {
    const picks = ["RB", "TE", "TE", "TE", "WR", "QB"].map((p, i) => pick(`t${i}`, `P${i}`, p, { slot: 40 + i }));
    expect(positionRuns(picks)).toEqual(["3 straight TEs at picks 41-43"]);
  });

  it("shapes the first eight real picks", () => {
    const picks = ["RB", "WR", "QB", "TE", "WR", "RB", "WR", "RB", "K"].map((p, i) => pick("a", `P${i}`, p));
    expect(roundShape(picks)).toBe("RB WR QB TE WR RB WR RB");
  });

  it("words scoring Drew's way", () => {
    expect(scoringLabel("PPR")).toBe("1 PPR");
    expect(scoringLabel("HALF")).toBe("0.5 PPR");
    expect(scoringLabel("STD")).toBe("0 PPR");
  });
});

describe("assignHooks", () => {
  it("gives each team a different lead angle when it can", () => {
    const hooks = (kinds: Hook["kind"][]) => kinds.map((kind) => ({ kind, angle: kind }));
    const result = assignHooks(
      new Map([
        ["a", hooks(["steal", "strategy", "firstPicks"])],
        ["b", hooks(["steal", "stack", "firstPicks"])],
        ["c", hooks(["steal", "firstPicks"])],
        ["d", hooks(["firstPicks"])],
      ]),
    );
    const kinds = ["a", "b", "c", "d"].map((id) => result.get(id)!.kind);
    expect(new Set(kinds).size).toBe(4);
    expect(result.get("d")!.kind).toBe("firstPicks");
  });

  it("offers each team angles from its own data", () => {
    const picks = [pick("a", "Joe Burrow", "QB", { team: "CIN" }), pick("a", "Ja'Marr Chase", "WR", { team: "CIN" })];
    const facts = teamFacts(picks, new Set(), new Map());
    const hooks = candidateHooks(
      team("a", picks, { positionalRanks: [{ category: "QB", rank: 1 }] }),
      facts,
      "Onesies",
      10,
      false,
      null,
      null,
    );
    expect(hooks.map((hook) => hook.kind)).toEqual(["stack", "strategy", "strength", "firstPicks"]);
  });
});

describe("validateSummaries", () => {
  const teams = [
    team("a", [pick("a", "Ja'Marr Chase", "WR"), pick("a", "Bijan Robinson", "RB")]),
    team("b", [pick("b", "Saquon Barkley", "RB"), pick("b", "Joe Burrow", "QB")]),
  ];
  const recap = Array(100).fill("word").join(" ");
  const blurb = (text: string) => `${text} ${Array(12).fill("word").join(" ")}`;

  it("passes a clean answer", () => {
    const result = validateSummaries(
      {
        leagueRecap: recap,
        teamSummaries: [
          { id: "a", summary: blurb("Chase and Bijan, let's gooooooo.") },
          { id: "b", summary: blurb("Saquon carries this one.") },
        ],
      },
      teams,
      false,
    );
    expect(result.recapProblems).toEqual([]);
    expect([...result.teamProblems]).toEqual([]);
  });

  it("flags a player from another roster, money in a snake draft, and a missing team", () => {
    const result = validateSummaries(
      {
        leagueRecap: `${recap} for $40`,
        teamSummaries: [{ id: "a", summary: blurb("Stole Barkley for a few bucks.") }],
      },
      teams,
      false,
    );
    expect(result.recapProblems).toEqual(["leagueRecap mentions money"]);
    expect(result.teamProblems.get("a")).toEqual(["mentions money", "names Saquon Barkley, who is on another team"]);
    expect(result.teamProblems.get("b")).toEqual(["missing"]);
  });

  it("doesn't mistake ordinary words, team names or a team's defense for players", () => {
    const named = [
      team("a", [pick("a", "Jordan Love", "QB"), pick("a", "Kansas City Chiefs", "DST")], { teamName: "Hurts Donut" }),
      team("b", [pick("b", "Jalen Hurts", "QB"), pick("b", "Marvin Harrison Jr.", "WR")]),
    ];
    const result = validateSummaries(
      {
        leagueRecap: recap,
        teamSummaries: [
          { id: "a", summary: blurb("Hurts Donut will love this Chiefs stack, young and loud.") },
          { id: "b", summary: blurb("Hurts to Harrison, let's gooooooo.") },
        ],
      },
      named,
      false,
    );
    expect([...result.teamProblems]).toEqual([]);
  });

  it("still catches a name with a suffix, by full name or last name", () => {
    const named = [
      team("a", [pick("a", "Jordan Love", "QB")]),
      team("b", [pick("b", "Marvin Harrison Jr.", "WR")]),
    ];
    const full = validateSummaries(
      { leagueRecap: recap, teamSummaries: [{ id: "a", summary: blurb("Love throws to Marvin Harrison Jr. now?") }, { id: "b", summary: blurb("Fine.") }] },
      named,
      false,
    );
    expect(full.teamProblems.get("a")).toEqual(["names Marvin Harrison Jr., who is on another team"]);
    const last = validateSummaries(
      { leagueRecap: recap, teamSummaries: [{ id: "a", summary: blurb("Love wishes Harrison were here.") }, { id: "b", summary: blurb("Fine.") }] },
      named,
      false,
    );
    expect(last.teamProblems.get("a")).toEqual(["names Marvin Harrison Jr., who is on another team"]);
  });

  it("allows dollars in an auction and flags writeups far off length", () => {
    const result = validateSummaries(
      {
        leagueRecap: "Too short.",
        teamSummaries: [
          { id: "a", summary: blurb("Chase for $60.") },
          { id: "b", summary: "Short." },
        ],
      },
      teams,
      true,
    );
    expect(result.recapProblems).toEqual(["leagueRecap is 2 words"]);
    expect(result.teamProblems.get("a")).toBeUndefined();
    expect(result.teamProblems.get("b")).toEqual(["1 words"]);
  });
});

describe("recap sections (story 519)", () => {
  const point = (words: number) => Array.from({ length: words }, (_, i) => `word${i}`).join(" ");
  const good = {
    intro: "The Tomb ran away with this draft while everyone else panicked.",
    sections: [
      { title: "Best hauls", points: [point(12), point(15)] },
      { title: "Rough days", points: [point(10)] },
    ],
  };

  it("passes a short intro and two to four sections of one to three points", () => {
    expect(recapShapeProblems(good)).toEqual([]);
  });

  it("flags a long intro, too many sections, empty or crowded sections and long points", () => {
    expect(
      recapShapeProblems({
        intro: point(50),
        sections: [
          { title: "One", points: [] },
          { title: "A title that is far too long", points: [point(8), point(8), point(8), point(8)] },
          { title: "Three", points: [point(40)] },
          { title: "Four", points: [point(8)] },
          { title: "Five", points: [point(8)] },
        ],
      }),
    ).toEqual([
      "intro is 50 words",
      "5 sections, not 2-4",
      "section 1 has 0 points, not 1-3",
      "section 2 title is 7 words",
      "section 2 has 4 points, not 1-3",
      "section 3 point 1 is 40 words",
    ]);
  });

  it("flattens to text with each section's title, for the text checks and older readers", () => {
    expect(
      recapText({
        intro: " Big day. ",
        sections: [{ title: "Steals", points: ["Alpha got Bijan late.", "Bravo too."] }],
      }),
    ).toBe("Big day.\n\nSteals: Alpha got Bijan late. Bravo too.");
  });
});
