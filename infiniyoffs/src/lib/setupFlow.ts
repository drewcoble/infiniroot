import type { PlayoffFormat, PresetConfig } from "@playoffRules/format";
import { presetFormat } from "@playoffRules/presets";
import { defaultConfig, savedKind, type Kind } from "./rulesConfig";
import type { SeasonData } from "./seasonData";

// The setup flow's steps and the choices made so far - kept as a draft on
// the server (convex/infiniyoffs/setup.ts) until Review saves them.

export type StepId = "type" | "style" | "schedule" | "teams" | "bonus" | "review" | "invite";

export const STEP_LABELS: Record<StepId, string> = {
  type: "Playoff type",
  style: "Double elimination style",
  schedule: "Schedule",
  teams: "Teams & seeding",
  bonus: "Bonuses",
  review: "Review",
  invite: "Invite",
};

export interface SetupDraft {
  step: StepId;
  kind: Kind;
  // The preset's settings - null for the platform's playoffs or custom.
  config: PresetConfig | null;
}

// Each type's steps - teams before the schedule, since the field size sets
// how many weeks the playoffs take. Following the platform or keeping
// custom rules goes straight to Review; double elimination picks its
// ending first and has no bonuses step (the grand final's bonus is part
// of its style).
export function stepsFor(kind: Kind): StepId[] {
  switch (kind) {
    case "platform":
    case "custom":
      return ["type", "review", "invite"];
    case "doubleElim":
      return ["type", "style", "teams", "schedule", "review", "invite"];
    case "standard":
    case "infiniCup":
      return ["type", "teams", "schedule", "bonus", "review", "invite"];
  }
}

// Where a fresh setup starts: the saved rules if there are any (a re-run
// from Settings), else the platform's.
export function initialDraft(saved: PlayoffFormat | null): SetupDraft {
  return { step: "type", kind: savedKind(saved), config: saved?.preset ?? null };
}

// A draft read back from the server, if it still makes sense.
export function parseDraft(value: unknown): SetupDraft | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Omit<SetupDraft, "kind">> & { kind?: string };
  // Drafts from before the InfiniCup's rename.
  const renamed = (kind: string | undefined) => (kind === "worldCup" ? "infiniCup" : kind);
  // An InfiniCup with no say on the matchup draft is seeded - only saved
  // rules from before seeding was the default keep the draft that way.
  const seeded = (config: Record<string, unknown>) =>
    config.kind === "infiniCup" && config.groupDraft === undefined
      ? { ...config, groupDraft: false }
      : config;
  const draft = {
    ...raw,
    kind: renamed(raw.kind),
    config: raw.config && seeded({ ...raw.config, kind: renamed(raw.config.kind) }),
  } as Partial<SetupDraft>;
  const kinds: Kind[] = ["platform", "standard", "doubleElim", "infiniCup", "custom"];
  if (!draft.kind || !kinds.includes(draft.kind)) return null;
  if (!draft.step || !stepsFor(draft.kind).includes(draft.step)) return null;
  const presetKind = draft.kind === "platform" || draft.kind === "custom" ? null : draft.kind;
  const config = draft.config ?? null;
  if (presetKind !== null && config?.kind !== presetKind) return null;
  return { step: draft.step, kind: draft.kind, config: presetKind ? config : null };
}

// Picking a type: the saved settings if it's the saved type, else that
// type's defaults.
export function withKind(
  draft: SetupDraft,
  kind: Kind,
  data: SeasonData,
  saved: PlayoffFormat | null,
): SetupDraft {
  if (kind === draft.kind) return draft;
  if (kind === "platform" || kind === "custom") return { ...draft, kind, config: null };
  const config = saved?.preset?.kind === kind ? saved.preset : defaultConfig(kind, data, saved);
  return { ...draft, kind, config };
}

// The rules the draft would save.
export function draftFormat(
  draft: SetupDraft,
  teamCount: number,
  saved: PlayoffFormat | null,
): PlayoffFormat | null {
  if (draft.kind === "platform") return null;
  if (draft.kind === "custom" || !draft.config) return saved;
  return presetFormat(draft.config, teamCount);
}
