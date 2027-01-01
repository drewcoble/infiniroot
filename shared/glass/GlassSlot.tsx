import type { ReactNode } from "react";
import classes from "./GlassMatchupCard.module.css";

// Space between glass cards stacked in a list - in slots or on the page.
export const CARD_GAP = 12;

// A light in the slot's floor, shining through the frosted card: green
// while the player's game is on, red for a starter who can't play, dim and
// warm once a starter's game is final.
export type SlotLight = "live" | "alert" | "final";

// The indent in the page a rostered player's card sits in (see .slot).
// Cards that don't fill a roster slot (Players, Free Agents) go without and
// lie on the page. An empty slot is EmptyGlassCard / .wideEmpty.
export function GlassSlot({
  light,
  children,
}: {
  light?: SlotLight | undefined;
  children: ReactNode;
}) {
  return (
    <div
      className={[
        classes.slot,
        light && classes.slotLit,
        light === "live" && classes.slotLive,
        light === "alert" && classes.slotAlert,
        light === "final" && classes.slotFinal,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
}
