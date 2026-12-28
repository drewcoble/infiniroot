import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Badge, Card, Group, Radio, Stack, Text, Title } from "@mantine/core";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import type { FaabMode } from "@shared-core/useFaabLedger";
import {
  useSetFaabBudget,
  useSetFaabMode,
  type SetupState,
} from "@shared-core/useCommissionerSetup";
import { useWaiverSettingsCheck } from "@shared-core/useWaiverSettingsCheck";
import { BUDGET_CHECK_KEY, setupStepTitle } from "../../lib/setup";
import { SetupFooter, SetupStepHeader } from "./SetupChrome";
import type { SetupNav } from "./setupNav";

// InfiniFaab's default budget when the league hasn't set one.
const DEFAULT_BUDGET = 100;

function ModeOption({
  value,
  title,
  description,
  recommended,
}: {
  value: FaabMode;
  title: string;
  description: string;
  recommended?: boolean;
}) {
  return (
    <Radio.Card value={value} radius="md" p="md">
      <Group wrap="nowrap" align="flex-start">
        <Radio.Indicator />
        <Stack gap={2}>
          <Group gap="xs">
            <Text fw={600}>{title}</Text>
            {recommended && (
              <Badge size="sm" variant="light" color="green">
                Recommended
              </Badge>
            )}
          </Group>
          <Text size="sm" c="dimmed">
            {description}
          </Text>
        </Stack>
      </Group>
    </Radio.Card>
  );
}

// Setup step 4 (story 88): each team's FAAB budget, and whether InfiniFaab
// alone keeps track of it (the Yahoo default) or mirrors the platform's.
export function BudgetStep({
  seasonId,
  state,
  faabMode,
  platform,
  nav,
}: {
  seasonId: Id<"seasons">;
  state: SetupState;
  faabMode: FaabMode;
  platform: string;
  nav: SetupNav;
}) {
  const setFaabBudget = useSetFaabBudget();
  const setFaabMode = useSetFaabMode();
  const check = useWaiverSettingsCheck(seasonId, true);
  const [budget, setBudget] = useState(state.faabBudget ?? DEFAULT_BUDGET);
  const [mode, setMode] = useState<FaabMode>(faabMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the platform shows for the budget, when it shows a different one.
  const budgetCheck = check?.settings.find((s) => s.key === BUDGET_CHECK_KEY);

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      if (budget !== state.faabBudget) await setFaabBudget({ id: seasonId, faabBudget: budget });
      if (mode !== faabMode) await setFaabMode({ seasonId, faabMode: mode });
      return true;
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save the budget. Try again."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack gap="md">
      <SetupStepHeader
        step={4}
        title={setupStepTitle(4, platform)}
        onSaveExit={() => void (async () => (await save()) && (await nav.exit(4)))()}
        saving={nav.saving || saving}
      />

      <Card padding="md" radius="md">
        <Stack gap="sm">
          <Title order={5}>Budget per team</Title>
          <Group gap="sm">
            <Text size="lg" fw={600}>
              $
            </Text>
            <EditableNumberStepper
              value={budget}
              onChange={(value) => value !== undefined && setBudget(value)}
              min={1}
              max={10000}
              step={5}
              width={110}
              label="FAAB budget per team"
            />
          </Group>
          <Text size="sm" c="dimmed">
            Use the same amount as the FAAB budget in your {platform} settings. You can adjust one
            team&apos;s balance later from the Dashboard.
          </Text>
          {budgetCheck?.status === "needsChange" && budgetCheck.current !== null && (
            <Alert color="yellow" variant="light">
              {platform} shows {budgetCheck.current}. {budgetCheck.why}
            </Alert>
          )}
        </Stack>
      </Card>

      <Card padding="md" radius="md">
        <Stack gap="sm">
          <Title order={5}>Who keeps track</Title>
          <Radio.Group value={mode} onChange={(value) => setMode(value as FaabMode)}>
            <Stack gap="sm">
              <ModeOption
                value="infinifaab"
                title="InfiniFaab only"
                description={`InfiniFaab keeps each team's FAAB. Budgets on ${platform} don't need to change after each run.`}
                recommended
              />
              <ModeOption
                value="mirrored"
                title={`Also on ${platform}`}
                description={`Each team's FAAB is also kept on ${platform}, and you take each winning price off there too.`}
              />
            </Stack>
          </Radio.Group>
        </Stack>
      </Card>

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}

      <SetupFooter
        onBack={() => nav.goTo(3)}
        primaryLabel="Save and continue"
        onPrimary={() => void (async () => (await save()) && (await nav.next(4)))()}
        loading={nav.saving || saving}
      />
    </Stack>
  );
}
