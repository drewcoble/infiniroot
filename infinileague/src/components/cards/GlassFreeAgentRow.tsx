import type { CSSProperties } from "react";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { pillStyle } from "@shared/league/components/cards/cardShared";
import { FittedName } from "@shared/glass/FittedName";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import { useExpandableCard } from "@shared/glass/useExpandableCard";
import { PlayerPopover } from "@shared/league/components/player/PlayerPopover";
import { usePlayerPopoverQueries } from "@shared/league/components/player/usePlayerPopoverQueries";
import classes from "@shared/glass/GlassMatchupCard.module.css";

export interface GlassFreeAgentRowData {
  fpid: number;
  // Place in the list, in the page's sort order.
  rank: number;
  name: string;
  position: Position;
  positionRank: number;
  team: string | null;
  isRookie: boolean;
  injury?: { status: string; statusShort: string } | undefined;
  // "$14" - the market bid; "" when nobody's bidding on this player.
  bid: string;
  // Shown in place of the bid when the list is sorted by
  // usage: the actual score (or season average) big, the projection small.
  usage?: { actual: string; projection: string };
  // Injured-teammate note - dimmed on a third line (truncated), in full in
  // the popover.
  boostReason: string | null;
}

const RANK_CHIP_STYLE = {
  color: "var(--glass-fg)",
  fontFamily: "var(--font-numeric)",
  "--pill-tint": "var(--mantine-color-gray-5)",
} as CSSProperties;

// One Free Agents row in the Players board's glass layout (see
// GlassPlayerRow): name with injury/rookie badges | market bid, then
// position + NFL team, then any injured-teammate note.
// Long-press (or Enter/Space) opens the PlayerPopover (bid tiles and the
// full note included).
export function GlassFreeAgentRow({ data }: { data: GlassFreeAgentRowData }) {
  const note = data.boostReason;
  const label = [
    `${data.rank}`,
    data.name,
    `${data.position}${data.positionRank > 0 ? ` ${data.positionRank}` : ""}`,
    data.team,
    data.isRookie ? "rookie" : null,
    data.injury?.status,
    ...(data.usage
      ? [data.usage.actual ? `usage ${data.usage.actual}` : null, data.usage.projection || null]
      : [data.bid ? `bid ${data.bid}` : null]),
    note || null,
  ]
    .filter(Boolean)
    .join(", ");
  const { cardProps, anchor, expanded, pressing, close } = useExpandableCard(label);
  // Start the popover's data loading as soon as a press begins, so it
  // opens fully drawn (see usePlayerPopoverQueries).
  usePlayerPopoverQueries(data.fpid, pressing || expanded);

  return (
    <div className={classes.rosterRow}>
      <span
        className={`${classes.pill} ${classes.slotChip} ${classes.rankChip}`}
        style={RANK_CHIP_STYLE}
        aria-hidden
      >
        {data.rank}
      </span>
      <div
        {...cardProps}
        className={[
          classes.card,
          classes.wide,
          note ? classes.freeAgentRowNoted : classes.playerRow,
          classes.withHeadshot,
          classes.pressable,
          pressing && classes.pressing,
          expanded && classes.hidden,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <PlayerHeadshot fpid={data.fpid} position={data.position} team={data.team} />
        <div className={`${classes.wideName} ${classes.teamCardName}`}>
          <FittedName name={data.name} shorten={data.position !== "DST"} />
          {data.isRookie && (
            <span className={`${classes.pill} ${classes.nameBadge}`} style={pillStyle("grape")}>
              R
            </span>
          )}
          {data.injury && (
            <span
              className={`${classes.pill} ${classes.nameBadge}`}
              style={pillStyle(injuryColor(data.injury.status))}
            >
              {data.injury.statusShort}
            </span>
          )}
        </div>
        <div className={`${classes.widePoints} ${classes.points}`}>
          {data.usage ? data.usage.actual : data.bid}
        </div>
        <div className={classes.wideDetail}>
          <span className={classes.pill} style={pillStyle(positionColorOrDefault(data.position))}>
            {data.position}
            {data.positionRank > 0 ? data.positionRank : ""}
          </span>
          {data.team && (
            <span className={`${classes.gameLine} ${classes.wideGameLine}`}>
              <span className={classes.gameLineText}>{data.team}</span>
            </span>
          )}
        </div>
        <div className={classes.wideProj}>{data.usage?.projection}</div>
        {note && (
          <div className={classes.freeAgentNote}>
            <span className={classes.gameLineText}>{note}</span>
          </div>
        )}
      </div>

      {anchor && (
        <PlayerPopover
          fpid={data.fpid}
          anchor={anchor}
          onClose={close}
        />
      )}
    </div>
  );
}
