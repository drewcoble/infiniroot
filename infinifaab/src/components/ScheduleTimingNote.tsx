import type { GenericId as Id } from "convex/values";
import { Alert, Stack, Text } from "@mantine/core";
import { useScheduleTiming, type ScheduleTimingArgs } from "@shared-core/useScheduleTiming";

// "4 hr 59 min", "2 hr", "2 days 4 hr" - rounded down to the minute.
function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours > 0) parts.push(`${hours} hr`);
  if (minutes > 0 && days === 0) parts.push(`${minutes} min`);
  return parts.length > 0 ? parts.join(" ") : "0 min";
}

// "Wednesday 2:59 AM ET" - the auction's own time zone, like the close.
function formatEastern(at: number): string {
  const label = new Date(at).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${label} ET`;
}

// Story 89: whether the schedule leaves the commissioner time to add
// winners on the platform before the players clear waivers there - from
// the form's unsaved values, so it follows edits before Save. Used by
// Settings and the setup flow's schedule step (story 88). Yahoo only
// for now (convex/lib/platformTiming.ts); renders nothing elsewhere.
export function ScheduleTimingNote({
  seasonId,
  schedule,
}: {
  seasonId: Id<"seasons">;
  schedule: ScheduleTimingArgs;
}) {
  const timing = useScheduleTiming(seasonId, schedule, true);
  if (!timing) return null;
  const { weekly, daily } = timing;
  const min = formatDuration(timing.minWindowMs);
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Time to add winners on Yahoo
      </Text>
      {weekly.status === "afterPlatformRun" ? (
        <Alert color="yellow" variant="light">
          This close comes after Yahoo&apos;s weekly waiver run ({formatEastern(weekly.platformRunAt)}),
          so the week&apos;s waiver players become free agents on Yahoo before InfiniFaab&apos;s
          results are in. Pick a close before Yahoo&apos;s run, like Tuesday night.
        </Alert>
      ) : (
        <Text size="sm">
          Weekly run: {formatDuration(weekly.windowMs)} from your close to Yahoo&apos;s waiver run (
          {formatEastern(weekly.platformRunAt)}).
        </Text>
      )}
      {weekly.status === "tooShort" && (
        <Alert color="yellow" variant="light">
          That&apos;s under {min}. Players still on Yahoo waivers become free agents at
          Yahoo&apos;s waiver run, so there may not be time to add every winner. An earlier
          close gives you more time.
        </Alert>
      )}
      {daily.status === "clearsBeforeClose" ? (
        <Alert color="yellow" variant="light">
          Some dropped players clear Yahoo waivers before their InfiniFaab run closes, and any
          manager can add them first. Set the days until a dropped player is up for bid to 1, or
          close earlier in the day.
        </Alert>
      ) : (
        <Text size="sm">
          Dropped players: a player dropped just after midnight clears Yahoo waivers{" "}
          {formatDuration(daily.windowMs)} after their run closes.
        </Text>
      )}
      {daily.status === "tooShort" && (
        <Alert color="yellow" variant="light">
          That&apos;s under {min} to add a dropped player&apos;s winner before the player becomes
          a free agent on Yahoo. An earlier close gives you more time.
        </Alert>
      )}
      <Text size="xs" c="dimmed">
        Based on InfiniFaab&apos;s recommended Yahoo settings: Game Time - Tuesday waivers, with
        players on waivers for {daily.platformWaiverDays} days.
      </Text>
    </Stack>
  );
}
