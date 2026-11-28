import { keepsDraft, keepsManualGroups } from "@playoffRules/carryOver";
import { stageWeeks, type PlayoffFormat, type PresetConfig } from "@playoffRules/format";
import {
  defaultDoubleElim,
  defaultStandard,
  defaultInfiniCup,
  presetFormat,
  infiniCupLayouts,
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

// Starts the playoffs at the league's usual week, or as much earlier as it
// takes to finish by week 18 - the field comes first, the schedule fits it.
export function fitToSeason(
  config: PresetConfig,
  teamCount: number,
  preferred: number,
): PresetConfig {
  const format = presetFormat({ ...config, regularSeasonEndWeek: preferred }, teamCount);
  const last = Math.max(preferred, ...format.stages.flatMap(stageWeeks));
  const end = Math.max(1, preferred - Math.max(0, last - LAST_WEEK));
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
