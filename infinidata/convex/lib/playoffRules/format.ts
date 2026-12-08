// infiniyoffs' playoff format: the regular season's seeding and tiers, then
// a chain of stages (groups, brackets, points races) that each draw their
// teams from the seeds or from earlier stages. Plain data - stored on the
// season's playoffFormats row and evaluated by ./evaluate.ts, on the server
// (current state, odds) and in the browser (what-ifs) alike.

// Ranking rules, applied in order until two teams differ.
export type Tiebreaker =
  | { kind: "winPct" }
  // Raw points scored over these weeks (inclusive) - never seed bonuses.
  | { kind: "pointsFor"; fromWeek: number; toWeek: number }
  | { kind: "pointsAgainst"; fromWeek: number; toWeek: number }
  // Head-to-head record among the tied teams.
  | { kind: "headToHead" }
  // Regular-season seed (lower is better) - the last resort.
  | { kind: "seed" };

export interface Tier {
  name: string;
  // Regular-season seeds, inclusive.
  firstSeed: number;
  lastSeed: number;
}

// Where a stage's teams come from.
export type TeamSource =
  | { from: "seeds"; firstSeed: number; lastSeed: number }
  // The teams that advance out of an earlier stage (group winners, a
  // bracket's champion) - with `place`, only the group stage's teams that
  // finished there in their group (1 = winners, 2 = runners-up).
  | { from: "advancers"; stageId: string; place?: number }
  // Everyone an earlier stage started with but didn't advance.
  | { from: "eliminated"; stageId: string }
  // Every team that isn't one of an earlier stage's entrants (a toilet
  // bowl of everyone who missed the playoffs).
  | { from: "nonEntrants"; stageId: string }
  // The best `count` teams by raw points over these weeks, from these
  // regular-season seeds - wildcards straight from the regular season.
  | {
      from: "pointsLeaders";
      firstSeed: number;
      lastSeed: number;
      count: number;
      fromWeek: number;
      toWeek: number;
    }
  // The best `count` teams by raw points over these weeks, out of every
  // team the listed stages eliminated.
  | {
      from: "wildcards";
      stageIds: string[];
      count: number;
      fromWeek: number;
      toWeek: number;
    };

// Points added to a team's score in a stage's games - by tier (every week
// of the stage), or by seed and round (a bracket's per-round head starts).
export interface Bonus {
  byTier?: Record<string, number>;
  // Seed (1-based, within this stage) -> bonus per round, round 1 first.
  bySeedRound?: Record<number, number[]>;
}

// Groups formed by a matchup draft: the drafter tier's teams pick a draft
// slot, then snake-draft (opponent, week) pairs over draftWeeks - each pick
// puts the opponent in the drafter's group and fixes the group's round
// robin. Then, in each rematch week, every drafter picks a group-mate to
// play again (the other two group-mates play each other).
export interface MatchupDraftFormation {
  kind: "matchupDraft";
  drafterTier: string;
  draftWeeks: number[];
  rematchWeeks: number[];
  snake: boolean;
}

// Groups dealt out by seed in serpentine order (1-2-3-3-2-1-...), each
// playing a round robin over `weeks`.
export interface SerpentineFormation {
  kind: "serpentine";
}

export interface GroupStage {
  kind: "groups";
  id: string;
  name: string;
  entrants: TeamSource[];
  groupCount: number;
  formation: MatchupDraftFormation | SerpentineFormation;
  // Every week the groups play, draft and rematch weeks included.
  weeks: number[];
  bonus?: Bonus;
  ranking: Tiebreaker[];
  // Top this many from each group advance.
  advancePerGroup: number;
}

export interface BracketStage {
  kind: "bracket";
  id: string;
  name: string;
  entrants: TeamSource[];
  // "regularSeason": all entrants seeded by regular-season seed.
  // "sourceOrder": each source in turn, regular-season seed within it - so
  // group winners outrank a wildcard regardless of seed.
  seeding: "regularSeason" | "sourceOrder";
  // Weeks per round, round 1 first. A multi-week round sums its weeks.
  roundWeeks: number[][];
  reseed: boolean;
  bonus?: Bonus;
  // A toilet bowl: the loser of each game moves on.
  loserAdvances?: boolean;
}

// No head-to-head: the top `advance` teams by points over `weeks` move on.
export interface PointsStage {
  kind: "points";
  id: string;
  name: string;
  entrants: TeamSource[];
  weeks: number[];
  bonus?: Bonus;
  advance: number;
}

