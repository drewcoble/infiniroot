import { bracketRoundCount } from "./bracketMath";
import { grandFinalBracketWeeks } from "./doubleElim";
import { roundRobinWeeks } from "./serpentine";
import type { PlayoffFormat, PresetConfig, TeamSource, Tiebreaker } from "./format";

// The commissioner's rules form: each preset's settings (PresetConfig)
// build a complete PlayoffFormat, stored with the settings so the form can
// reopen them.

function seedingRules(seeding: "record" | "points", endWeek: number): Tiebreaker[] {
  const points: Tiebreaker = { kind: "pointsFor", fromWeek: 1, toWeek: endWeek };
  return seeding === "points" ? [points] : [{ kind: "winPct" }, points];
}

function consecutiveRounds(firstWeek: number, count: number, weeksPerRound = 1): number[][] {
  return Array.from({ length: count }, (_, round) =>
    Array.from({ length: weeksPerRound }, (_, w) => firstWeek + round * weeksPerRound + w),
  );
}

type StandardConfig = Extract<PresetConfig, { kind: "standard" }>;

export function defaultStandard(
  regularSeasonEndWeek: number,
  playoffTeams: number,
): StandardConfig {
  return {
    kind: "standard",
    regularSeasonEndWeek,
    playoffTeams,
    wildcards: 0,
    weeksPerRound: 1,
    reseed: false,
    toiletBowl: false,
    seeding: "record",
    seedBonus: {},
  };
}

// A single-elimination bracket of the top seeds (byes to the best), with
// optional points wildcards, reseeding, two-week rounds, per-seed bonuses,
// and a toilet bowl for everyone else.
export function standardFormat(config: StandardConfig, teamCount: number): PlayoffFormat {
  const end = config.regularSeasonEndWeek;
  const rounds = bracketRoundCount(config.playoffTeams);
  const firstWeek = end + 1;
  const bySeed = config.playoffTeams - config.wildcards;
  const entrants: TeamSource[] = [{ from: "seeds", firstSeed: 1, lastSeed: bySeed }];
  if (config.wildcards > 0) {
    entrants.push({
      from: "pointsLeaders",
      firstSeed: bySeed + 1,
      lastSeed: teamCount,
      count: config.wildcards,
      fromWeek: 1,
      toWeek: end,
    });
  }
  const bonus = Object.fromEntries(
    Object.entries(config.seedBonus).filter(([, perRound]) => perRound.some((b) => b !== 0)),
  );
  const format: PlayoffFormat = {
    preset: config,
    regularSeasonEndWeek: end,
    seeding: seedingRules(config.seeding, end),
    tiers: [],
    stages: [
      {
        kind: "bracket",
        id: "championship",
        name: "Championship",
        entrants,
        // Wildcards seed after every team that got in by seed.
        seeding: config.wildcards > 0 ? "sourceOrder" : "regularSeason",
        roundWeeks: consecutiveRounds(firstWeek, rounds, config.weeksPerRound),
        reseed: config.reseed,
        ...(Object.keys(bonus).length ? { bonus: { bySeedRound: bonus } } : {}),
      },
    ],
    championshipStageId: "championship",
  };
  const bowlTeams = teamCount - config.playoffTeams;
  if (config.toiletBowl && bowlTeams >= 2) {
    const bowlRounds = Math.min(bracketRoundCount(bowlTeams), rounds);
    format.stages.push({
      kind: "bracket",
      id: "toiletBowl",
      name: "Toilet Bowl",
      entrants: [{ from: "nonEntrants", stageId: "championship" }],
      seeding: "regularSeason",
      roundWeeks: consecutiveRounds(
        firstWeek + (rounds - bowlRounds) * config.weeksPerRound,
        bowlRounds,
        config.weeksPerRound,
      ),
      reseed: false,
      loserAdvances: true,
    });
  }
  return format;
}

// The platform's playoffs as a format - a standard bracket by record.
export function standardBracket(opts: {
  teamCount: number;
  regularSeasonEndWeek: number;
  playoffTeams: number;
}): PlayoffFormat {
  const format = standardFormat(
    defaultStandard(opts.regularSeasonEndWeek, opts.playoffTeams),
    opts.teamCount,
  );
  delete format.preset;
  return format;
}

type InfiniCupConfig = Extract<PresetConfig, { kind: "infiniCup" }>;

const TIER_NAMES = ["S", "A", "B", "C", "D", "E"];

export interface InfiniCupLayout {
  groupCount: number;
  groupSize: number;
}

