import { keepsDraft, keepsManualGroups } from "@playoffRules/carryOver";
import { stageWeeks, type PlayoffFormat, type PresetConfig } from "@playoffRules/format";
import {
  defaultDoubleElim,
  defaultStandard,
  defaultInfiniCup,
  presetFormat,
  grandFinalFieldSizes,
  infiniCupLayouts,
  infiniCupShape,
  maxWildcards,
  rumbleBracketWeeks,
} from "@playoffRules/presets";
import type { PlayoffRules, SeasonData } from "./seasonData";

// The settings page's playoff types: what each saves as, and what a save
// would throw away.

export type Kind = "platform" | PresetConfig["kind"] | "custom";

export const LAST_WEEK = 18;

export function savedKind(saved: PlayoffFormat | null): Kind {
  return saved === null ? "platform" : (saved.preset?.kind ?? "custom");
}

// The league's usual last regular-season week: the saved rules', else the
// platform's.
export function preferredEnd(data: SeasonData, saved: PlayoffFormat | null): number {
  return (
    saved?.regularSeasonEndWeek ??
    data.platformPlayoffs?.regularSeasonEndWeek ??
    data.platformRegularSeasonEndWeek
  );
}

// The week the final lands in by default - the "if needed" final too.
export const DEFAULT_FINAL_WEEK = 17;

// Starts the playoffs whichever week puts the last game in week 17 - the
// field comes first, the schedule fits it. `base` is any start to measure
// the format's length from (the league's usual one).
export function fitToSeason(config: PresetConfig, teamCount: number, base: number): PresetConfig {
  const format = presetFormat({ ...config, regularSeasonEndWeek: base }, teamCount);
  const last = Math.max(base, ...format.stages.flatMap(stageWeeks));
  const end = Math.max(1, base - (last - DEFAULT_FINAL_WEEK));
  return { ...config, regularSeasonEndWeek: end };
}

// A fresh config for a newly picked type, keeping the saved team count
// where the type has one, its schedule fitted to it.
export function defaultConfig(
  kind: PresetConfig["kind"],
  data: SeasonData,
  saved: PlayoffFormat | null,
): PresetConfig {
  const platform = data.platformPlayoffs;
  const end = preferredEnd(data, saved);
  const teams =
    saved?.preset && "playoffTeams" in saved.preset
      ? saved.preset.playoffTeams
      : platform?.playoffTeamCount || Math.min(6, data.teams.length);
  const config =
    kind === "standard"
      ? defaultStandard(end, teams)
      : kind === "doubleElim"
        ? defaultDoubleElim(end, data.teams.length)
        : defaultInfiniCup(end, data.teams.length);
  return fitToSeason(config, data.teams.length, end);
}

// What saving `next` would throw away, e.g. "the hand-set groups" - null
// for nothing.
export function resetsBySaving(
  rules: PlayoffRules,
  next: PlayoffFormat | null,
): string | null {
  const saved = (rules.format ?? null) as PlayoffFormat | null;
  const lost = [
    rules.drafts.some((draft) => !keepsDraft(saved, next, draft.stageId)) && "the matchup draft",
    rules.manualGroups.some((row) => !keepsManualGroups(saved, next, row.stageId)) &&
      "the hand-set groups",
  ].filter(Boolean);
  return lost.length ? lost.join(" and ") : null;
}

// The format a picked type saves as: the saved one if it's the saved type,
// else that type's defaults.
export function typeFormat(
  kind: Kind,
  data: SeasonData,
  saved: PlayoffFormat | null,
): PlayoffFormat | null {
  if (kind === "platform") return null;
  if (kind === "custom") return saved;
  if (saved?.preset?.kind === kind) return saved;
  return presetFormat(defaultConfig(kind, data, saved), data.teams.length);
}

// Each playoff type in a line, for the type pickers.
export const PLAYOFF_TYPES: {
  kind: Kind;
  label: (data: SeasonData) => string;
  about: (data: SeasonData) => string;
}[] = [
  {
    kind: "platform",
    label: (data) => `Follow ${data.platformName ?? "the platform"}`,
    about: (data) =>
      data.platformPlayoffs?.hasPlayoffs
        ? `Your league's own bracket: ${data.platformPlayoffs.playoffTeamCount} teams from ` +
          `week ${data.platformPlayoffs.regularSeasonEndWeek + 1}.`
        : "Your league's own playoffs, as set on its platform.",
  },
  {
    kind: "standard",
    label: () => "Single elimination",
    about: () => "Single elimination, with byes for the top seeds.",
  },
  {
    kind: "doubleElim",
    label: () => "Double elimination",
    about: () => "Two losses and you're out.",
  },
  {
    kind: "infiniCup",
    label: () => "InfiniCup",
    about: () => "A group stage by seed, then the group leaders play a knockout.",
  },
  { kind: "custom", label: () => "Custom", about: () => "Rules set up by hand." },
];

