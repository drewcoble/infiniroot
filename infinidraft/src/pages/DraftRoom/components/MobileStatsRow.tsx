import { createPortal } from "react-dom";
import { Box } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { MOBILE_STATS_ROW_HEIGHT } from "../../../constants/general";
import { MOBILE_HEADER_HEIGHT } from "@shared/constants";

interface MobileStatsRowProps {
  maxBid: number;
  planSafe: number | null;
  openSlots: number;
  perOpenSlot: number;
}

// Condensed, single-row version of the desktop sidebar's budget panel (see
// DraftTopBar.tsx's StatGroups) - four glass pills floating
// directly under the glass header on mobile (top: MOBILE_HEADER_HEIGHT), no
// bar behind them, like the header's own pieces: the page scrolls beneath,
// and each pill carries the position filter chips' floating glass so it
// stays legible over it. Every mobile
// layout that renders this must also reserve MOBILE_STATS_ROW_HEIGHT of top
// padding, on top of MOBILE_HEADER_HEIGHT (see draft route layout).
//
// Portaled to document.body rather than rendered inline - same reasoning as
// DraftFab's own comment: this is a plain pos="fixed" Box (not one of
// Mantine's Portal-backed overlays), so it needs to escape whatever
// ancestor DraftTopBar happens to be mounted under (the auction sidebar's
// Group column, in particular) to reliably resolve `top` against the
// viewport rather than that ancestor on WebKit/iOS.
export function MobileStatsRow({
  maxBid,
  planSafe,
  openSlots,
  perOpenSlot,
}: MobileStatsRowProps) {
  const stats = [
    { label: "Max Bid", value: `$${Math.max(maxBid, 0)}`, color: "inherit" },
    {
      label: "Budget +/-",
      value:
        planSafe === null
          ? "—"
          : planSafe > 0
            ? `+$${planSafe}`
            : `-$${Math.abs(planSafe)}`,
      color:
        planSafe === null
          ? "inherit"
          : planSafe > 0
            ? "green"
            : planSafe < 0
              ? "red"
              : "inherit",
    },
    { label: "Open", value: openSlots.toString(), color: "inherit" },
    { label: "/Slot", value: `$${perOpenSlot.toFixed(1)}`, color: "inherit" },
  ];

  return createPortal(
    <Box
      hiddenFrom="sm"
      pos="fixed"
      top={MOBILE_HEADER_HEIGHT}
      left={12}
      right={12}
      style={{
        // Below AppHeader (see its own zIndex comment for why it sits under
        // BottomNav now too), one notch lower to keep that stacking.
        zIndex: 185,
        height: MOBILE_STATS_ROW_HEIGHT,
        maxWidth: 480,
        marginInline: "auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 6,
        // Taps between the pills fall through to the page.
        pointerEvents: "none",
      }}
    >
      {stats.map((stat) => (
        <span
          key={stat.label}
          className={glass.filterChip}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "0 10px",
            cursor: "default",
            pointerEvents: "auto",
            fontFamily: "var(--app-font-body)",
            fontSize: 12,
          }}
        >
          <span style={{ color: "rgb(var(--glass-fg-rgb) / 0.6)" }}>{stat.label}</span>
          <span
            className="num"
            style={{
              fontSize: 14,
              color:
                stat.color === "inherit"
                  ? "var(--glass-fg)"
                  : `light-dark(var(--mantine-color-${stat.color}-8), var(--mantine-color-${stat.color}-4))`,
            }}
          >
            {stat.value}
          </span>
        </span>
      ))}
    </Box>,
    document.body,
  );
}