// The group layouts a league of `teamCount` can play: 2-4 groups of 3-6,
// the top seeds filling them and at most four teams left out.
export function infiniCupLayouts(teamCount: number): InfiniCupLayout[] {
  const layouts: InfiniCupLayout[] = [];
  for (let groupCount = 2; groupCount <= 4; groupCount++) {
    for (let groupSize = 3; groupSize <= 6; groupSize++) {
      const qualifiers = groupCount * groupSize;
      if (qualifiers <= teamCount && teamCount - qualifiers <= 4) {
        layouts.push({ groupCount, groupSize });
      }
    }
  }
  return layouts;
}

// A config's layout and knockout, defaults filled in.
export function infiniCupShape(config: InfiniCupConfig) {
  const groupCount = config.groupCount ?? 3;
  const groupSize = config.groupSize ?? 4;
  return {
    groupCount,
    groupSize,
    // Only groups of four can be drafted: three picks, then a rematch.
    groupDraft: groupSize === 4 && (config.groupDraft ?? true),
    advancePerGroup: config.advancePerGroup ?? 1,
    wildcards: config.wildcards ?? 1,
  };
}

// Points wildcards that can join a layout's knockout: up to three, from
// group teams that didn't advance, keeping the knockout at eight or fewer.
export function maxWildcards(groupCount: number, groupSize: number, advance: number): number {
  const advancers = groupCount * advance;
  return Math.max(0, Math.min(3, groupCount * groupSize - advancers, 8 - advancers));
}

// The most groups of four that fit (3 in a 12-team league), else the
// first layout that does - seeded, group winners, with wildcards filling
// the knockout out to a power of two.
export function defaultInfiniCup(regularSeasonEndWeek = 11, teamCount = 12): InfiniCupConfig {
  const layouts = infiniCupLayouts(teamCount);
  const layout =
    [...layouts].reverse().find((l) => l.groupSize === 4) ??
    layouts[0] ?? { groupCount: 3, groupSize: 4 };
  const fill = 2 ** Math.ceil(Math.log2(layout.groupCount)) - layout.groupCount;
  return {
    kind: "infiniCup",
    regularSeasonEndWeek,
    tierBonus: layout.groupSize === 4 ? [15, 10, 5, 0] : Array<number>(layout.groupSize).fill(0),
    groupCount: layout.groupCount,
    groupSize: layout.groupSize,
    // Seeded, not drafted - simpler to set up.
    groupDraft: false,
    advancePerGroup: 1,
    wildcards: Math.min(fill, maxWildcards(layout.groupCount, layout.groupSize, 1)),
  };
}

// Tiers by seed - one per group position, each as many seeds as there are
// groups (S/A/B/C, three each, for 3 groups of 4). Groups are dealt out by
// seed and play a round robin (see serpentine.ts) - groups of four then a
// seeded rematch week. Formats saved before that was the default can
// still have the S teams draft groups of four instead (weeks 1-3, then
// pick a rematch). Then the top of each group, plus any points wildcards,
// play a knockout.
export function infiniCupFormat(
  config: InfiniCupConfig = defaultInfiniCup(),
  teamCount = 12,
): PlayoffFormat {
  const end = config.regularSeasonEndWeek;
  const shape = infiniCupShape(config);
  const { groupCount, groupSize, advancePerGroup, wildcards } = shape;
  const qualifiers = Math.min(groupCount * groupSize, teamCount);
  const tiers = Array.from({ length: groupSize }, (_, i) => ({
    name: TIER_NAMES[i] ?? `T${i + 1}`,
    firstSeed: i * groupCount + 1,
    lastSeed: (i + 1) * groupCount,
  }));
  // Drafted groups of four: three drafted weeks and a rematch. Seeded: a
  // round robin (byes in an odd group) - groups of four adding a seeded
  // rematch week, best seed vs worst again.
  const groupWeekCount = shape.groupDraft || groupSize === 4 ? 4 : roundRobinWeeks(groupSize);
  const groupWeeks = Array.from({ length: groupWeekCount }, (_, i) => end + 1 + i);
  const lastGroupWeek = end + groupWeekCount;
  const pointsThroughGroups = { fromWeek: 1, toWeek: lastGroupWeek };
  const byTier = Object.fromEntries(tiers.map((tier, i) => [tier.name, config.tierBonus[i] ?? 0]));
  const entrants: TeamSource[] =
    advancePerGroup === 1
      ? [{ from: "advancers", stageId: "groups" }]
      : Array.from({ length: advancePerGroup }, (_, i) => ({
          from: "advancers" as const,
          stageId: "groups",
          place: i + 1,
        }));
  if (wildcards > 0) {
    entrants.push({
      from: "wildcards",
      stageIds: ["groups"],
      count: wildcards,
      ...pointsThroughGroups,
    });
  }
  const knockoutTeams = groupCount * advancePerGroup + wildcards;
  return {
    preset: config,
    regularSeasonEndWeek: end,
    seeding: seedingRules("record", end),
    tiers,
    stages: [
      {
        kind: "groups",
        id: "groups",
        name: "Group Stage",
        entrants: [{ from: "seeds", firstSeed: 1, lastSeed: qualifiers }],
        groupCount,
        formation: shape.groupDraft
          ? {
              kind: "matchupDraft",
              drafterTier: "S",
              draftWeeks: groupWeeks.slice(0, 3),
              rematchWeeks: groupWeeks.slice(3),
              snake: true,
            }
          : { kind: "serpentine" },
        weeks: groupWeeks,
        ...(Object.values(byTier).some((b) => b !== 0) ? { bonus: { byTier } } : {}),
        ranking: [{ kind: "winPct" }, { kind: "pointsFor", ...pointsThroughGroups }],
        advancePerGroup,
      },
      {
        kind: "bracket",
        id: "knockout",
        name: "Knockout",
        entrants,
        seeding: "sourceOrder",
        roundWeeks: consecutiveRounds(lastGroupWeek + 1, bracketRoundCount(knockoutTeams)),
        reseed: false,
      },
    ],
    championshipStageId: "knockout",
  };
}

