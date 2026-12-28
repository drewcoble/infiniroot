import { useQuery } from "convex/react";
import { api } from "@infinidata/api";
import {
  BUDGET_PRESETS,
  generatePresetAmounts,
  type BudgetPreset,
} from "../../lib/budgetPresets";
import { formatDraftStart } from "../../lib/draftStart";
import { SNAKE_PRESETS, offeredSnakePreset } from "../../lib/snakePresets";
import { resolveTeamSalaryCap } from "../../lib/teamBudget";
import { leagueKindOf, type SetupSectionId } from "./steps";
import type { SetupLeague } from "./useSetupLeague";

// Which preset a saved plan is, if it still matches one exactly.
export function matchPreset(
  league: SetupLeague,
  amounts: Record<string, number> | undefined,
): BudgetPreset | null {
  if (!amounts) return null;
  const selfTeam = league.teams.find((team) => team.isSelf);
  const cap = resolveTeamSalaryCap(selfTeam, league.season.salaryCap);
  for (const { value } of BUDGET_PRESETS) {
    const preset = generatePresetAmounts(value, league.season.rosterSlots, cap);
    const keys = Object.keys(preset);
    if (
      keys.length === Object.keys(amounts).length &&
      keys.every((key) => preset[key] === amounts[key])
    ) {
      return value;
    }
  }
  return null;
}

export const KIND_LABEL = {
  redraft: "Redraft",
  keeper: "Keeper",
  dynasty: "Dynasty",
  guillotine: "Guillotine",
} as const;

export const SCORING_LABEL = { PPR: "1 PPR", HALF: "0.5 PPR", STD: "0 PPR" } as const;

export const DRAFT_TYPE_LABEL = { auction: "Auction", snake: "Snake", linear: "Linear" } as const;

// One-line summaries of each section, for the review screen and the
// desktop rail.
export function useSetupSummaries(
  league: SetupLeague,
): Partial<Record<SetupSectionId, string>> & { order: string; keepersLeft: number } {
  const seasonId = league.season._id;
  const season = league.season;
  const isAuction = (season.draftType ?? "auction") === "auction";
  const kind = leagueKindOf(season);
  const nomination = useQuery(
    api.infinidraft.draft.nominationOrder.getNominationConfig,
    isAuction ? { seasonId } : "skip",
  );
  const draftOrder = useQuery(
    api.infinidraft.draft.draftOrder.getDraftOrderConfig,
    isAuction ? "skip" : { seasonId },
  );
  const picks = useQuery(
    api.infinidraft.draft.picks.listDraftPicks,
    kind === "keeper" ? { seasonId } : "skip",
  );
  const plan = useQuery(
    api.infinidraft.draft.plan.getBudgetPlan,
    isAuction ? { seasonId } : "skip",
  );
  const snakeStrategy = useQuery(
    api.infinidraft.draft.setup.getSnakeStrategy,
    isAuction ? "skip" : { seasonId },
  );

  const slots = season.rosterSlots;
  const bench = slots.BENCH;
  const starters = Object.values(slots).reduce((sum, n) => sum + n, 0) - bench;
  const orderSet = isAuction
    ? (nomination?.nominationOrder?.length ?? 0) > 0
    : (draftOrder?.draftOrder?.length ?? 0) > 0;
  const keepersByTeam = new Map<string, number>();
  for (const pick of picks ?? []) {
    if (pick.isKeeper) {
      keepersByTeam.set(pick.teamId, (keepersByTeam.get(pick.teamId) ?? 0) + 1);
    }
  }
  const maxKeepers = season.keeperRules?.maxKeepersPerTeam;
  const teamsDone = league.teams.filter((team) => {
    const count = keepersByTeam.get(team._id) ?? 0;
    return count > 0 && (maxKeepers === undefined || count >= maxKeepers);
  }).length;
  const preset = isAuction ? matchPreset(league, plan?.amounts) : null;

  return {
    connect: league.provider ?? "Set up by hand",
    basics: `${KIND_LABEL[kind]} · ${season.teamCount} teams · ${SCORING_LABEL[season.scoring]} · ${DRAFT_TYPE_LABEL[season.draftType ?? "auction"]}`,
    roster:
      kind === "dynasty" && (season.taxiSlots ?? 0) > 0
        ? `${starters} starters · ${bench} bench · ${season.taxiSlots} taxi`
        : `${starters} starters · ${bench} bench`,
    budgetOrder: isAuction ? `$${season.salaryCap} each` : orderSet ? "Order set" : "",
    start:
      season.draftScheduledStartAt !== undefined
        ? formatDraftStart(season.draftScheduledStartAt)
        : "Set later",
    ...(kind === "keeper"
      ? {
          keepers: `${maxKeepers !== undefined ? `${maxKeepers} per team · ` : ""}${teamsDone} of ${league.teams.length} teams done`,
        }
      : {}),
    strategy: isAuction
      ? preset
        ? (BUDGET_PRESETS.find((p) => p.value === preset)?.label ?? "")
        : plan
          ? "Your own plan"
          : "Not picked"
      : offeredSnakePreset(snakeStrategy, slots)
        ? (SNAKE_PRESETS.find((p) => p.value === snakeStrategy)?.label ?? "")
        : "Not picked",
    order: orderSet
      ? "Set by you"
      : league.provider
        ? `Pulled from ${league.provider} when the lobby opens`
        : "Not set",
    keepersLeft: kind === "keeper" ? league.teams.length - teamsDone : 0,
  };
}