// Whether a type can be picked: InfiniCup needs a group layout that fits
// (six teams or more); custom only stays as an option for rules already
// set up by hand.
export function typeAllowed(kind: Kind, teamCount: number, current: Kind): boolean {
  if (kind === "custom") return current === "custom";
  return kind !== "infiniCup" || infiniCupLayouts(teamCount).length > 0;
}

export interface FieldOption {
  value: string;
  label: string;
}

const STANDARD_FIELDS = [4, 6, 8, 10, 12];

type Bracketed = Exclude<PresetConfig, { kind: "infiniCup" }>;

// A bracket preset's playoff teams as a toggle value.
export function fieldValue(config: Bracketed): string {
  return String(config.playoffTeams);
}

// The playoff teams a bracket preset can take in a league of `teamCount`,
// for the type cards' toggle - the current one always among them (a single
// elimination of 5, an InfiniRumble of 6). The InfiniCup has its own
// toggles (below).
export function fieldOptions(config: Bracketed, teamCount: number): FieldOption[] {
  const sizes =
    config.kind === "doubleElim" && config.ending === "grandFinal"
      ? grandFinalFieldSizes(teamCount)
      : STANDARD_FIELDS.filter((size) => size <= teamCount);
  const all = sizes.includes(config.playoffTeams) ? sizes : [...sizes, config.playoffTeams];
  return [...all]
    .sort((a, b) => a - b)
    .map((size) => ({ value: String(size), label: String(size) }));
}

// A bracket preset with the playoff teams picked on its toggle.
export function withField(config: Bracketed, value: string): Bracketed {
  const playoffTeams = Number(value);
  if (config.kind === "standard") {
    return { ...config, playoffTeams, wildcards: Math.min(config.wildcards, playoffTeams - 1) };
  }
  // The InfiniRumble's bracket weeks follow its field.
  return config.ending === "grandFinal"
    ? { ...config, playoffTeams }
    : { ...config, playoffTeams, bracketWeeks: rumbleBracketWeeks(playoffTeams) };
}

// ---------------------------------------------------------------- InfiniCup toggles

// How many teams group play can take in a league of `teamCount`.
export function groupPlayCounts(teamCount: number): number[] {
  const counts = infiniCupLayouts(teamCount).map((l) => l.groupCount * l.groupSize);
  return [...new Set(counts)].sort((a, b) => a - b);
}

// The layouts that put `qualifiers` teams in group play.
export function layoutsFor(qualifiers: number, teamCount: number) {
  return infiniCupLayouts(teamCount).filter((l) => l.groupCount * l.groupSize === qualifiers);
}

export interface KnockoutOption {
  teams: number;
  advancePerGroup: number;
  wildcards: number;
}

// Knockout sizes a layout can feed - even ones - each by group winners or
// the top 2 of each group plus points wildcards, the fewest that get there.
export function knockoutOptions(groupCount: number, groupSize: number): KnockoutOption[] {
  const byTeams = new Map<number, KnockoutOption>();
  for (const advancePerGroup of [1, 2]) {
    if (advancePerGroup >= groupSize) continue;
    const most = maxWildcards(groupCount, groupSize, advancePerGroup);
    for (let wildcards = 0; wildcards <= most; wildcards++) {
      const teams = groupCount * advancePerGroup + wildcards;
      const known = byTeams.get(teams);
      // Even, so the knockout bracket has no byes; and at least one group
      // team goes out - else group play decides nothing.
      const real = teams >= 2 && teams % 2 === 0 && teams < groupCount * groupSize;
      if (real && (!known || wildcards < known.wildcards)) {
        byTeams.set(teams, { teams, advancePerGroup, wildcards });
      }
    }
  }
  return [...byTeams.values()].sort((a, b) => a.teams - b.teams);
}

type InfiniCup = Extract<PresetConfig, { kind: "infiniCup" }>;

// A new layout, keeping the knockout's size if it still can be, else the
// closest it can.
export function withLayout(config: InfiniCup, groupCount: number, groupSize: number): InfiniCup {
  const shape = infiniCupShape(config);
  const teams = shape.groupCount * shape.advancePerGroup + shape.wildcards;
  const options = knockoutOptions(groupCount, groupSize);
  const pick =
    options.find((o) => o.teams === teams) ??
    [...options].sort((a, b) => Math.abs(a.teams - teams) - Math.abs(b.teams - teams))[0];
  return {
    ...config,
    groupCount,
    groupSize,
    ...(pick ? { advancePerGroup: pick.advancePerGroup, wildcards: pick.wildcards } : {}),
  };
}

// A new group-play size: groups of four if it splits that way, else the
// current number of groups, else the first layout that fits.
export function withGroupPlay(config: InfiniCup, qualifiers: number, teamCount: number): InfiniCup {
  const layouts = layoutsFor(qualifiers, teamCount);
  const { groupCount } = infiniCupShape(config);
  const layout =
    layouts.find((l) => l.groupSize === 4) ??
    layouts.find((l) => l.groupCount === groupCount) ??
    layouts[0];
  return layout ? withLayout(config, layout.groupCount, layout.groupSize) : config;
}
