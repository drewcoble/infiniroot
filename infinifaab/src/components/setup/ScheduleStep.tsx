import { useState, type ReactNode } from "react";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import type { AuctionSettingsWithCalendar } from "@shared-core/useAuctionSettings";
import { useUpdateAuctionSettings } from "@shared-core/useUpdateAuctionSettings";
import { HowTiesWork } from "../HowTiesWork";
import { ScheduleTimingNote } from "../ScheduleTimingNote";
import { WEEKDAY_OPTIONS } from "../../lib/schedule";
import { biddingStopText, setupStepTitle } from "../../lib/setup";
import { SetupFooter, SetupStepHeader } from "./SetupChrome";
import type { SetupNav } from "./setupNav";

interface ScheduleForm {
  closeWeekday: number;
  closeHour: number;
  closeMinute: number;
  dropDelayDays: number;
  startingBid: number;
  minIncrement: number;
  antiSnipeMinutes: number;
}

// One bid rule: its value in words, with Change to open its stepper.
function BidRuleRow({
  label,
  value,
  editor,
}: {
  label: string;
  value: string;
  editor: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <Stack gap={4}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm">
          {label}: <Text span fw={600} inherit>{value}</Text>
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={() => setEditing((v) => !v)}>
          {editing ? "Done" : "Change"}
        </Button>
      </Group>
      {editing && editor}
    </Stack>
  );
}

// Setup step 3 (story 88): when the weekly run closes, when dropped
// players come up for bid, and the bid rules - each with InfiniFaab's
// recommended default. Saves through updateAuctionSettings, like Settings,
// and never turns the auction on (step 6 does that).
export function ScheduleStep({
  seasonId,
  settings,
  platform,
  nav,
}: {
  seasonId: Id<"seasons">;
  settings: AuctionSettingsWithCalendar;
  platform: string;
  nav: SetupNav;
}) {
  const updateSettings = useUpdateAuctionSettings();
  const [form, setForm] = useState<ScheduleForm>({
    closeWeekday: settings.closeWeekday,
    closeHour: settings.closeHour,
    closeMinute: settings.closeMinute,
    dropDelayDays: settings.dropDelayDays,
    startingBid: settings.startingBid,
    minIncrement: settings.minIncrement,
    antiSnipeMinutes: settings.antiSnipeMinutes,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [howTiesOpen, setHowTiesOpen] = useState(false);

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      await updateSettings({ seasonId, enabled: settings.enabled, ...form });
      return true;
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save the schedule. Try again."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const hour12 = form.closeHour % 12 === 0 ? 12 : form.closeHour % 12;
  const isPM = form.closeHour >= 12;
  const dropText =
    form.dropDelayDays === 1 ? "1 day later" : `${form.dropDelayDays} days later`;

  return (
    <Stack gap="md">
      <SetupStepHeader
        step={3}
        title={setupStepTitle(3, platform)}
        subtitle="These are InfiniFaab's recommended settings. Change any of them now or later in Settings."
        onSaveExit={() => void (async () => (await save()) && (await nav.exit(3)))()}
        saving={nav.saving || saving}
      />

      <Card padding="md" radius="md">
        <Stack gap="sm">
          <Title order={5}>Weekly run closes</Title>
          <Select
            label="Day"
            data={WEEKDAY_OPTIONS}
            value={String(form.closeWeekday)}
            allowDeselect={false}
            onChange={(value) => value && setForm({ ...form, closeWeekday: Number(value) })}
          />
          <Group align="flex-end">
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Hour
              </Text>
              <EditableNumberStepper
                value={hour12}
                onChange={(value) => {
                  if (value === undefined) return;
                  const clamped = Math.min(12, Math.max(1, value));
                  setForm({ ...form, closeHour: (clamped % 12) + (isPM ? 12 : 0) });
                }}
                min={1}
                max={12}
                width={80}
                label="hour"
              />
            </Stack>
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Minute
              </Text>
              <EditableNumberStepper
                value={form.closeMinute}
                onChange={(value) => value !== undefined && setForm({ ...form, closeMinute: value })}
                min={0}
                max={55}
                step={5}
                width={80}
                label="minute"
              />
            </Stack>
            <SegmentedControl
              data={["AM", "PM"]}
              value={isPM ? "PM" : "AM"}
              onChange={(value) =>
                setForm({ ...form, closeHour: (hour12 % 12) + (value === "PM" ? 12 : 0) })
              }
            />
          </Group>
          <Text size="xs" c="dimmed">
            Times are in Eastern Time (ET).
          </Text>
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Dropped players are up for bid
            </Text>
            <Group gap="sm">
              <EditableNumberStepper
                value={form.dropDelayDays}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, dropDelayDays: value })
                }
                min={1}
                max={7}
                width={90}
                label="days until a dropped player is up for bid"
              />
              <Text size="sm">{dropText}, at the same close time</Text>
            </Group>
          </Stack>
          <ScheduleTimingNote
            seasonId={seasonId}
            schedule={{
              closeWeekday: form.closeWeekday,
              closeHour: form.closeHour,
              closeMinute: form.closeMinute,
              dropDelayDays: form.dropDelayDays,
            }}
          />
          <Text size="sm">
            Bidding stops:{" "}
            <Text span fw={600} inherit>
              {biddingStopText(settings)}
            </Text>
            . You can change this in Settings.
          </Text>
        </Stack>
      </Card>

      <Card padding="md" radius="md">
        <Stack gap="sm">
          <Group gap="xs">
            <Title order={5}>Bid rules</Title>
            <Badge variant="light" color="green">
              Recommended
            </Badge>
          </Group>
          <BidRuleRow
            label="Bids start at"
            value={`$${form.startingBid}`}
            editor={
              <EditableNumberStepper
                value={form.startingBid}
                onChange={(value) => value !== undefined && setForm({ ...form, startingBid: value })}
                min={0}
                width={90}
                label="starting bid"
              />
            }
          />
          <BidRuleRow
            label="Raise by at least"
            value={`$${form.minIncrement}`}
            editor={
              <EditableNumberStepper
                value={form.minIncrement}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, minIncrement: value })
                }
                min={1}
                width={90}
                label="minimum raise"
              />
            }
          />
          <BidRuleRow
            label="Late bids add"
            value={`${form.antiSnipeMinutes} minutes`}
            editor={
              <EditableNumberStepper
                value={form.antiSnipeMinutes}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, antiSnipeMinutes: value })
                }
                min={0}
                width={90}
                label="minutes a late bid adds"
              />
            }
          />
          <Group gap={6}>
            <Text size="sm">
              Ties: <Text span fw={600} inherit>first bid wins</Text>, with a waiver option.
            </Text>
            <Anchor component="button" type="button" size="sm" onClick={() => setHowTiesOpen(true)}>
              How ties work
            </Anchor>
          </Group>
        </Stack>
      </Card>

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}

      <SetupFooter
        onBack={() => nav.goTo(2)}
        primaryLabel="Save and continue"
        onPrimary={() => void (async () => (await save()) && (await nav.next(3)))()}
        loading={nav.saving || saving}
      />
      <HowTiesWork opened={howTiesOpen} onClose={() => setHowTiesOpen(false)} />
    </Stack>
  );
}
