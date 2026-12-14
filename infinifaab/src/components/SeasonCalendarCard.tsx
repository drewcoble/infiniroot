import { useEffect, useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Anchor, Button, Card, Group, Select, Stack, Switch, Text, TextInput, Title } from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import type { AuctionSettingsWithCalendar } from "@shared-core/useAuctionSettings";
import {
  useCalendarSuggestions,
  useSetRunsPaused,
  useUpdateSeasonCalendar,
  type CalendarSuggestions,
  type SeasonCalendarStop,
} from "@shared-core/useSeasonCalendar";

const TIME_ZONE = "America/New_York";
const DAY_MS = 24 * 60 * 60 * 1000;

// "platform" is the default (story 279): when the league's season ends on
// the platform, playoffs included.
type StopChoice = "platform" | "regularSeason" | "playoffs" | "date" | "none";

interface SeasonCalendarCardProps {
  seasonId: Id<"seasons">;
  isCommissioner: boolean;
  settings: AuctionSettingsWithCalendar;
}

// "Sat, Sep 11, 9:00 AM ET"
function formatWhen(at: number): string {
  const label = new Date(at).toLocaleString("en-US", {
    timeZone: TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${label} ET`;
}

// "2027-09-12" -> [2027, 9, 12]; "09:30" -> [9, 30]. Missing parts are 0.
function nums(value: string, sep: string, count: number): number[] {
  const parts = value.split(sep).map(Number);
  return Array.from({ length: count }, (_, i) => parts[i] ?? 0);
}

// Eastern wall-clock parts of a time, for the form's date and time boxes.
function easternParts(at: number): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

// The first weekly close after `at` (the close weekday/time in Eastern), to
// warn when the first run would be short. Walks a week of days; close
// enough across a daylight-saving change for a warning.
function firstWeeklyCloseAfter(at: number, settings: AuctionSettingsWithCalendar): number {
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const opening = easternParts(at);
  // Eastern offset at the opening: wall clock minus UTC.
  const [h = 0, m = 0] = nums(opening.time, ":", 2);
  const [y = 0, mo = 1, d = 1] = nums(opening.date, "-", 3);
  const offset = Date.UTC(y, mo - 1, d, h, m) - Math.floor(at / 60000) * 60000;
  for (let day = 0; day <= 7; day++) {
    const wall = Date.UTC(y, mo - 1, d + day, settings.closeHour, settings.closeMinute);
    const weekday = weekdays[new Date(wall).getUTCDay()];
    const candidate = wall - offset;
    if (weekday === weekdays[settings.closeWeekday] && candidate > at) return candidate;
  }
  return at + 7 * DAY_MS;
}

// An Eastern wall-clock date and time as a timestamp: start from a guess and
// correct it by how far its Eastern reading is off (twice covers DST).
function easternToUtc(date: string, time: string): number {
  const [y = 0, mo = 1, d = 1] = nums(date, "-", 3);
  const [h = 0, m = 0] = nums(time, ":", 2);
  const wall = Date.UTC(y, mo - 1, d, h, m);
  let at = wall + 5 * 60 * 60 * 1000;
  for (let i = 0; i < 2; i++) {
    const parts = easternParts(at);
    const [py = 0, pmo = 1, pd = 1] = nums(parts.date, "-", 3);
    const [ph = 0, pm = 0] = nums(parts.time, ":", 2);
    at += wall - Date.UTC(py, pmo - 1, pd, ph, pm);
  }
  return at;
}

// Story 120: when bidding opens after the draft, when it stops for the
// season, a pause, and whether teams out of the playoffs can still bid.
// Everyone sees the dates; only the commissioner changes them.
export function SeasonCalendarCard({ seasonId, isCommissioner, settings }: SeasonCalendarCardProps) {
  const updateCalendar = useUpdateSeasonCalendar();
  const setRunsPaused = useSetRunsPaused();
  const loadSuggestions = useCalendarSuggestions();

  const [suggestions, setSuggestions] = useState<CalendarSuggestions | null>(null);
  const [openDate, setOpenDate] = useState("");
  const [openTime, setOpenTime] = useState("09:00");
  const [stopChoice, setStopChoice] = useState<StopChoice>("platform");
  const [stopDate, setStopDate] = useState("");
  const [eliminatedCanBid, setEliminatedCanBid] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The form follows the saved values until the commissioner edits it.
  const savedOpensAt = settings.biddingOpensAt;
  const savedStopsAt = settings.biddingStopsAt;
  const savedStopKind = settings.biddingStopKind;
  const savedCanBid = settings.eliminatedTeamsCanBid !== false;
  useEffect(() => {
    if (savedOpensAt !== undefined) {
      const parts = easternParts(savedOpensAt);
      setOpenDate(parts.date);
      setOpenTime(parts.time);
    } else {
      setOpenDate("");
    }
    setStopChoice(savedStopKind ?? "platform");
    setStopDate(
      savedStopKind === "date" && savedStopsAt !== undefined ? easternParts(savedStopsAt).date : "",
    );
    setEliminatedCanBid(savedCanBid);
  }, [savedOpensAt, savedStopsAt, savedStopKind, savedCanBid]);

  // The platform's draft time and playoff weeks, read once for the form.
  useEffect(() => {
    if (!isCommissioner) return;
    let cancelled = false;
    loadSuggestions({ seasonId })
      .then((result) => {
        if (!cancelled) setSuggestions(result);
      })
      .catch(() => {
        // The form still works with the defaults.
      });
    return () => {
      cancelled = true;
    };
  }, [isCommissioner, seasonId, loadSuggestions]);

  const now = Date.now();
  const opensAt = settings.biddingOpensAt;
  const stopsAt = settings.biddingStopsAt;
  const ended = stopsAt !== undefined && now >= stopsAt;
  const beforeOpen = !ended && opensAt !== undefined && now < opensAt;
  const eliminatedCount = settings.eliminatedTeamIds?.length ?? 0;

  let status: string;
  if (!settings.enabled) status = "The auction is off.";
  else if (ended) status = `Bidding stopped for the season on ${formatWhen(stopsAt!)}.`;
  else if (beforeOpen) status = `Bidding opens ${formatWhen(opensAt!)}.`;
  else if (settings.runsPaused) status = "Runs are paused. Open runs still close as scheduled.";
  else status = "Bidding is open.";

  const regularWeek =
    settings.biddingStopKind === "regularSeason" && settings.biddingStopWeek !== undefined
      ? settings.biddingStopWeek
      : (suggestions?.regularSeasonEndWeek ?? 14);
  const lastWeek =
    settings.biddingStopKind === "playoffs" && settings.biddingStopWeek !== undefined
      ? settings.biddingStopWeek
      : (suggestions?.lastWeek ?? 17);

  const followsPlatform = settings.biddingStopKind === undefined;
  // The default's label names the week when it's known: Yahoo's last week
  // as read just now, or the saved stop.
  let platformDetail = "";
  if (suggestions?.source === "yahoo") platformDetail = ` (week ${suggestions.lastWeek})`;
  else if (followsPlatform && stopsAt !== undefined) platformDetail = ` (${formatWhen(stopsAt)})`;
  const stopOptions = [
    {
      value: "platform",
      label: `When the league's season ends, playoffs included${platformDetail}`,
    },
    { value: "regularSeason", label: `End of the regular season (week ${regularWeek})` },
    // Kept for leagues that saved it before story 279; the default above
    // follows the platform's last week instead.
    ...(settings.biddingStopKind === "playoffs"
      ? [{ value: "playoffs", label: `End of the playoffs (week ${lastWeek})` }]
      : []),
    { value: "date", label: "On a date I choose" },
    { value: "none", label: "Doesn't stop" },
  ];

  // What managers see for the stop.
  let stopsLabel: string;
  if (stopsAt !== undefined) stopsLabel = formatWhen(stopsAt);
  else if (followsPlatform) stopsLabel = "when the league's season ends, playoffs included";
  else stopsLabel = "doesn't stop";

  // Warn when the first run after the opening would close within a day.
  let shortFirstRun: number | null = null;
  if (openDate && /^\d{2}:\d{2}$/.test(openTime)) {
    const opening = easternToUtc(openDate, openTime);
    if (!Number.isNaN(opening)) {
      const close = firstWeeklyCloseAfter(opening, settings);
      if (close - opening < DAY_MS) shortFirstRun = close;
    }
  }

  async function handleSave() {
    setError(null);
    setSaved(false);
    let stop: SeasonCalendarStop = { kind: "platform" };
    if (stopChoice === "none") stop = { kind: "none" };
    else if (stopChoice === "regularSeason") stop = { kind: "regularSeason", week: regularWeek };
    else if (stopChoice === "playoffs") stop = { kind: "playoffs", week: lastWeek };
    else if (stopChoice === "date") {
      if (!stopDate) {
        setError("Pick the date bidding stops.");
        return;
      }
      stop = { kind: "date", date: stopDate };
    }
    let opens: { date: string; hour: number; minute: number } | null = null;
    if (openDate) {
      const [hour = 9, minute = 0] = nums(openTime || "09:00", ":", 2);
      opens = { date: openDate, hour, minute };
    }
    setSaving(true);
    try {
      await updateCalendar({ seasonId, opens, stop, eliminatedTeamsCanBid: eliminatedCanBid });
      setSaved(true);
    } catch (e) {
      setError(getErrorMessage(e, "Failed to save the calendar."));
    } finally {
      setSaving(false);
    }
  }

  async function handlePause(paused: boolean) {
    setError(null);
    try {
      await setRunsPaused({ seasonId, paused });
    } catch (e) {
      setError(getErrorMessage(e, "Failed to change the pause."));
    }
  }

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Title order={5}>Season calendar</Title>
        <Text size="sm">{status}</Text>

        {!isCommissioner && (
          <Stack gap={4}>
            <Text size="sm">
              Opens: {opensAt !== undefined ? formatWhen(opensAt) : "as soon as the auction is on"}
            </Text>
            <Text size="sm">Stops: {stopsLabel}</Text>
            <Text size="sm">
              {settings.eliminatedTeamsCanBid === false
                ? "Teams out of the playoffs can't bid."
                : "Teams out of the playoffs can still bid."}
            </Text>
          </Stack>
        )}

        {isCommissioner && (
          <>
            <Group align="flex-end" gap="sm">
              <TextInput
                type="date"
                label="Bidding opens (ET)"
                description="Leave empty to open as soon as the auction is on"
                value={openDate}
                onChange={(e) => setOpenDate(e.currentTarget.value)}
              />
              <TextInput
                type="time"
                label="Time"
                value={openTime}
                onChange={(e) => setOpenTime(e.currentTarget.value)}
                disabled={!openDate}
              />
            </Group>
            {suggestions?.suggestedOpensAt != null && (
              <Anchor
                size="sm"
                component="button"
                type="button"
                onClick={() => {
                  const parts = easternParts(suggestions.suggestedOpensAt!);
                  setOpenDate(parts.date);
                  setOpenTime(parts.time);
                }}
              >
                Use the morning after the draft ({formatWhen(suggestions.suggestedOpensAt)})
              </Anchor>
            )}
            {shortFirstRun !== null && (
              <Alert color="yellow" variant="light">
                The first run would close {formatWhen(shortFirstRun)}, less than a day after
                bidding opens. Managers will have little time to bid on everyone left after the
                draft.
              </Alert>
            )}
            <Select
              label="Bidding stops"
              data={stopOptions}
              value={stopChoice}
              onChange={(value) => value && setStopChoice(value as StopChoice)}
              allowDeselect={false}
            />
            {stopChoice === "date" && (
              <TextInput
                type="date"
                label="Last day of bidding (ET)"
                value={stopDate}
                onChange={(e) => setStopDate(e.currentTarget.value)}
              />
            )}
            {stopChoice === "regularSeason" && (
              <Text size="xs" c="dimmed">
                Managers won&apos;t be able to bid on waiver players during the fantasy playoffs.
              </Text>
            )}
            {stopChoice === "platform" && followsPlatform && stopsAt === undefined && (
              <Text size="xs" c="dimmed">
                InfiniFaab hasn&apos;t read the season&apos;s end from the platform yet. Until it
                does, bidding doesn&apos;t stop.
              </Text>
            )}
            <Text size="xs" c="dimmed">
              No run starts if it would close after the stop. A run that&apos;s open when the stop
              comes closes at the stop.
            </Text>
            <Switch
              label="Teams out of the playoffs can still bid"
              checked={eliminatedCanBid}
              onChange={(e) => setEliminatedCanBid(e.currentTarget.checked)}
            />
            {settings.eliminatedTeamsCanBid === false && eliminatedCount > 0 && (
              <Text size="xs" c="dimmed">
                {eliminatedCount} {eliminatedCount === 1 ? "team is" : "teams are"} out of the
                playoffs and can&apos;t bid.
              </Text>
            )}
            <Group>
              <Button onClick={() => void handleSave()} loading={saving}>
                Save calendar
              </Button>
              {saved && (
                <Text size="sm" c="green">
                  Saved.
                </Text>
              )}
            </Group>
            <Group>
              <Button
                variant="default"
                onClick={() => void handlePause(!settings.runsPaused)}
                disabled={!settings.enabled || ended}
              >
                {settings.runsPaused ? "Resume runs" : "Pause runs"}
              </Button>
              <Text size="xs" c="dimmed" style={{ flex: 1 }}>
                {settings.runsPaused
                  ? "Resuming starts the next weekly run right away."
                  : "A pause starts no new runs. Runs already open keep bidding and close as scheduled."}
              </Text>
            </Group>
          </>
        )}

        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
      </Stack>
    </Card>
  );
}
