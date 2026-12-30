import { Stack } from "@mantine/core";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { CARD_GAP } from "@shared/glass/GlassSlot";

// Loading placeholder in the glass player card's shape - chip, headshot
// well, name and detail bars, value - a few deep, so a tab's first load
// shows the page's outline instead of an empty screen after the splash.
export function GlassSkeletonList({ count = 8 }: { count?: number }) {
  return (
    <Stack gap={CARD_GAP} py="sm" aria-busy aria-label="Loading">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={classes.rosterRow} aria-hidden>
          <span className={`${classes.pill} ${classes.slotChip} ${classes.rankChip}`} />
          <div
            className={`${classes.card} ${classes.wide} ${classes.playerRow} ${classes.withHeadshot} ${classes.wideSkeleton}`}
          >
            <span className={`${classes.skeletonBar} ${classes.headshot}`} />
            <span
              className={`${classes.skeletonBar} ${classes.wideName}`}
              style={{ width: "55%", height: 14 }}
            />
            <span
              className={`${classes.skeletonBar} ${classes.widePoints}`}
              style={{ width: 40, height: 15 }}
            />
            <span
              className={`${classes.skeletonBar} ${classes.wideDetail}`}
              style={{ width: "60%", height: 12 }}
            />
          </div>
        </div>
      ))}
    </Stack>
  );
}
