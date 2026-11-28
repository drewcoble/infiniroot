import { keepsDraft, keepsManualGroups } from "@playoffRules/carryOver";
import type { PlayoffFormat, PresetConfig } from "@playoffRules/format";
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

// A fresh config for a newly picked type, keeping the saved playoff start
// and team count where the type has them.
export function defaultConfig(
  kind: PresetConfig["kind"],
  data: SeasonData,
  saved: PlayoffFormat | null,
): PresetConfig {
  const platform = data.platformPlayoffs;
  const end =
    saved?.regularSeasonEndWeek ??
    platform?.regularSeasonEndWeek ??
    data.platformRegularSeasonEndWeek;
  const teams =
    saved?.preset && "playoffTeams" in saved.preset
      ? saved.preset.playoffTeams
      : platform?.playoffTeamCount || Math.min(6, data.teams.length);
  switch (kind) {
    case "standard":
      return defaultStandard(end, teams);
    case "doubleElim": {
      // Done by week 18: eight teams' grand final takes six weeks, four
      // teams' four; the Rumble's bracket weeks leave two for it and the
      // final.
      const config = defaultDoubleElim(end, data.teams.length);
      const tooLong = config.playoffTeams === 8 && end + 6 > LAST_WEEK;
      const playoffTeams = tooLong ? 4 : config.playoffTeams;
      return {
        ...config,
        playoffTeams,
        bracketWeeks: Math.max(1, Math.min(4, LAST_WEEK - end - 2)),
      };
    }
    case "infiniCup":
      return defaultInfiniCup(end, data.teams.length);
  }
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
