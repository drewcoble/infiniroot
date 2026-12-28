// Story 493 follow-up (Drew, Dec 26): give the AI report card writeups more
// to work with, and make the app (not the model) decide each team's angle.
// Pure functions over the report card data, so they can be tested without
// a database or a Gemini call. reportSummary.ts builds the prompt from
// these and checks Gemini's answer with validateSummaries.

import { v } from "convex/values";

export interface StoryPick {
  pickId?: string;
  name: string;
  fpid: number;
  position: string;
  // NFL team, e.g. "CIN".
  team: string | null;
  teamId: string;
  price: number;
  slot: number;
  round: number;
  sequence: number;
  isKeeper: boolean;
  surplus: number | null;
  adpSurplus: number | null;
}

export interface StoryTeam {
  teamId: string;
  teamName: string;
  letter: string;
  gradeScore: number;
  positionalRanks: Array<{ category: string; rank: number }>;
  picks: StoryPick[];
}

export type StrategyLabel = "Balanced" | "Hero RB" | "Zero RB" | "Onesies" | "Superflex heavy";

// The snake/linear presets' ideas (story 495), as rules over a team's first
// real picks, so a team's draft can be described the same way the presets
// are. Auction goes by where the budget went instead.
export function closestStrategy(picks: StoryPick[], isAuction: boolean): StrategyLabel {
  const real = picks.filter((pick) => !pick.isKeeper);
  if (real.length === 0) return "Balanced";
  if (isAuction) {
    const total = real.reduce((sum, pick) => sum + pick.price, 0) || 1;
    const share = (position: string) =>
      real.filter((pick) => pick.position === position).reduce((sum, pick) => sum + pick.price, 0) /
      total;
    const qbs = real.filter((pick) => pick.position === "QB");
    const rbPrices = real
      .filter((pick) => pick.position === "RB")
      .map((pick) => pick.price)
      .sort((a, b) => b - a);
    if (qbs.length >= 2 && share("QB") >= 0.3) return "Superflex heavy";
    if (share("QB") + share("TE") >= 0.3) return "Onesies";
    if (share("RB") < 0.15) return "Zero RB";
    if ((rbPrices[0] ?? 0) / total >= 0.25 && (rbPrices[1] ?? 0) / total < 0.1) return "Hero RB";
    return "Balanced";
  }
  const early = [...real].sort((a, b) => a.sequence - b.sequence).slice(0, 4);
  const count = (position: string, list = early) => list.filter((pick) => pick.position === position).length;
  if (count("QB") >= 2) return "Superflex heavy";
  const firstThree = early.slice(0, 3);
  if (count("QB", firstThree) >= 1 && count("TE", firstThree) >= 1) return "Onesies";
  if (count("RB") === 0) return "Zero RB";
  const firstFive = [...real].sort((a, b) => a.sequence - b.sequence).slice(0, 5);
  if (count("RB", early.slice(0, 2)) === 1 && count("RB", firstFive) === 1) return "Hero RB";
  return "Balanced";
}

// The positions of a team's real picks in draft order (the same idea as
// the presets' round strip), first 8 only to keep the prompt lean.
export function roundShape(picks: StoryPick[]): string {
  return [...picks]
    .filter((pick) => !pick.isKeeper)
    .sort((a, b) => a.sequence - b.sequence)
    .slice(0, 8)
    .map((pick) => pick.position)
    .join(" ");
}

export interface TeamFacts {
  stacks: string[];
  handcuffs: string[];
  rookies: string[];
  injured: string[];
}

