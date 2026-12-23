import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Box, Group, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import { positionColorOrDefault } from "@shared/positionColors";
import {
  BUDGET_PRESETS,
  DEFAULT_OVERSPEND_BEHAVIOR,
  generatePresetAmounts,
  type BudgetPreset,
} from "../../lib/budgetPresets";
import { categoryForSlot } from "../../lib/budgetCategories";
import { expandRosterSlots, type RosterSlotCounts } from "../../lib/rosterSlots";
import { resolveTeamSalaryCap } from "../../lib/teamBudget";
import {
  offeredSnakePreset,
  snakePresetRounds,
  snakePresetsFor,
  type LeanPosition,
  type SnakePreset,
} from "../../lib/snakePresets";
import { ChoiceList, SetupFooter, StepError } from "./SetupChrome";
import { useStepSave, type StepProps } from "./stepSave";
import { matchPreset } from "./summaries";

type Choice = BudgetPreset | "own";

// The design's short preset blurbs (S12).
const PRESET_BLURBS: Record<BudgetPreset, string> = {
  starsAndScrubs: "A few elite starters, cheap depth.",
  balanced: "Spread evenly across starters.",
  zeroRb: "Skip pricey RBs, load up on WRs.",
  heroRb: "One star RB, then WRs.",
  superflexHeavy: "Pay up for QBs to fill the superflex.",
};

const SHAPE_GROUPS = ["QB", "RB", "WR", "TE", "Other"] as const;
type ShapeGroup = (typeof SHAPE_GROUPS)[number];

// Where a preset's budget goes, by position group - the bar each choice
// shows, so the strategy reads as a shape instead of a table of dollars.
function presetShape(
  amounts: Record<string, number>,
  rosterSlots: RosterSlotCounts,
): Record<ShapeGroup, number> {
  const shares: Record<ShapeGroup, number> = { QB: 0, RB: 0, WR: 0, TE: 0, Other: 0 };
  for (const slot of expandRosterSlots(rosterSlots)) {
    const category = categoryForSlot(slot);
    const group: ShapeGroup =
      category === "QB" || category === "RB" || category === "WR" || category === "TE"
        ? category
        : "Other";
    shares[group] += amounts[slot.key] ?? 0;
  }
  return shares;
}

function ShapeBar({ shape }: { shape: Record<ShapeGroup, number> }) {
  const total = SHAPE_GROUPS.reduce((sum, g) => sum + shape[g], 0) || 1;
  return (
    <Group gap={2} wrap="nowrap" style={{ borderRadius: 6, overflow: "hidden" }} aria-hidden="true">
      {SHAPE_GROUPS.map((group) => (
        <Box
          key={group}
          h={10}
          bg={group === "Other" ? "gray.6" : positionColorOrDefault(group)}
          style={{ width: `${(shape[group] / total) * 100}%` }}
        />
      ))}
    </Group>
  );
}

// Auctions get the budget presets (S12); snake and linear get the round
// presets (S13, story 495).
export function StrategyStep(props: StepProps) {
  return (props.league.season.draftType ?? "auction") === "auction" ? (
    <AuctionStrategyStep {...props} />
  ) : (
    <SnakeStrategyStep {...props} />
  );
}

// Auctions (design S12): the existing budget presets, saved as your budget
// plan.
function AuctionStrategyStep({ league, header, onBack, onNext }: StepProps) {
  const seasonId = league.season._id;
  const plan = useQuery(api.infinidraft.draft.plan.getBudgetPlan, { seasonId });
  const upsertBudgetPlan = useMutation(api.infinidraft.draft.plan.upsertBudgetPlan);
  const { saving, error, run } = useStepSave(onNext);
  const matched = plan === undefined ? undefined : matchPreset(league, plan?.amounts);
  // A plan of your own (built in Options) stays an option, picked by
  // default, so this step never overwrites it unasked.
  const hasOwnPlan = !!plan && matched === null;
  const saved: Choice | null | undefined = hasOwnPlan ? "own" : matched;
  const [choice, setChoice] = useState<Choice | null>(null);
  const selected: Choice = choice ?? saved ?? "balanced";

  const selfTeam = league.teams.find((team) => team.isSelf);
  const cap = resolveTeamSalaryCap(selfTeam, league.season.salaryCap);
  const hasSuperflex = league.season.rosterSlots.SUPERFLEX > 0;
  const options = useMemo(
    () =>
      BUDGET_PRESETS.filter((p) => hasSuperflex || p.value !== "superflexHeavy").map(
        (p) => ({
          value: p.value,
          label: p.label,
          amounts: generatePresetAmounts(p.value, league.season.rosterSlots, cap),
        }),
      ),
    [hasSuperflex, league.season.rosterSlots, cap],
  );
  const selectedAmounts =
    selected === "own" ? plan?.amounts : options.find((o) => o.value === selected)?.amounts;

  return (
    <Stack gap="lg">
      {header(
        "Pick a strategy",
        "Shows where your budget goes. Change it any time in Options.",
      )}
      <ChoiceList
        label="Strategy"
        value={selected}
        onChange={setChoice}
        options={[
          ...(hasOwnPlan
            ? [
                {
                  value: "own" as const,
                  title: "Keep my own plan",
                  description: "The budget plan you built in Options.",
                },
              ]
            : []),
          ...options.map((o) => ({
            value: o.value,
            title: o.label,
            description: PRESET_BLURBS[o.value],
          })),
        ]}
      />
      {selectedAmounts && (
        <Stack gap={6}>
          <ShapeBar shape={presetShape(selectedAmounts, league.season.rosterSlots)} />
          <Group gap="md">
            {SHAPE_GROUPS.map((group) => (
              <Text key={group} size="xs" c="dimmed">
                {group === "Other" ? "K, DST, bench" : group}: $
                {presetShape(selectedAmounts, league.season.rosterSlots)[group]}
              </Text>
            ))}
          </Group>
        </Stack>
      )}
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        primaryLabel="Review"
        loading={saving}
        disabled={plan === undefined}
        onPrimary={() =>
          void run(async () => {
            if (selected === saved || selected === "own" || !selectedAmounts) return;
            await upsertBudgetPlan({
              seasonId,
              amounts: selectedAmounts,
              overspendBehavior: plan?.overspendBehavior ?? DEFAULT_OVERSPEND_BEHAVIOR,
            });
          })
        }
      />
    </Stack>
  );
}

