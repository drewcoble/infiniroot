import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  ActionIcon,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { ChevronDown, ChevronUp, Shuffle } from "lucide-react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { SetupFooter, StepError } from "./SetupChrome";
import { leagueKindOf } from "./steps";
import { useStepSave, type StepProps } from "./stepSave";
import { useSaveSeasonFields } from "./useSetupLeague";

const BUDGET_PRESETS = [100, 200, 500, 1000];

// Auctions only. No platform shares budgets, so it's always set here.
export function BudgetStep({ league, header, onBack, onNext }: StepProps) {
  const [budget, setBudget] = useState<number>(league.season.salaryCap);
  const save = useSaveSeasonFields();
  const { saving, error, run } = useStepSave(onNext);
  return (
    <Stack gap="lg">
      {header(
        "Auction budget",
        league.provider
          ? `${league.provider} doesn't share budgets, so set yours here.`
          : undefined,
      )}
      <Text size="sm" fw={600}>
        Each team starts with
      </Text>
      <EditableNumberStepper
        value={budget}
        onChange={(value) => setBudget(value ?? 1)}
        min={1}
        max={10000}
        step={10}
        prefix="$"
      />
      <SegmentedControl
        value={BUDGET_PRESETS.includes(budget) ? String(budget) : ""}
        onChange={(value) => setBudget(Number(value))}
        data={BUDGET_PRESETS.map((amount) => ({
          label: `$${amount.toLocaleString()}`,
          value: String(amount),
        }))}
        fullWidth
      />
      <Text size="sm" c="dimmed">
        Every team gets the same budget. Keeper costs come out of it, and the
        lowest bid is $1.
      </Text>
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={budget < 1}
        onPrimary={() =>
          void run(async () => {
            if (budget !== league.season.salaryCap) {
              await save(league.season, { salaryCap: budget });
            }
          })
        }
      />
    </Stack>
  );
}

type OrderMode = "wait" | "set";

// The nomination order (auction) or draft order (snake/linear). A platform
// league can leave it to be pulled in when the lobby opens (story 497
// builds the pull); either way every team is listed, never "+N more"
// (Drew, Dec 22).
export function OrderStep({ league, header, onBack, onNext }: StepProps) {
  const seasonId = league.season._id;
  const isAuction = (league.season.draftType ?? "auction") === "auction";
  const nominationConfig = useQuery(
    api.infinidraft.draft.nominationOrder.getNominationConfig,
    isAuction ? { seasonId } : "skip",
  );
  const draftOrderConfig = useQuery(
    api.infinidraft.draft.draftOrder.getDraftOrderConfig,
    isAuction ? "skip" : { seasonId },
  );
  const setNominationOrder = useMutation(
    api.infinidraft.draft.nominationOrder.setNominationOrder,
  );
  const clearNominationOrder = useMutation(
    api.infinidraft.draft.nominationOrder.clearNominationOrder,
  );
  const setDraftOrder = useMutation(api.infinidraft.draft.draftOrder.setDraftOrder);
  const clearDraftOrder = useMutation(
    api.infinidraft.draft.draftOrder.clearDraftOrder,
  );
  const { saving, error, run } = useStepSave(onNext);

  const savedOrder = isAuction
    ? nominationConfig?.nominationOrder
    : draftOrderConfig?.draftOrder;
  const loaded = isAuction
    ? nominationConfig !== undefined
    : draftOrderConfig !== undefined;

  // A snake or linear keeper places each keeper in a pick of the draft
  // order, so a keeper league sets the order now instead of waiting.
  const mustSet = !isAuction && leagueKindOf(league.season) === "keeper";
  const canWait = !!league.provider && !mustSet;
  const [mode, setMode] = useState<OrderMode>(canWait ? "wait" : "set");
  const [order, setOrder] = useState<Id<"seasonTeams">[]>(() =>
    league.teams.map((team) => team._id),
  );
  const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (!loaded || initialized) return;
    if (savedOrder && savedOrder.length > 0) {
      setOrder(savedOrder);
      setMode("set");
    }
    setInitialized(true);
  }, [loaded, initialized, savedOrder]);

  const teamById = new Map(league.teams.map((team) => [team._id, team]));
  const move = (index: number, delta: number) => {
    setOrder((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };
  const shuffle = () => {
    setOrder((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [next[i], next[j]] = [next[j]!, next[i]!];
      }
      return next;
    });
  };

  const title = isAuction ? "Nomination order" : "Draft order";
  const subtitle = mustSet
    ? "Keepers take a pick in the draft order, so set it now."
    : league.provider
    ? `Set it now, or we'll pull it in when your lobby opens. ${league.provider} usually shares it 15 to 30 minutes before the draft.`
    : undefined;

  const save = async () => {
    if (mode === "wait" && canWait) {
      if (savedOrder && savedOrder.length > 0) {
        if (isAuction) await clearNominationOrder({ seasonId });
        else await clearDraftOrder({ seasonId });
      }
      return;
    }
    if (isAuction) {
      await setNominationOrder({
        seasonId,
        teamIds: order,
        mode: nominationConfig?.nominationOrderMode ?? "linear",
      });
    } else {
      await setDraftOrder({ seasonId, teamIds: order });
    }
  };

  return (
    <Stack gap="lg">
      {header(title, subtitle)}
      {canWait && (
        <SegmentedControl
          value={mode}
          onChange={(value) => setMode(value as OrderMode)}
          data={[
            { label: `Wait for ${league.provider}`, value: "wait" },
            { label: "Set it myself", value: "set" },
          ]}
          fullWidth
        />
      )}
      {mode === "set" && (
        <Stack gap={6}>
          {order.map((teamId, index) => {
            const team = teamById.get(teamId);
            if (!team) return null;
            return (
              <Group key={teamId} justify="space-between" wrap="nowrap" gap="xs">
                <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                  <Text fw={700} w={24} ta="right">
                    {index + 1}
                  </Text>
                  <Text truncate>
                    {team.name}
                    {team.isSelf ? " (you)" : ""}
                  </Text>
                </Group>
                <Group gap={4} wrap="nowrap">
                  <ActionIcon
                    variant="subtle"
                    aria-label={`Move ${team.name} up`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ChevronUp size={18} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    aria-label={`Move ${team.name} down`}
                    disabled={index === order.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ChevronDown size={18} />
                  </ActionIcon>
                </Group>
              </Group>
            );
          })}
          <Group>
            <Button
              variant="default"
              size="xs"
              leftSection={<Shuffle size={14} />}
              onClick={shuffle}
            >
              Randomize
            </Button>
          </Group>
        </Stack>
      )}
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={!loaded}
        onPrimary={() => void run(save)}
      />
    </Stack>
  );
}