// Same-NFL-team pairings on one roster: a QB with their pass catchers
// (stacks), and two RBs from one backfield (handcuffs).
export function teamFacts(
  picks: StoryPick[],
  rookieFpids: Set<number>,
  injuredByFpid: Map<number, string>,
): TeamFacts {
  const byNflTeam = new Map<string, StoryPick[]>();
  for (const pick of picks) {
    if (!pick.team) continue;
    byNflTeam.set(pick.team, [...(byNflTeam.get(pick.team) ?? []), pick]);
  }
  const stacks: string[] = [];
  const handcuffs: string[] = [];
  for (const group of byNflTeam.values()) {
    const qb = group.find((pick) => pick.position === "QB");
    const catchers = group.filter((pick) => pick.position === "WR" || pick.position === "TE");
    if (qb && catchers.length > 0) {
      stacks.push(`${qb.name} + ${catchers.map((pick) => pick.name).join(", ")}`);
    }
    const rbs = group.filter((pick) => pick.position === "RB");
    if (rbs.length >= 2) handcuffs.push(rbs.map((pick) => pick.name).join(" + "));
  }
  return {
    stacks,
    handcuffs,
    rookies: picks.filter((pick) => rookieFpids.has(pick.fpid)).map((pick) => pick.name),
    injured: picks
      .filter((pick) => injuredByFpid.has(pick.fpid))
      .map((pick) => `${pick.name} (${injuredByFpid.get(pick.fpid)})`),
  };
}

// Three or more real picks in a row at one position (snake/linear only:
// an auction's nomination order isn't a run). At most three, longest first.
export function positionRuns(allPicks: StoryPick[]): string[] {
  const real = [...allPicks].filter((pick) => !pick.isKeeper).sort((a, b) => a.slot - b.slot);
  const runs: Array<{ position: string; from: number; to: number; length: number }> = [];
  let start = 0;
  for (let i = 1; i <= real.length; i++) {
    if (i === real.length || real[i]!.position !== real[start]!.position) {
      const length = i - start;
      if (length >= 3 && ["QB", "RB", "WR", "TE"].includes(real[start]!.position)) {
        runs.push({ position: real[start]!.position, from: real[start]!.slot, to: real[i - 1]!.slot, length });
      }
      start = i;
    }
  }
  return runs
    .sort((a, b) => b.length - a.length || a.from - b.from)
    .slice(0, 3)
    .map((run) => `${run.length} straight ${run.position}s at picks ${run.from}-${run.to}`);
}

export type HookKind =
  | "strategy"
  | "firstPicks"
  | "stack"
  | "handcuff"
  | "rookies"
  | "injury"
  | "strength"
  | "weakness"
  | "steal"
  | "reach";

export interface Hook {
  kind: HookKind;
  // What the writeup should lead with, in plain words.
  angle: string;
}

// Every angle a team's writeup could lead with, best first.
export function candidateHooks(
  team: StoryTeam,
  facts: TeamFacts,
  strategy: StrategyLabel,
  totalTeams: number,
  isAuction: boolean,
  bestPick: StoryPick | null,
  worstPick: StoryPick | null,
): Hook[] {
  const hooks: Hook[] = [];
  const surplus = (pick: StoryPick) => (isAuction ? pick.surplus : pick.adpSurplus) ?? 0;
  const stealBar = isAuction ? 5 : 6;
  if (bestPick && surplus(bestPick) >= stealBar) {
    hooks.push({ kind: "steal", angle: `the value they got on ${bestPick.name}` });
  }
  if (facts.stacks.length > 0) hooks.push({ kind: "stack", angle: `the ${facts.stacks[0]} stack` });
  if (strategy !== "Balanced") hooks.push({ kind: "strategy", angle: `going ${strategy}` });
  // Skill positions only: "a thin K group" isn't an angle.
  const skillRanks = team.positionalRanks.filter((rank) =>
    ["QB", "RB", "WR", "TE"].includes(rank.category),
  );
  const best = [...skillRanks].sort((a, b) => a.rank - b.rank)[0];
  if (best && best.rank === 1) hooks.push({ kind: "strength", angle: `the league's best ${best.category} group` });
  const worst = [...skillRanks].sort((a, b) => b.rank - a.rank)[0];
  if (worst && totalTeams > 2 && worst.rank >= totalTeams - 1) {
    hooks.push({ kind: "weakness", angle: `a thin ${worst.category} group (${worst.rank} of ${totalTeams})` });
  }
  if (worstPick && surplus(worstPick) <= -stealBar) {
    hooks.push({
      kind: "reach",
      angle: isAuction
        ? `the price they paid for ${worstPick.name}`
        : `how early they took ${worstPick.name}`,
    });
  }
  if (facts.rookies.length >= 2) hooks.push({ kind: "rookies", angle: `betting on rookies (${facts.rookies.join(", ")})` });
  if (facts.injured.length > 0) hooks.push({ kind: "injury", angle: `drafting ${facts.injured[0]} while hurt` });
  if (facts.handcuffs.length > 0) hooks.push({ kind: "handcuff", angle: `owning a backfield (${facts.handcuffs[0]})` });
  const firstPicks = [...team.picks]
    .filter((pick) => !pick.isKeeper)
    .sort((a, b) => a.sequence - b.sequence)
    .slice(0, 2)
    .map((pick) => pick.name);
  if (firstPicks.length > 0) hooks.push({ kind: "firstPicks", angle: `opening with ${firstPicks.join(" and ")}` });
  return hooks;
}

