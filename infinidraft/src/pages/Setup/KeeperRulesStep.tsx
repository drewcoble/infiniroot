import { useState } from "react";
import { useMutation } from "convex/react";
import {
  ActionIcon,
  Button,
  Group,
  Menu,
  SegmentedControl,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import { Plus, X } from "lucide-react";
import { api } from "@infinidata/api";
import { CountStepper, EditableNumberStepper } from "@shared/NumberStepper";
import { glassMenuProps } from "@shared/glassClasses";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { DEFAULT_KEEPER_RULES } from "../../constants/leagueSettings";
import {
  computeKeeperCost,
  computeKeeperCostRound,
  type KeeperRules,
} from "../../lib/keeperCost";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { SetupFooter, StepError } from "./SetupChrome";
import { useStepSave, type StepProps } from "./stepSave";

// Keeper leagues only (design S10). Each row is a plain sentence with one
// value to change, so rules like "2x last year's price, $10 minimum, $8 if
// undrafted" or "1st keeper 1x, 2nd 1.5x, 3rd 2x" read simply. Built on the
// existing keeperRules fields (schema.ts), plus story 473's per-keeper
// multipliers and max price. The cost follows the draft type with no
// switch (Drew, Dec 23): auctions in dollars, snake and linear in rounds.
// Position/player tiers stay in Options' keeper rules panel.

type CostKind = "times" | "plus" | "set";

// extraAdd keeps a formula like "2x + $3" (set in Options) whole: this
// screen shows it as "x 2" plus a "Then add" row.
function costKindOf(rules: KeeperRules): {
  kind: CostKind;
  amount: number;
  extraAdd: number;
} {
  const { multiplier, flatAdd } = rules.defaultFormula;
  if (multiplier === 0) return { kind: "set", amount: flatAdd, extraAdd: 0 };
  if (multiplier === 1 && flatAdd > 0) return { kind: "plus", amount: flatAdd, extraAdd: 0 };
  return { kind: "times", amount: multiplier, extraAdd: flatAdd };
}

function Row({
  label,
  children,
  onRemove,
}: {
  label: string;
  children: React.ReactNode;
  onRemove?: () => void;
}) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm">
      <Text size="sm" style={{ flex: 1 }}>
        {label}
      </Text>
      <Group gap={4} wrap="nowrap">
        {children}
        {onRemove && (
          <ActionIcon variant="subtle" aria-label={`Remove ${label}`} onClick={onRemove}>
            <X size={16} />
          </ActionIcon>
        )}
      </Group>
    </Group>
  );
}

const DEFAULT_ORDER_MULTIPLIERS = [1, 1.5, 2];