type DoubleElimConfig = Extract<PresetConfig, { kind: "doubleElim" }>;

// The grand-final version by default: the biggest power-of-two field of
// eight or fewer, no head start for the winners bracket champion.
export function defaultDoubleElim(
  regularSeasonEndWeek: number,
  teamCount: number,
): DoubleElimConfig {
  return {
    kind: "doubleElim",
    regularSeasonEndWeek,
    playoffTeams: teamCount >= 8 ? 8 : 4,
    ending: "grandFinal",
    // Used if it's switched to the InfiniRumble.
    bracketWeeks: rumbleBracketWeeks(teamCount >= 8 ? 8 : 4),
    // Off until the commissioner switches it on (10 then).
    finalBonus: 0,
    seeding: "record",
  };
}

// The InfiniRumble's bracket weeks by default: every week until one would
// leave a team sitting out (an odd field on either side) - that week is the
// Rumble instead. Eight teams: three weeks, then four in the Rumble.
export function rumbleBracketWeeks(playoffTeams: number): number {
  let unbeaten = playoffTeams;
  let onceBeaten = 0;
  let weeks = 0;
  while (unbeaten > 1 && unbeaten % 2 === 0 && onceBeaten % 2 === 0) {
    weeks++;
    onceBeaten = onceBeaten / 2 + unbeaten / 2;
    unbeaten /= 2;
  }
  return Math.max(1, weeks);
}

// Field sizes the grand-final version takes: 4, 8 or 16, up to the league.
export function grandFinalFieldSizes(teamCount: number): number[] {
  return [4, 8, 16].filter((size) => size <= teamCount);
}

// The top seeds in a double elimination (see format.ts's DoubleElimStage):
// a fixed bracket and a grand final, or weekly brackets, then the Royal
// Rumble the week after, then a final if a once-beaten team wins it.
export function doubleElimFormat(config: DoubleElimConfig): PlayoffFormat {
  const end = config.regularSeasonEndWeek;
  const grandFinal = config.ending === "grandFinal";
  const bracketWeeks = grandFinal
    ? grandFinalBracketWeeks(config.playoffTeams)
    : config.bracketWeeks;
  const weeks = Array.from({ length: bracketWeeks }, (_, i) => end + 1 + i);
  const afterBracket = end + bracketWeeks + 1;
  return {
    preset: config,
    regularSeasonEndWeek: end,
    seeding: seedingRules(config.seeding, end),
    tiers: [],
    stages: [
      {
        kind: "doubleElim",
        id: "doubleElim",
        name: "Double Elimination",
        entrants: [{ from: "seeds", firstSeed: 1, lastSeed: config.playoffTeams }],
        weeks,
        ...(grandFinal
          ? {
              ending: "grandFinal" as const,
              rumbleWeek: afterBracket,
              finalWeek: afterBracket,
              finalBonus: config.finalBonus ?? 0,
              ...(config.reseed ? { reseed: true } : {}),
            }
          : { rumbleWeek: afterBracket, finalWeek: afterBracket + 1 }),
      },
    ],
    championshipStageId: "doubleElim",
  };
}

export function presetFormat(config: PresetConfig, teamCount: number): PlayoffFormat {
  switch (config.kind) {
    case "standard":
      return standardFormat(config, teamCount);
    case "doubleElim":
      return doubleElimFormat(config);
    case "infiniCup":
      return infiniCupFormat(config, teamCount);
  }
}
