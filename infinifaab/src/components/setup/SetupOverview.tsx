import { useState } from "react";
import { Button, Card, Group, Stack, Text, ThemeIcon, Title } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import type { SetupState } from "@shared-core/useCommissionerSetup";
import { copyToClipboard } from "../../lib/clipboard";
import { SETUP_STEP_COUNT, leagueRuleText, setupStepTitle } from "../../lib/setup";

// Setup's first page (story 88), before any step is saved: the six steps,
// with connecting the league already done.
export function SetupOverview({
  state,
  platform,
  onStart,
}: {
  state: SetupState;
  platform: string;
  onStart: () => void;
}) {
  const steps = Array.from({ length: SETUP_STEP_COUNT }, (_, i) => i + 1);
  return (
    <Stack gap="md">
      <Stack gap={4}>
        <Title order={3}>Set up {state.leagueName}</Title>
        <Text size="sm" c="dimmed">
          A few steps get InfiniFaab ready to run your league&apos;s waivers. Your progress saves
          as you go.
        </Text>
      </Stack>
      <Card padding="md" radius="md">
        <Stack gap="sm">
          {steps.map((step) => (
            <Group key={step} gap="sm" wrap="nowrap" align="flex-start">
              <ThemeIcon
                size={26}
                radius="xl"
                variant={step === 1 ? "filled" : "light"}
                color={step === 1 ? "green" : "gray"}
              >
                {step === 1 ? <Check size={14} /> : <Text size="xs">{step}</Text>}
              </ThemeIcon>
              <Stack gap={0}>
                <Text size="sm" fw={500}>
                  {setupStepTitle(step, platform)}
                </Text>
                {step === 1 && (
                  <Text size="xs" c="dimmed">
                    {platform} · {state.teamCount} teams · rosters synced
                  </Text>
                )}
              </Stack>
            </Group>
          ))}
        </Stack>
      </Card>
      <Text size="sm" c="dimmed">
        Your league is read-only to InfiniFaab: it never changes anything on {platform}. You add
        each winner there yourself.
      </Text>
      <Group justify="flex-end">
        <Button onClick={onStart}>Start with {setupStepTitle(2, platform)}</Button>
      </Group>
    </Stack>
  );
}

// After setup turns the auction on: what's left that InfiniFaab can't do
// for the commissioner.
export function SetupDone({
  state,
  platform,
  invitesLeft,
  onInvite,
  onDashboard,
}: {
  state: SetupState;
  platform: string;
  invitesLeft: number;
  onInvite: () => void;
  onDashboard: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const rulePosted = state.handChecks.some((check) => check.key === "leagueRule");
  const showRule = state.provider !== null && !rulePosted;

  const handleCopy = async () => {
    if (await copyToClipboard(leagueRuleText(platform, window.location.host))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <Stack gap="md">
      <Group gap="sm" wrap="nowrap">
        <ThemeIcon size={36} radius="xl" color="green">
          <Check size={20} />
        </ThemeIcon>
        <Title order={3}>The auction is on</Title>
      </Group>
      <Text size="sm" c="dimmed">
        Managers who have joined can bid now. You can change any setting later in Settings.
      </Text>
      {(showRule || invitesLeft > 0) && (
        <Card padding="md" radius="md">
          <Stack gap="sm">
            <Text fw={600}>Still to do</Text>
            {showRule && (
              <Group justify="space-between" wrap="nowrap">
                <Text size="sm">Post the league rule</Text>
                <Button
                  size="xs"
                  variant="light"
                  leftSection={copied ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => void handleCopy()}
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              </Group>
            )}
            {invitesLeft > 0 && (
              <Group justify="space-between" wrap="nowrap">
                <Text size="sm">
                  Invite {invitesLeft} more {invitesLeft === 1 ? "manager" : "managers"}
                </Text>
                <Button size="xs" variant="light" onClick={onInvite}>
                  Invite
                </Button>
              </Group>
            )}
          </Stack>
        </Card>
      )}
      <Group justify="flex-end">
        <Button onClick={onDashboard}>Go to Dashboard</Button>
      </Group>
    </Stack>
  );
}
