import type { CycleType } from "@shared-core/CycleType";
import type { TieStatus } from "@shared-core/useTieStatus";
import { closingSoon, formatCloseTime, runLabel } from "./auctionRuns";

// What a player card's dimmed third line says on the Players and Bids tabs
// (story 102). Only public board data plus your own bid - never another
// team's max.
export interface AuctionNoteInput {
  leadingTeamName: string | null;
  onWaiver: boolean;
  leaderShortDrop: boolean;
  category: "winning" | "outbid" | "other" | null;
  myMaxBid: number | null;
  myTie: TieStatus | null;
  cycleType: CycleType;
  closesAt: number | null;
  // The run's name and close time, for a card not under its own run's
  // header (the Players tab lists every open run together).
  showRun: boolean;
}

export function auctionNote(input: AuctionNoteInput): {
  note: string;
  noteWarning: string | undefined;
} {
  const tie = input.myTie;
  const leader = input.leadingTeamName
    ? `${input.leadingTeamName} leads${input.onWaiver ? " on waiver" : ""}${
        input.leaderShortDrop ? ", flagged" : ""
      }`
    : null;
  const myMax = input.myMaxBid !== null ? `$${input.myMaxBid}` : null;
  const parts: Array<string | null> =
    input.category === "winning"
      ? [
          myMax ? `Your max ${myMax}` : null,
          tie?.leading && tie.myWaiverApplied && tie.myWaiverPosition !== null
            ? `your waiver #${tie.myWaiverPosition}`
            : null,
        ]
      : input.category === "outbid"
        ? [
            leader,
            tie && !tie.leading ? `tied at $${tie.price}, not winning` : null,
            myMax ? `${leader ? "your" : "Your"} max ${myMax}` : null,
          ]
        : [leader];

  let noteWarning: string | undefined;
  if (input.showRun && input.cycleType !== "weekly") {
    parts.push(runLabel(input.cycleType));
    if (input.closesAt !== null) {
      const close = `closes ${formatCloseTime(input.closesAt)}`;
      if (closingSoon(input.closesAt)) noteWarning = close;
      else parts.push(close);
    }
  }
  return { note: parts.filter((part): part is string => !!part).join(" · "), noteWarning };
}