// Double elimination, ending one of two ways.
//
// "rumble" (absent = this): played as weekly brackets. The unbeaten teams
// play a seeded bracket (the top seeds take round 1's byes in a field
// short of a power of two), or with `reseed` pair off best seed vs worst
// every week; the once-beaten teams pair off best vs worst every week (the
// best seed takes the bye in an odd field). A first loss drops a team to
// the losers' side the next week; a second ends its season.
// Then an InfiniRumble: everyone left plays one week and only the top score
// wins - the last unbeaten team is champion if it's them; otherwise the
// Rumble winner plays that team in a final.
//
// "grandFinal": a fixed winners and losers bracket (see doubleElim.ts) for
// a power-of-two field, then the two brackets' champions meet in the
// final, the winners bracket's champion getting `finalBonus` points. No
// rematch if the losers' champion wins.
//
// Either way, `reseed` re-pairs the winners bracket best seed vs worst
// each round; without it, upset winners keep their place in the bracket.
//
// Ties go to the better seed (in the grand final, the winners' champion).
export interface DoubleElimStage {
  kind: "doubleElim";
  id: string;
  name: string;
  entrants: TeamSource[];
  ending?: "rumble" | "grandFinal";
  // The bracket weeks, before the Rumble or the grand final.
  weeks: number[];
  // The Rumble's week - unused with a grand final (set to finalWeek).
  rumbleWeek: number;
  // The final: with the Rumble, only played if a once-beaten team wins it.
  finalWeek: number;
  finalBonus?: number;
  // Absent = off.
  reseed?: boolean;
  bonus?: Bonus;
}

export type Stage = GroupStage | BracketStage | PointsStage | DoubleElimStage;

// The rules form's settings a format was built from (see presets.ts), so
// the commissioner can reopen and adjust them. Absent = built by hand.
export type PresetConfig =
  | {
      kind: "standard";
      regularSeasonEndWeek: number;
      playoffTeams: number;
      // Of playoffTeams, how many get in on points instead of seed.
      wildcards: number;
      weeksPerRound: 1 | 2;
      reseed: boolean;
      toiletBowl: boolean;
      seeding: "record" | "points";
      // Seed -> bonus per round, round 1 first.
      seedBonus: Record<number, number[]>;
    }
  | {
      kind: "doubleElim";
      regularSeasonEndWeek: number;
      playoffTeams: number;
      // Absent = the InfiniRumble (formats saved before the grand final).
      ending?: "rumble" | "grandFinal";
      // Rumble only: weekly bracket weeks before it. A grand final's weeks
      // follow from the field size.
      bracketWeeks: number;
      // Grand final only: the winners bracket champion's head start.
      finalBonus?: number;
      // Reseed the winners bracket each round. Absent = off (switching it
      // off clears it, so it matches formats saved before it).
      reseed?: boolean | undefined;
      seeding: "record" | "points";
    }
  | {
      kind: "infiniCup";
      regularSeasonEndWeek: number;
      // Weekly group-stage bonus per tier, top tier first.
      tierBonus: number[];
      // The group layout (see presets.ts's infiniCupLayouts) - absent on
      // formats saved before they were options: 3 groups of 4.
      groupCount?: number;
      groupSize?: number;
      // Groups of four only: the top tier drafts its group (else seeded).
      groupDraft?: boolean;
      // Into the knockout: the top this many of each group, plus points
      // wildcards from everyone else in the groups. Absent: 1 and 1.
      advancePerGroup?: number;
      wildcards?: number;
    };

export interface PlayoffFormat {
  preset?: PresetConfig;
  regularSeasonEndWeek: number;
  seeding: Tiebreaker[];
  tiers: Tier[];
  stages: Stage[];
  // The stage whose advancer is the league champion.
  championshipStageId: string;
}

// The matchup draft's recorded choices - the playoffDrafts row, minus ids.
export interface DraftState {
  // Each drafter's chosen draft slot (1-based), chosen in seed order.
  slots: { drafterId: string; slot: number }[];
  picks: { drafterId: string; opponentId: string; week: number }[];
  rematches: { drafterId: string; opponentId: string; week: number }[];
}

export const EMPTY_DRAFT: DraftState = { slots: [], picks: [], rematches: [] };

// A group stage's groups and games set by the commissioner, in place of
// its formation (the draft or the serpentine deal) - the playoffManualGroups
// row, minus ids. The first team listed heads its group. A week with no
// pairs yet is still to be set.
export interface ManualGroups {
  groups: {
    teamIds: string[];
    pairs: { week: number; teamIds: [string, string] }[];
  }[];
}

// Every week a stage plays.
export function stageWeeks(stage: Stage): number[] {
  switch (stage.kind) {
    case "bracket":
      return stage.roundWeeks.flat();
    case "doubleElim":
      return stage.ending === "grandFinal"
        ? [...stage.weeks, stage.finalWeek]
        : [...stage.weeks, stage.rumbleWeek, stage.finalWeek];
    default:
      return stage.weeks;
  }
}

// The InfiniCup preset was saved with kind "worldCup" before its rename -
// formats from then read as the InfiniCup.
export function withCurrentPresetKind(format: PlayoffFormat): PlayoffFormat {
  const preset = format.preset as { kind: string } | undefined;
  if (preset?.kind !== "worldCup") return format;
  return { ...format, preset: { ...preset, kind: "infiniCup" } as PresetConfig };
}
