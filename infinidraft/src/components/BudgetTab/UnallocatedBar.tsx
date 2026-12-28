import type { CSSProperties } from "react";
import { Box } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { tintedTextColor } from "@shared/glass/pills";
import { BUDGET_UNALLOCATED_BAR_HEIGHT } from "../../constants/general";
import {
  unallocatedBadgeColor,
  unallocatedBadgeLabel,
} from "../../lib/unallocatedBadge";

interface UnallocatedBarProps {
  unallocated: number;
  isDirty: boolean;
  top: number;
}

function TintedPill({ color, label }: { color: string; label: string }) {
  return (
    <span
      className={`${glass.filterChip} ${glass.filterChipSelected}`}
      style={
        {
          display: "inline-flex",
          alignItems: "center",
          cursor: "default",
          pointerEvents: "auto",
          "--pill-tint": `var(--mantine-color-${color}-5)`,
          "--chip-text": tintedTextColor(color),
        } as CSSProperties
      }
    >
      {label}
    </span>
  );
}

// Save state and what's left to allocate, as two floating glass pills under
// the header on mobile (and under the auction stats pills on the live
// Budget tab) - no bar behind them, same as MobileStatsRow.
export function UnallocatedBar({
  unallocated,
  isDirty,
  top,
}: UnallocatedBarProps) {
  return (
    <Box
      hiddenFrom="sm"
      pos="fixed"
      top={top}
      left={12}
      right={12}
      style={{
        zIndex: 185,
        height: BUDGET_UNALLOCATED_BAR_HEIGHT,
        maxWidth: 480,
        marginInline: "auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        pointerEvents: "none",
      }}
    >
      <TintedPill
        color={isDirty ? "yellow" : "teal"}
        label={isDirty ? "Unsaved changes" : "All changes saved"}
      />
      <TintedPill color={unallocatedBadgeColor(unallocated)} label={unallocatedBadgeLabel(unallocated)} />
    </Box>
  );
}