// Gives each team its own lead angle: teams with the fewest options pick
// first, and each takes its best angle whose kind is used least so far, so
// no two teams open the same way unless there's nothing else to say.
export function assignHooks(candidates: Map<string, Hook[]>): Map<string, Hook> {
  const used = new Map<HookKind, number>();
  const order = [...candidates.entries()].sort((a, b) => a[1].length - b[1].length);
  const result = new Map<string, Hook>();
  for (const [teamId, hooks] of order) {
    if (hooks.length === 0) continue;
    let pick = hooks[0]!;
    for (const hook of hooks) {
      if ((used.get(hook.kind) ?? 0) < (used.get(pick.kind) ?? 0)) pick = hook;
    }
    used.set(pick.kind, (used.get(pick.kind) ?? 0) + 1);
    result.set(teamId, pick);
  }
  return result;
}

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

// The league recap's shape (story 519): a short opening line, then a few
// short sections, each a title and one to three bullet points, so it reads
// in a glance on a phone instead of as one long paragraph.
export interface RecapSections {
  intro: string;
  sections: Array<{ title: string; points: string[] }>;
}

// Stored as draftReportSummaries.recap (schema.ts).
export const recapSectionsValidator = v.object({
  intro: v.string(),
  sections: v.array(v.object({ title: v.string(), points: v.array(v.string()) })),
});

// The recap as plain text, for draftReportSummaries.summary (older readers
// and the checks below read text): the intro, then each section as its
// title and points.
export function recapText(recap: RecapSections): string {
  return [
    recap.intro.trim(),
    ...recap.sections.map(
      (section) => `${section.title.trim()}: ${section.points.map((p) => p.trim()).join(" ")}`,
    ),
  ].join("\n\n");
}

