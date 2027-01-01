import type { RosterSlotCounts } from "./rosterSlots";

const STARTER_SLOTS = [
  "QB",
  "SUPERFLEX",
  "RB",
  "WR",
  "FLEX",
  "TE",
  "DST",
  "K",
] as const satisfies readonly (keyof RosterSlotCounts)[];

export type StarterSlot = (typeof STARTER_SLOTS)[number];

// The starting spots a lineup leaves open: the league's own slot counts less
// the slots its players fill, one entry per open spot. For Yahoo and ESPN,
// which only list rostered players, so a spot with nobody in it is otherwise
// missing from the lineup entirely. None when no player has a slot - the
// lineup wasn't read, rather than left empty.
export function emptyStarterSlots(
  filledSlots: readonly (string | undefined)[],
  rosterSlots: RosterSlotCounts,
): StarterSlot[] {
  if (filledSlots.every((slot) => slot === undefined)) return [];
  return STARTER_SLOTS.flatMap((slot) => {
    const filled = filledSlots.filter((filledSlot) => filledSlot === slot).length;
    return Array.from({ length: Math.max(rosterSlots[slot] - filled, 0) }, () => slot);
  });
}
