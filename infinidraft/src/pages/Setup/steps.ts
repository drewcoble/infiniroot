import type { Doc } from "@infinidata/dataModel";
import type { DraftTypeFormat } from "../../types";

// Story 473's guided league setup: one question per screen, grouped into
// numbered sections (the "Step 4 of 8" line) the way the design draws it.
// Mirrors convex/infinidraft/draft/setup.ts's DRAFT_SETUP_STEPS, plus
// "connect", which runs before a league exists.

export type SetupStepId =
  | "connect"
  | "type"
  | "teams"
  | "scoring"
  | "draftType"
  | "roster"
  | "budget"
  | "order"
  | "start"
  | "keeperRules"
  | "pickKeepers"
  | "strategy"
  | "review";

export type SetupSectionId =
  | "connect"
  | "basics"
  | "roster"
  | "budgetOrder"
  | "start"
  | "keepers"
  | "strategy"
  | "review";

export const SECTION_TITLES: Record<SetupSectionId, string> = {
  connect: "Connect",
  basics: "Basics",
  roster: "Roster",
  budgetOrder: "Budget and order",
  start: "Start time",
  keepers: "Keepers",
  strategy: "Strategy",
  review: "Review",
};

const STEP_SECTION: Record<SetupStepId, SetupSectionId> = {
  connect: "connect",
  type: "basics",
  teams: "basics",
  scoring: "basics",
  draftType: "basics",
  roster: "roster",
  budget: "budgetOrder",
  order: "budgetOrder",
  start: "start",
  keeperRules: "keepers",
  pickKeepers: "keepers",
  strategy: "strategy",
  review: "review",
};

const ALL_STEPS: SetupStepId[] = [
  "connect",
  "type",
  "teams",
  "scoring",
  "draftType",
  "roster",
  "budget",
  "order",
  "start",
  "keeperRules",
  "pickKeepers",
  "strategy",
  "review",
];

export interface SetupContext {
  draftType: DraftTypeFormat;
  // Only Keeper leagues get the keepers steps (Drew, Dec 22).
  isKeeperLeague: boolean;
}

export function setupContextOf(
  season: Pick<Doc<"seasons">, "draftType" | "leagueType" | "useKeepers">,
): SetupContext {
  return {
    draftType: season.draftType ?? "auction",
    isKeeperLeague: leagueKindOf(season) === "keeper",
  };
}

// Which steps this league gets, in order. Auctions get the budget step;
// keeper leagues get the two keepers steps. Strategy is auction only for
// now: snake/linear strategies arrive with story 495's snake presets.
export function visibleSteps(ctx: SetupContext): SetupStepId[] {
  return ALL_STEPS.filter((step) => {
    if (step === "budget") return ctx.draftType === "auction";
    if (step === "keeperRules" || step === "pickKeepers") {
      return ctx.isKeeperLeague;
    }
    // TODO(sc-495): show for snake/linear once snake presets exist.
    if (step === "strategy") return ctx.draftType === "auction";
    return true;
  });
}

export function sectionOf(step: SetupStepId): SetupSectionId {
  return STEP_SECTION[step];
}

// The sections this league's steps fall in, in order - "Step N of M".
export function visibleSections(ctx: SetupContext): SetupSectionId[] {
  const sections: SetupSectionId[] = [];
  for (const step of visibleSteps(ctx)) {
    const section = STEP_SECTION[step];
    if (!sections.includes(section)) sections.push(section);
  }
  return sections;
}

export function nextStep(
  ctx: SetupContext,
  step: SetupStepId,
): SetupStepId | null {
  const steps = visibleSteps(ctx);
  const index = steps.indexOf(step);
  return index >= 0 && index < steps.length - 1 ? steps[index + 1]! : null;
}

export function previousStep(
  ctx: SetupContext,
  step: SetupStepId,
): SetupStepId | null {
  const steps = visibleSteps(ctx);
  const index = steps.indexOf(step);
  return index > 0 ? steps[index - 1]! : null;
}

export function isSetupStepId(value: unknown): value is SetupStepId {
  return typeof value === "string" && (ALL_STEPS as string[]).includes(value);
}

// The step to open: the one asked for if this league has it, else the
// saved one, else the first after connect.
export function resolveStep(
  ctx: SetupContext,
  requested: SetupStepId | undefined,
  saved: string | undefined,
): SetupStepId {
  const steps = visibleSteps(ctx);
  if (requested && steps.includes(requested)) return requested;
  if (isSetupStepId(saved) && steps.includes(saved)) return saved;
  return "type";
}

export type LeagueKind = "redraft" | "keeper" | "dynasty" | "guillotine";

// Mirrors convex/infinidraft/draft/setup.ts's leagueKindOf: the League Type
// choice read back from leagueType + useKeepers (absent useKeepers means
// on, for leagues from before setup existed).
export function leagueKindOf(
  season: Pick<Doc<"seasons">, "leagueType" | "useKeepers">,
): LeagueKind {
  if (season.leagueType === "dynasty") return "dynasty";
  if (season.leagueType === "guillotine") return "guillotine";
  return season.useKeepers !== false ? "keeper" : "redraft";
}

// Whether a league still needs to finish setup: it started setup (a saved
// step) and hasn't finished. Leagues from before setup existed have
// neither field and open straight to the draft.
export function needsSetup(
  season: Pick<Doc<"seasons">, "draftSetupStep" | "draftSetupCompletedAt">,
): boolean {
  return (
    season.draftSetupStep !== undefined &&
    season.draftSetupCompletedAt === undefined
  );
}
