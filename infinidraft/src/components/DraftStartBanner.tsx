import { useEffect, useState } from "react";
import { Text } from "@mantine/core";
import { formatDraftStart, formatTimeUntil } from "../lib/draftStart";

interface DraftStartBannerProps {
  scheduledStartAt: number | undefined;
}

// Before the draft starts: when it's set to start, with a countdown that
// refreshes each minute (story 490, design D15). Nothing when no time is
// set - the first pick starts the draft then.
export function DraftStartBanner({ scheduledStartAt }: DraftStartBannerProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (scheduledStartAt === undefined) return;
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [scheduledStartAt]);

  if (scheduledStartAt === undefined) return null;
  return (
    <Text size="sm">
      Draft starts{" "}
      <Text component="span" fw={600}>
        {formatDraftStart(scheduledStartAt)}
      </Text>{" "}
      <Text component="span" c="dimmed">
        ({formatTimeUntil(scheduledStartAt, now)})
      </Text>
    </Text>
  );
}