// One square per round, colored by the position that round leans toward
// (design S13), so a preset reads as a shape instead of a list.
export function RoundStrip({ rounds }: { rounds: LeanPosition[] }) {
  return (
    // Spans, since this sits inside the choice's button.
    <Box component="span" mt={8} aria-hidden="true" style={{ display: "flex", gap: 2 }}>
      {rounds.map((position, index) => (
        <Box
          component="span"
          key={index}
          h={12}
          bg={leanColor(position)}
          style={{ display: "block", flex: 1, minWidth: 3, borderRadius: 3 }}
        />
      ))}
    </Box>
  );
}

const LEAN_LEGEND: LeanPosition[] = ["QB", "RB", "WR", "TE", "UPSIDE", "K", "DST"];
const LEAN_LABEL: Partial<Record<LeanPosition, string>> = { UPSIDE: "QB/TE upside" };

// The late upside swing has no position of its own, so it takes the
// bench color.
function leanColor(position: LeanPosition) {
  return positionColorOrDefault(position === "UPSIDE" ? "BENCH" : position);
}

// Snake and linear (design S13, story 495): which position each round
// leans toward. Saved as the draft's snake strategy; feeds pick
// suggestions (story 471), never autopick.
function SnakeStrategyStep({ league, header, onBack, onNext }: StepProps) {
  const seasonId = league.season._id;
  const saved = useQuery(api.infinidraft.draft.setup.getSnakeStrategy, { seasonId });
  const setSnakeStrategy = useMutation(api.infinidraft.draft.setup.setSnakeStrategy);
  const { saving, error, run } = useStepSave(onNext);
  const [choice, setChoice] = useState<SnakePreset | null>(null);
  const slots = league.season.rosterSlots;
  const options = snakePresetsFor(slots);
  // A saved preset this roster no longer offers counts as not picked.
  const offered = saved === undefined ? undefined : offeredSnakePreset(saved, slots);
  const selected: SnakePreset = choice ?? offered ?? "balanced";
  const roundCount = expandRosterSlots(slots).length;
  const used = new Set(options.flatMap((o) => snakePresetRounds(o.value, slots)));

  return (
    <Stack gap="lg">
      {header(
        "Pick a strategy",
        "Which position each round leans toward. Feeds pick suggestions, not autopick.",
      )}
      <ChoiceList
        label="Strategy"
        value={selected}
        onChange={setChoice}
        options={options.map((o) => ({
          value: o.value,
          title: o.label,
          description: o.blurb,
          extra: <RoundStrip rounds={snakePresetRounds(o.value, slots)} />,
        }))}
      />
      <Group justify="space-between" gap="xs">
        <Text size="xs" c="dimmed">
          Round 1
        </Text>
        <Group gap="sm">
          {LEAN_LEGEND.filter((position) => used.has(position)).map((position) => (
            <Group key={position} gap={4} wrap="nowrap">
              <Box w={10} h={10} bg={leanColor(position)} style={{ borderRadius: 2 }} />
              <Text size="xs" c="dimmed">
                {LEAN_LABEL[position] ?? position}
              </Text>
            </Group>
          ))}
        </Group>
        <Text size="xs" c="dimmed">
          Round {roundCount}
        </Text>
      </Group>
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        primaryLabel="Review"
        loading={saving}
        disabled={saved === undefined}
        onPrimary={() =>
          void run(async () => {
            if (selected === offered) return;
            await setSnakeStrategy({ seasonId, strategy: selected });
          })
        }
      />
    </Stack>
  );
}
