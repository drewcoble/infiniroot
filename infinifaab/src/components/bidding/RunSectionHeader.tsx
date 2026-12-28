import { Group, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { formatCountdown } from "@shared-core/countdown";
import { closingSoon, formatCloseTime } from "../../lib/auctionRuns";
import highlight from "../cards/auctionHighlight.module.css";

// A run's heading on the Players and Bids tabs (story 102): its name on the
// left, "Closes Tue 10:00 PM ET · in 1d 6h" on the right - in the warning
// color once it's within the hour.
export function RunSectionHeader({ label, closesAt }: { label: string; closesAt?: number }) {
  return (
    <Group justify="space-between" align="baseline" gap="xs" wrap="nowrap">
      <span className={glass.sectionLabel}>{label}</span>
      {closesAt !== undefined && (
        <Text
          size="xs"
          ta="right"
          {...(closingSoon(closesAt) ? { className: highlight.warnText ?? "" } : { c: "dimmed" })}
        >
          Closes {formatCloseTime(closesAt)} · in {formatCountdown(closesAt)}
        </Text>
      )}
    </Group>
  );
}
