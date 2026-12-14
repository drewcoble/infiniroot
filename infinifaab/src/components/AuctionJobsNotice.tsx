import type { GenericId as Id } from "convex/values";
import { Alert, Stack, Text } from "@mantine/core";
import { formatSyncTime } from "../lib/formatSyncTime";
import {
  usePlatformSyncStatus,
  type FailingJobNotice,
} from "@shared-core/usePlatformSyncStatus";

// The commissioner's Dashboard notice while one of InfiniFaab's scheduled
// jobs keeps failing for this league (story 112, convex/infinileague/
// auction/jobHealth.ts): a run that didn't close, the check that opens and
// closes runs, drop detection or the Yahoo waiver refresh. Roster sync
// failures have their own notice (PlatformSyncNotice). Same query as that
// notice, so it adds no subscription.
export function AuctionJobsNotice({ seasonId }: { seasonId: Id<"seasons"> }) {
  const status = usePlatformSyncStatus(seasonId);
  const notices = status?.failingJobs ?? [];
  if (notices.length === 0) return null;
  const heading =
    notices.length === 1 ? title(notices[0]!) : "InfiniFaab hit a few problems with this league";

  return (
    <Alert color="red" variant="light" title={heading}>
      <Stack gap="xs">
        {notices.map((notice) => (
          <Text size="sm" key={notice.job}>
            {describe(notice, status?.provider ?? null)}
          </Text>
        ))}
      </Stack>
    </Alert>
  );
}

function title(notice: FailingJobNotice): string {
  switch (notice.job) {
    case "close":
      return "A run didn't close";
    case "cycleBackstop":
      return "InfiniFaab's run check is failing";
    case "dropDetection":
      return "InfiniFaab can't check for dropped players";
    case "waiverRefresh":
      return "InfiniFaab can't refresh the waiver list";
  }
}

const RUN_NAMES: Record<NonNullable<FailingJobNotice["cycleType"]>, string> = {
  weekly: "weekly run",
  daily: "daily run",
  playerDrop: "drop run",
  manual: "manual run",
};

function describe(notice: FailingJobNotice, provider: string | null): string {
  const since = formatSyncTime(notice.failingSince);
  switch (notice.job) {
    case "close": {
      const run = notice.cycleType ? RUN_NAMES[notice.cycleType] : "run";
      const due = notice.closesAt !== undefined ? ` due ${formatSyncTime(notice.closesAt)}` : "";
      return (
        `The ${run}${due} didn't close because of an error, so its results aren't in yet. ` +
        "InfiniFaab tries again every 15 minutes."
      );
    }
    case "cycleBackstop":
      return (
        `InfiniFaab's regular check of this league's runs has failed since ${since}. ` +
        "It opens the next weekly run and closes any run that missed its time, " +
        "so a run may not open or close on schedule until it works again."
      );
    case "dropDetection":
      return (
        `InfiniFaab hasn't been able to check ${provider ?? "your league's platform"} for ` +
        `dropped players since ${since}. Players dropped since then may miss their daily run.`
      );
    case "waiverRefresh":
      return (
        `InfiniFaab hasn't been able to refresh ${provider ?? "the"} waiver list since ${since}, ` +
        "so the board may still show players who have cleared waivers. " +
        "Each close still checks the waiver list again first."
      );
  }
}