export function KeeperRulesStep({ league, header, onBack, onNext }: StepProps) {
  const isAuction = (league.season.draftType ?? "auction") === "auction";
  const lastRound = Math.max(expandRosterSlots(league.season.rosterSlots).length, 1);
  const initial: KeeperRules = league.season.keeperRules ?? DEFAULT_KEEPER_RULES;
  const initialCost = costKindOf(initial);
  const initialRound = initial.defaultRoundFormula ?? { roundsEarlier: 1 };

  // A league's first time here starts at 3 keepers; a saved "no limit"
  // stays no limit.
  const [maxKeepers, setMaxKeepers] = useState<number | undefined>(
    league.season.keeperRules ? initial.maxKeepersPerTeam : 3,
  );
  const [maxYears, setMaxYears] = useState<number | undefined>(
    initial.maxConsecutiveYears,
  );
  const [costKind, setCostKind] = useState<CostKind>(initialCost.kind);
  const [costAmount, setCostAmount] = useState<number>(initialCost.amount);
  const [extraAdd, setExtraAdd] = useState<number>(initialCost.extraAdd);
  const [minimumCost, setMinimumCost] = useState<number | undefined>(
    initial.defaultFormula.minimumCost,
  );
  const [undraftedCost, setUndraftedCost] = useState<number | undefined>(
    initial.defaultFormula.undraftedCost,
  );
  const [maxCost, setMaxCost] = useState<number | undefined>(initial.maxCost);
  const [orderMultipliers, setOrderMultipliers] = useState<number[] | undefined>(
    initial.keeperOrderMultipliers && initial.keeperOrderMultipliers.length > 0
      ? initial.keeperOrderMultipliers
      : undefined,
  );
  const [roundsEarlier, setRoundsEarlier] = useState(initialRound.roundsEarlier);
  const [minimumRound, setMinimumRound] = useState<number | undefined>(
    initialRound.minimumRound,
  );
  const [undraftedRound, setUndraftedRound] = useState<number | undefined>(
    initialRound.undraftedRound,
  );

  const setKeeperRules = useMutation(api.infinidraft.draft.keeperRules.setKeeperRules);
  const { saving, error, run } = useStepSave(onNext);

  const defaultFormula = {
    multiplier: costKind === "times" ? costAmount : costKind === "plus" ? 1 : 0,
    flatAdd: costKind === "times" ? extraAdd : costAmount,
    ...(minimumCost !== undefined ? { minimumCost } : {}),
    ...(undraftedCost !== undefined ? { undraftedCost } : {}),
  };
  const roundFormula = {
    roundsEarlier,
    ...(minimumRound !== undefined ? { minimumRound } : {}),
    ...(undraftedRound !== undefined ? { undraftedRound } : {}),
  };

  // The per-keeper rows follow the keeper limit (3 when there's none).
  const toggleOrderMultipliers = (on: boolean) => {
    if (!on) {
      setOrderMultipliers(undefined);
      return;
    }
    const count = Math.max(maxKeepers ?? 3, 1);
    setOrderMultipliers(
      Array.from(
        { length: count },
        (_, i) => DEFAULT_ORDER_MULTIPLIERS[i] ?? 2 + (i - 2) * 0.5,
      ),
    );
  };

  const save = async () => {
    // Tiers, limits and fields this screen doesn't show stay as they are.
    // trackConsecutiveYears is derived server-side (setKeeperRules) and
    // isn't accepted from the client.
    const {
      keeperOrderMultipliers: _old,
      maxCost: _oldMax,
      trackConsecutiveYears: _track,
      ...rest
    } = initial;
    void _old;
    void _oldMax;
    void _track;
    // Per-keeper multipliers only apply to a plain "x last year's price".
    const perKeeper = costKind === "times" && extraAdd === 0 ? orderMultipliers : undefined;
    const rules: KeeperRules = {
      ...rest,
      costMode: isAuction ? "dollar" : "round",
      defaultFormula: isAuction ? defaultFormula : initial.defaultFormula,
      ...(isAuction ? {} : { defaultRoundFormula: roundFormula }),
      ...(isAuction && perKeeper ? { keeperOrderMultipliers: perKeeper } : {}),
      ...(isAuction && maxCost !== undefined ? { maxCost } : {}),
    };
    delete rules.maxKeepersPerTeam;
    delete rules.maxConsecutiveYears;
    if (maxKeepers !== undefined) rules.maxKeepersPerTeam = maxKeepers;
    if (maxYears !== undefined) rules.maxConsecutiveYears = maxYears;
    await setKeeperRules({ seasonId: league.season._id, keeperRules: rules });
  };

  // "How that plays out": three sample players under these rules (the
  // first keeper's multiplier when each extra keeper costs more).
  const showPerKeeper = costKind === "times" && extraAdd === 0;
  const previewFormula =
    orderMultipliers && showPerKeeper
      ? { ...defaultFormula, multiplier: orderMultipliers[0] ?? 1 }
      : defaultFormula;
  const preview = isAuction
    ? [
        { label: "Drafted at $20", cost: computeKeeperCost(previewFormula, 20, maxCost) },
        { label: "Drafted at $3", cost: computeKeeperCost(previewFormula, 3, maxCost) },
        { label: "Not drafted", cost: computeKeeperCost(previewFormula, undefined, maxCost) },
      ].map((row) => ({
        label: row.label,
        // No rule for it: $1, the same fallback Pick keepers uses.
        value: `$${row.cost ?? 1}`,
      }))
    : [
        { label: "Went in round 5", cost: computeKeeperCostRound(roundFormula, 5) },
        { label: "Went in round 1", cost: computeKeeperCostRound(roundFormula, 1) },
        { label: "Not drafted", cost: computeKeeperCostRound(roundFormula, undefined) },
      ].map((row) => ({
        label: row.label,
        // No rule for it: the last round, the same fallback Pick keepers uses.
        value: `Round ${row.cost ?? lastRound}`,
      }));

  return (
    <Stack gap="lg">
      {header("How do keepers work?")}
      <div className={glass.card} style={{ padding: 16, gap: 14 }}>
        <Row label="Keepers per team">
          <CountStepper
            value={maxKeepers}
            onChange={setMaxKeepers}
            min={1}
            max={15}
            nullable
            placeholder="No limit"
            label="Keepers per team"
          />
        </Row>
        <Row label="Keep a player up to (years)">
          <CountStepper
            value={maxYears}
            onChange={setMaxYears}
            min={1}
            max={10}
            nullable
            placeholder="No limit"
            label="Years a player can be kept"
          />
        </Row>
      </div>

      <div className={glass.card} style={{ padding: 16, gap: 14 }}>
        <Text fw={600}>What a keeper costs</Text>
        {isAuction ? (
          <>
            <Row label="Last year's price">
              <SegmentedControl
                size="xs"
                value={costKind}
                onChange={(value) => {
                  const kind = value as CostKind;
                  setCostKind(kind);
                  setCostAmount(kind === "times" ? 2 : 5);
                  setExtraAdd(0);
                }}
                data={[
                  { label: "×", value: "times" },
                  { label: "+", value: "plus" },
                  { label: "Set", value: "set" },
                ]}
                aria-label="How the cost is worked out"
              />
              <EditableNumberStepper
                value={costAmount}
                onChange={(value) => setCostAmount(value ?? 0)}
                min={0}
                step={costKind === "times" ? 0.5 : 1}
                {...(costKind === "times" ? {} : { prefix: "$" })}
              />
            </Row>
            {costKind === "times" && extraAdd > 0 && (
              <Row label="Then add" onRemove={() => setExtraAdd(0)}>
                <EditableNumberStepper
                  value={extraAdd}
                  onChange={(value) => setExtraAdd(value ?? 0)}
                  min={0}
                  prefix="$"
                />
              </Row>
            )}
            <Row label="Never less than">
              <EditableNumberStepper
                value={minimumCost}
                onChange={setMinimumCost}
                min={0}
                prefix="$"
              />
            </Row>
            <Row label="Not drafted last year">
              <EditableNumberStepper
                value={undraftedCost}
                onChange={setUndraftedCost}
                min={0}
                prefix="$"
              />
            </Row>
            {maxCost !== undefined && (
              <Row label="Never more than" onRemove={() => setMaxCost(undefined)}>
                <EditableNumberStepper
                  value={maxCost}
                  onChange={(value) => setMaxCost(value ?? 1)}
                  min={1}
                  prefix="$"
                />
              </Row>
            )}
            {showPerKeeper && (
            <Switch
              label="Each extra keeper costs more"
              description="Replaces the multiplier above for each keeper, in the order a team adds them."
              checked={orderMultipliers !== undefined}
              onChange={(event) => toggleOrderMultipliers(event.currentTarget.checked)}
            />
            )}
            {showPerKeeper && orderMultipliers?.map((multiplier, index) => (
              <Row key={index} label={`Keeper ${index + 1}: last year's price ×`}>
                <EditableNumberStepper
                  value={multiplier}
                  onChange={(value) =>
                    setOrderMultipliers((prev) =>
                      prev?.map((m, i) => (i === index ? (value ?? 1) : m)),
                    )
                  }
                  min={0}
                  step={0.5}
                />
              </Row>
            ))}
            {maxCost === undefined && (
              <Menu {...glassMenuProps}>
                <Menu.Target>
                  <Button
                    variant="subtle"
                    size="xs"
                    leftSection={<Plus size={14} />}
                    w="fit-content"
                  >
                    Add a rule
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => setMaxCost(50)}>Max price</Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </>
        ) : (
          <>
            <Row label="Rounds earlier than last year">
              <CountStepper
                value={roundsEarlier}
                onChange={(value) => setRoundsEarlier(value ?? 0)}
                min={0}
                max={10}
                label="Rounds earlier"
              />
            </Row>
            <Row label="Never earlier than round">
              <CountStepper
                value={minimumRound}
                onChange={setMinimumRound}
                min={1}
                max={lastRound}
                nullable
                placeholder="1"
                label="Earliest round"
              />
            </Row>
            <Row label="Not drafted last year: round">
              <CountStepper
                value={undraftedRound}
                onChange={setUndraftedRound}
                min={1}
                max={lastRound}
                nullable
                placeholder="Last round"
                label="Round for an undrafted player"
              />
            </Row>
          </>
        )}
      </div>

      <div className={glass.card} style={{ padding: 16, gap: 10 }}>
        <span className={glass.sectionLabel}>How that plays out</span>
        {preview.map((row) => (
          <Group key={row.label} justify="space-between">
            <Text size="sm" c="dimmed">
              {row.label}
            </Text>
            <Text size="sm" fw={700}>
              {row.value}
            </Text>
          </Group>
        ))}
      </div>

      <StepError error={error} />
      <SetupFooter onBack={onBack} loading={saving} onPrimary={() => void run(save)} />
    </Stack>
  );
}
