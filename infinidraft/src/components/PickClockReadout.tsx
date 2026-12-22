import glass from "@shared/glass/GlassMatchupCard.module.css";
import {
  formatPickClock,
  pickClockStatusText,
  type PickClockView,
} from "../hooks/usePickClock";

interface PickClockReadoutProps {
  view: PickClockView;
  size?: "large" | "small";
  align?: "left" | "right";
}

const ALERT_COLOR =
  "light-dark(var(--mantine-color-red-7), var(--mantine-color-red-4))";

// The pick clock in the glass draft room (desktop card and mobile sheet).
// Barlow, not the dot font: the dot font is reserved for real points and
// game status.
export function PickClockReadout({
  view,
  size = "large",
  align = "right",
}: PickClockReadoutProps) {
  const value =
    view.kind === "expired" ? "0:00" : formatPickClock(view.remainingMs);
  const alert =
    !view.autopick &&
    (view.kind === "expired" || (view.kind === "running" && view.urgent));
  const stopped = view.kind === "paused" || view.kind === "overnight";
  return (
    <div style={{ textAlign: align, minWidth: 0 }}>
      <div
        style={{
          fontFamily: '"Barlow", sans-serif',
          fontWeight: 700,
          fontSize: size === "large" ? 28 : 18,
          lineHeight: 1.1,
          fontVariantNumeric: "tabular-nums",
          color: alert ? ALERT_COLOR : undefined,
          opacity: stopped ? 0.6 : 1,
        }}
      >
        {value}
      </div>
      <span
        className={glass.sectionLabel}
        style={alert ? { color: ALERT_COLOR } : undefined}
      >
        {pickClockStatusText(view)}
      </span>
    </div>
  );
}
