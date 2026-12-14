import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Card, Divider, Group, List, Modal, Stack, Text } from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import type { AuctionSettingsWithCalendar } from "@shared-core/useAuctionSettings";
import { useFinishSetup, type SetupState } from "@shared-core/useCommissionerSetup";
import { useTeamInvites } from "@shared-core/useTeamInvites";
import { useWaiverSettingsCheck } from "@shared-core/useWaiverSettingsCheck";
import { formatCloseTime, formatDropDelay, weekdayName } from "../../lib/schedule";
import {
  BUDGET_CHECK_KEY,
  biddingStopText,
  inviteJoined,
  setupStepTitle,
} from "../../lib/setup";
import { SetupFooter, SetupStepHeader } from "./SetupChrome";
import type { SetupNav } from "./setupNav";

// One line of the review: what was set, and a button back to its step.
function SetupSummaryRow({
  label,
  value,
  warning,
  action,
  onAction,
}: {
  label: string;
  value: string;
  warning?: boolean;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
      <Stack gap={0} style={{ minWidth: 0 }}>
        <Text size="sm" fw={600}>
          {label}
        </Text>
        <Text size="sm" {...(warning ? { c: "yellow" } : { c: "dimmed" })}>
          {value}
        </Text>
      </Stack>
      {action && onAction && (
        <Button size="compact-sm" variant="subtle" onClick={onAction}>
          {action}
        </Button>
      )}
    </Group>
  );
}

// "Dec 20, 9:00 AM ET"
function formatOpens(at: number): string {
  const label = new Date(at).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${label} ET`;
}

// Setup step 6 (story 88): everything set so far, then the one button that
// turns the auction on. That's the last thing setup does (story 114's note
// on 88): finishSetup turns it on through the same path as Settings. A
// platform setting still different doesn't block it, but asks first.
export function ReviewStep({
  seasonId,
  state,
  settings,
  platform,
  nav,
  onTurnedOn,
}: {
  seasonId: Id<"seasons">;
  state: SetupState;
  settings: AuctionSettingsWithCalendar;
  platform: string;
  nav: SetupNav;
  onTurnedOn: () => void;
}) {
  const check = useWaiverSettingsCheck(seasonId, true);
  const invites = useTeamInvites(seasonId, true);
  const finishSetup = useFinishSetup();
  const [warnOpen, setWarnOpen] = useState(false);
  const [turningOn, setTurningOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const platformSettings = (check?.settings ?? []).filter((s) => s.key !== BUDGET_CHECK_KEY);
  const toChange = platformSettings.filter((s) => s.status === "needsChange");
  const byHandLeft = platformSettings.filter(
    (s) => s.status === "confirmByHand" && !state.handChecks.some((h) => h.key === s.key),
  );

  let settingsValue = "All set";
  if (check === null) settingsValue = "Nothing to line up";
  else if (toChange.length > 0) {
    settingsValue =
      toChange.length === 1
        ? `${toChange[0]!.label} is still different on ${platform}`
        : `${toChange.length} settings are still different on ${platform}`;
  } else if (byHandLeft.length > 0) {
    settingsValue = `${byHandLeft.length} to check by hand`;
  }

  const joined = invites?.filter(inviteJoined).length ?? 0;
  const teamTotal = invites?.length ?? state.teamCount;
  const closeText = `${weekdayName(settings.closeWeekday)} ${formatCloseTime(settings.closeHour, settings.closeMinute)} ET`;
  const opensLater =
    settings.biddingOpensAt !== undefined && settings.biddingOpensAt > Date.now()
      ? settings.biddingOpensAt
      : null;

  const turnOn = async () => {
    setWarnOpen(false);
    setTurningOn(true);
    setError(null);
    try {
      await finishSetup({ seasonId });
      onTurnedOn();
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't turn the auction on. Try again."));
    } finally {
      setTurningOn(false);
    }
  };

  const handlePrimary = () => {
    if (state.auctionEnabled) {
      void nav.exit(6);
      return;
    }
    if (toChange.length > 0) setWarnOpen(true);
    else void turnOn();
  };

  return (
    <Stack gap="md">
      <SetupStepHeader
        step={6}
        title={setupStepTitle(6, platform)}
        onSaveExit={() => void nav.exit(6)}
        saving={nav.saving}
      />

      <Card padding="md" radius="md">
        <Stack gap="sm">
          <SetupSummaryRow
            label={setupStepTitle(2, platform)}
            value={settingsValue}
            warning={toChange.length > 0}
            action={toChange.length > 0 ? "Fix" : "Edit"}
            onAction={() => nav.goTo(2)}
          />
          <Divider />
          <SetupSummaryRow
            label="Schedule"
            value={`Weekly ${closeText} · drops ${formatDropDelay(settings.dropDelayDays)}`}
            action="Edit"
            onAction={() => nav.goTo(3)}
          />
          <Divider />
          <SetupSummaryRow
            label="Bid rules"
            value={`$${settings.startingBid} start · $${settings.minIncrement} raises · ${settings.antiSnipeMinutes} min`}
            action="Edit"
            onAction={() => nav.goTo(3)}
          />
          <Divider />
          <SetupSummaryRow label="Bidding stops" value={biddingStopText(settings)} />
          <Divider />
          <SetupSummaryRow
            label="FAAB"
            value={
              state.faabBudget === null
                ? "No budget yet. Set one to turn the auction on."
                : `$${state.faabBudget} per team · ${
                    settings.faabMode === "mirrored" ? `Also on ${platform}` : "InfiniFaab only"
                  }`
            }
            warning={state.faabBudget === null}
            action="Edit"
            onAction={() => nav.goTo(4)}
          />
          <Divider />
          <SetupSummaryRow
            label="Managers"
            value={
              joined >= teamTotal
                ? `All ${teamTotal} teams joined.`
                : `${joined} of ${teamTotal} joined. The rest can join later.`
            }
            action="Invite"
            onAction={() => nav.goTo(5)}
          />
        </Stack>
      </Card>

      {!state.auctionEnabled && (
        <Text size="sm" c="dimmed">
          When you turn it on:{" "}
          {opensLater !== null
            ? `players on waivers show up for bidding when bidding opens (${formatOpens(opensLater)}).`
            : "players on waivers show up for bidding right away."}{" "}
          The weekly run closes {closeText}.
        </Text>
      )}

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}

      <SetupFooter
        onBack={() => nav.goTo(5)}
        primaryLabel={state.auctionEnabled ? "Done" : "Turn on auction"}
        onPrimary={handlePrimary}
        loading={turningOn || nav.saving}
        disabled={state.faabBudget === null && !state.auctionEnabled}
        primaryColor="green"
      />

      <Modal
        opened={warnOpen}
        onClose={() => setWarnOpen(false)}
        title="Turn on with a setting still different?"
        centered
      >
        <Stack gap="sm">
          <Text size="sm">
            {toChange.length === 1
              ? `This ${platform} setting still doesn't match:`
              : `These ${platform} settings still don't match:`}
          </Text>
          <List size="sm">
            {toChange.map((s) => (
              <List.Item key={s.key}>
                {s.label}: {s.current} (set it to {s.recommended})
              </List.Item>
            ))}
          </List>
          <Text size="sm" c="dimmed">
            The auction works either way, but some results may not line up on {platform}.
            InfiniFaab keeps warning you in Settings until it matches.
          </Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setWarnOpen(false);
                nav.goTo(2);
              }}
            >
              Fix it first
            </Button>
            <Button color="green" onClick={() => void turnOn()}>
              Turn on anyway
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
