import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  Card,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { getErrorMessage } from "@shared/errors";

interface PickClockPanelProps {
  seasonId: Id<"seasons">;
  // Settings stay editable mid-draft and apply to the pick on the clock
  // (convex/infinidraft/draft/pickClock.ts's setPickClock); this only
  // changes the note under them.
  isDraftStarted: boolean;
  // A draft mirrored live from Sleeper or Yahoo follows that platform's
  // clock, so ours doesn't run.
  isLiveSynced: boolean;
}

interface ClockSettings {
  enabled: boolean;
  pickSeconds: number;
  overnightPause: boolean;
  pauseStartMinute: number;
  pauseEndMinute: number;
}

const HOUR_SECONDS = 60 * 60;
// Drew's definition: a slow draft is 8 to 24 hours per pick.
const SLOW_MIN_HOURS = 8;
const SLOW_MAX_HOURS = 24;
const DEFAULT_NORMAL_SECONDS = 90;
const DEFAULT_SLOW_SECONDS = 12 * HOUR_SECONDS;

const NORMAL_PRESETS = [30, 45, 60, 90, 120, 180, 300, 600];

function formatSeconds(seconds: number): string {
  if (seconds % HOUR_SECONDS === 0) return `${seconds / HOUR_SECONDS} hours`;
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  }
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatMinuteOfDay(minute: number): string {
  const hours24 = Math.floor(minute / 60);
  const minutes = minute % 60;
  const suffix = hours24 < 12 ? "AM" : "PM";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

// Every half hour of the day, for the pause window.
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => i * 30);

// Keeps a saved value that isn't one of the presets selectable (it would
// otherwise show as blank).
function withCurrent(values: number[], current: number): number[] {
  return values.includes(current)
    ? values
    : [...values, current].sort((a, b) => a - b);
}

