import { Crosshair, ThumbsDown, type LucideIcon } from "lucide-react";
import type { PlayerTag } from "../../types";

// One button in the detail card's action row - Target / Avoid, Nominate,
// Draft, Remove pick... `tinted` fills it with its color (a selected tag,
// the main action); `keepOpen` leaves the card up after it's tapped (a tag
// toggle you want to see change), otherwise tapping it closes the card.
export interface DraftCardAction {
  key: string;
  label: string;
  icon?: LucideIcon | undefined;
  color: string;
  tinted?: boolean | undefined;
  pressed?: boolean | undefined;
  disabled?: boolean | undefined;
  keepOpen?: boolean | undefined;
  onClick: () => void;
}

// Target / Avoid toggles - same tag again clears it (convex/infinidraft/
// draft/tags.ts's setPlayerTag).
export function tagActions(
  tag: PlayerTag | undefined,
  onSetTag: (tag: PlayerTag) => void,
): DraftCardAction[] {
  return [
    {
      key: "target",
      label: "Target",
      icon: Crosshair,
      color: "green",
      tinted: tag === "target",
      pressed: tag === "target",
      keepOpen: true,
      onClick: () => onSetTag("target"),
    },
    {
      key: "avoid",
      label: "Avoid",
      icon: ThumbsDown,
      color: "red",
      tinted: tag === "avoid",
      pressed: tag === "avoid",
      keepOpen: true,
      onClick: () => onSetTag("avoid"),
    },
  ];
}