// Checks the recap's shape (story 519), alongside validateSummaries' checks
// on its text: a one- or two-sentence intro, two to four sections with
// short titles, and one to three short bullets each.
export function recapShapeProblems(recap: RecapSections): string[] {
  const problems: string[] = [];
  const introWords = wordCount(recap.intro);
  if (introWords < 5 || introWords > 45) problems.push(`intro is ${introWords} words`);
  if (recap.sections.length < 2 || recap.sections.length > 4) {
    problems.push(`${recap.sections.length} sections, not 2-4`);
  }
  recap.sections.forEach((section, index) => {
    const label = `section ${index + 1}`;
    const titleWords = wordCount(section.title);
    if (titleWords < 1 || titleWords > 5) problems.push(`${label} title is ${titleWords} words`);
    if (section.points.length < 1 || section.points.length > 3) {
      problems.push(`${label} has ${section.points.length} points, not 1-3`);
    }
    section.points.forEach((point, pointIndex) => {
      const words = wordCount(point);
      if (words < 4 || words > 35) {
        problems.push(`${label} point ${pointIndex + 1} is ${words} words`);
      }
    });
  });
  return problems;
}
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Checks Gemini's answer against the data before it's saved. Returns the
// problems found (empty when it's fine): a team writeup that names a player
// from another roster, money talk in a snake/linear draft, a missing or
// unknown team, or a writeup far outside the asked-for length.
export function validateSummaries(
  output: { leagueRecap: string; teamSummaries: Array<{ id: string; summary: string }> },
  teams: StoryTeam[],
  isAuction: boolean,
): { recapProblems: string[]; teamProblems: Map<string, string[]> } {
  const recapProblems: string[] = [];
  const teamProblems = new Map<string, string[]>();
  const money = /\$|\bdollars?\b|\bbudget\b|\bbucks\b|\bprices?\b/i;

  const recapWords = wordCount(output.leagueRecap);
  if (recapWords < 60 || recapWords > 320) recapProblems.push(`leagueRecap is ${recapWords} words`);
  if (!isAuction && money.test(output.leagueRecap)) recapProblems.push("leagueRecap mentions money");

  // A player counts as named by their full name, or their capitalized last
  // name (suffixes like Jr. dropped) when no other drafted player shares it.
  // Defenses count only by full name. Fantasy team names are taken out
  // first, so a team called "Hurts Donut" doesn't read as Jalen Hurts.
  const allPicks = teams.flatMap((team) => team.picks);
  const lastNameOf = (name: string) =>
    name
      .replace(/\s+(Jr\.?|Sr\.?|II|III|IV|V)$/i, "")
      .split(" ")
      .slice(-1)[0]!;
  const lastNameCount = new Map<string, number>();
  for (const pick of allPicks) {
    const last = lastNameOf(pick.name);
    lastNameCount.set(last, (lastNameCount.get(last) ?? 0) + 1);
  }
  const namePatterns = allPicks.map((pick) => {
    const last = lastNameOf(pick.name);
    const fullName = `\\b${escapeRegex(pick.name)}(?!\\w)`;
    const canUseLast =
      pick.position !== "DST" && last.length >= 4 && last !== pick.name && lastNameCount.get(last) === 1;
    return {
      teamId: pick.teamId,
      name: pick.name,
      full: new RegExp(fullName, "i"),
      last: canUseLast ? new RegExp(`\\b${escapeRegex(last)}(?!\\w)`) : null,
    };
  });
  const withoutTeamNames = (text: string) =>
    teams.reduce((rest, team) => rest.split(team.teamName).join(" "), text);
  const namesOtherRosters = (text: string, teamId: string | null) =>
    namePatterns
      .filter(({ teamId: owner }) => teamId === null || owner !== teamId)
      .filter(({ full, last }) => full.test(text) || (last !== null && last.test(text)))
      .map(({ name }) => name);

  const seen = new Set<string>();
  for (const entry of output.teamSummaries) {
    const team = teams.find((candidate) => candidate.teamId === entry.id);
    if (!team) continue;
    seen.add(entry.id);
    const problems: string[] = [];
    const words = wordCount(entry.summary);
    if (words < 8 || words > 70) problems.push(`${words} words`);
    if (!isAuction && money.test(entry.summary)) problems.push("mentions money");
    for (const name of namesOtherRosters(withoutTeamNames(entry.summary), team.teamId)) {
      problems.push(`names ${name}, who is on another team`);
    }
    if (problems.length > 0) teamProblems.set(team.teamId, problems);
  }
  for (const team of teams) {
    if (!seen.has(team.teamId)) teamProblems.set(team.teamId, ["missing"]);
  }
  return { recapProblems, teamProblems };
}

// "1 PPR" / "0.5 PPR" / "0 PPR" (Drew's wording, never "Standard").
export function scoringLabel(scoring: "STD" | "HALF" | "PPR"): string {
  return scoring === "PPR" ? "1 PPR" : scoring === "HALF" ? "0.5 PPR" : "0 PPR";
}