// Off, a normal per-pick timer, or a slow draft (8 to 24 hours) with an
// optional overnight pause in Eastern time. Saves on every change.
export function PickClockPanel({
  seasonId,
  isDraftStarted,
  isLiveSynced,
}: PickClockPanelProps) {
  const data = useQuery(api.infinidraft.draft.pickClock.getPickClock, {
    seasonId,
  });
  const setPickClock = useMutation(api.infinidraft.draft.pickClock.setPickClock);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (!data) return null;
  const settings = data.settings;
  const isSlow = settings.pickSeconds >= SLOW_MIN_HOURS * HOUR_SECONDS;
  const locked = isSaving;

  // Mid-draft, a change applies to the pick on the clock. Turning the clock
  // off, or shortening it to less than the time already used, can't be
  // taken back for that pick, so ask first.
  const confirmMidDraftChange = (changes: Partial<ClockSettings>): boolean => {
    const live = data.live;
    if (!live || live.state.status === "expired") return true;
    if (changes.enabled === false) {
      return window.confirm(
        "Turn the pick clock off? The team on the clock loses its timer, and turning it back on starts a full clock.",
      );
    }
    if (changes.pickSeconds !== undefined) {
      const { state } = live;
      const remaining =
        state.status === "running"
          ? Math.min(state.endsAt - Date.now(), state.endsAt - state.runningSince)
          : state.remainingMs;
      const used = live.pickMs - remaining;
      if (changes.pickSeconds * 1000 <= used) {
        return window.confirm(
          "The team on the clock has already used more than that, so its time runs out now. Change it anyway?",
        );
      }
    }
    return true;
  };

  const save = async (changes: Partial<ClockSettings>) => {
    if (isDraftStarted && !confirmMidDraftChange(changes)) return;
    setError(null);
    setIsSaving(true);
    try {
      await setPickClock({
        seasonId,
        enabled: settings.enabled,
        pickSeconds: settings.pickSeconds,
        overnightPause: settings.overnightPause,
        pauseStartMinute: settings.pauseStartMinute,
        pauseEndMinute: settings.pauseEndMinute,
        ...changes,
      });
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save the pick clock."));
    } finally {
      setIsSaving(false);
    }
  };

  const normalOptions = withCurrent(
    NORMAL_PRESETS,
    isSlow ? DEFAULT_NORMAL_SECONDS : settings.pickSeconds,
  ).map((seconds) => ({ value: String(seconds), label: formatSeconds(seconds) }));
  const slowOptions = withCurrent(
    Array.from(
      { length: SLOW_MAX_HOURS - SLOW_MIN_HOURS + 1 },
      (_, i) => (SLOW_MIN_HOURS + i) * HOUR_SECONDS,
    ),
    isSlow ? settings.pickSeconds : DEFAULT_SLOW_SECONDS,
  ).map((seconds) => ({ value: String(seconds), label: formatSeconds(seconds) }));
  const timeData = (current: number) =>
    withCurrent(HALF_HOURS, current).map((minute) => ({
      value: String(minute),
      label: formatMinuteOfDay(minute),
    }));

  return (
    <Card padding="md">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <div>
            <Text size="md" fw={500}>
              Pick Clock
            </Text>
            <Text size="xs" c="dimmed">
              How long each team has to make its pick. The clock runs on our
              server, so it keeps going with every tab closed.
            </Text>
          </div>
          <Switch
            checked={settings.enabled}
            disabled={locked}
            onChange={(event) =>
              void save({ enabled: event.currentTarget.checked })
            }
            aria-label="Use a pick clock"
          />
        </Group>

        {settings.enabled && (
          <>
            <SegmentedControl
              value={isSlow ? "slow" : "normal"}
              disabled={locked}
              data={[
                { value: "normal", label: "Normal" },
                { value: "slow", label: "Slow draft" },
              ]}
              onChange={(value) =>
                void save({
                  pickSeconds:
                    value === "slow" ? DEFAULT_SLOW_SECONDS : DEFAULT_NORMAL_SECONDS,
                })
              }
            />
            <Select
              label="Time per pick"
              data={isSlow ? slowOptions : normalOptions}
              value={String(settings.pickSeconds)}
              disabled={locked}
              allowDeselect={false}
              onChange={(value) => {
                if (value) void save({ pickSeconds: Number(value) });
              }}
            />
            {isSlow && (
              <Stack gap="xs">
                <Switch
                  label="Pause the clock overnight"
                  checked={settings.overnightPause}
                  disabled={locked}
                  onChange={(event) =>
                    void save({ overnightPause: event.currentTarget.checked })
                  }
                />
                {settings.overnightPause && (
                  <Group grow>
                    <Select
                      label="Pause at"
                      data={timeData(settings.pauseStartMinute)}
                      value={String(settings.pauseStartMinute)}
                      disabled={locked}
                      allowDeselect={false}
                      onChange={(value) => {
                        if (value) void save({ pauseStartMinute: Number(value) });
                      }}
                    />
                    <Select
                      label="Resume at"
                      data={timeData(settings.pauseEndMinute)}
                      value={String(settings.pauseEndMinute)}
                      disabled={locked}
                      allowDeselect={false}
                      onChange={(value) => {
                        if (value) void save({ pauseEndMinute: Number(value) });
                      }}
                    />
                  </Group>
                )}
                {settings.overnightPause && (
                  <Text size="xs" c="dimmed">
                    Eastern time. A pick that comes up overnight starts its
                    full clock at {formatMinuteOfDay(settings.pauseEndMinute)}.
                  </Text>
                )}
              </Stack>
            )}
          </>
        )}

        {settings.enabled && isLiveSynced && (
          <Text size="xs" c="dimmed">
            Live sync is on, so this draft follows the Sleeper or Yahoo clock
            and ours won't run.
          </Text>
        )}
        {isDraftStarted && (
          <Text size="xs" c="dimmed">
            Changes apply right away, including to the pick on the clock:
            time already used counts against the new length.
          </Text>
        )}
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
      </Stack>
    </Card>
  );
}
