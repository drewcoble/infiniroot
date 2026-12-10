import type { CSSProperties, KeyboardEvent } from "react";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { FittedName } from "@shared/glass/FittedName";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import classes from "@shared/glass/GlassMatchupCard.module.css";

export interface GlassAuctionPlayerRowData {
  fpid: number;
  // League-wide ROS rank - the chip outside the card.
  rank: number;
  name: string;
  position: Position;
  positionRank: number;
  team: string | null;
  isRookie: boolean;
  injury?: { status: string; statusShort: string } | undefined;
  // Big on the name's row: the current price ("$14"), "" with no bids yet.
  price: string;
  // Tints the price - green when you're winning, red when outbid.
  priceColor?: "green" | "red" | undefined;
  // Small under the price: "3 bids", "Max $20".
  bidLine: string;
  // Dimmed third line: leading team, cycle, close time.
  note: string;
}

// One player in the auction lists (Players, Bids) - infinileague's glass
// Free Agents row (rank chip, headshot, name + badges | price, position +
// team | bid count, then a note line). Tapping the card bids on him;
// `onBid` absent means he isn't biddable right now (no open cycle, or no
// team to bid with).
export function GlassAuctionPlayerRow({
  data,
  onBid,
}: {
  data: GlassAuctionPlayerRowData;
  onBid?: (() => void) | undefined;
}) {
  const label = [
    `${data.rank}`,
    data.name,
    `${data.position}${data.positionRank > 0 ? ` ${data.positionRank}` : ""}`,
    data.team,
    data.isRookie ? "rookie" : null,
    data.injury?.status,
    data.price ? `price ${data.price}` : null,
    data.bidLine || null,
    data.note || null,
  ]
    .filter(Boolean)
    .join(", ");

  const handleKeyDown = (event: KeyboardEvent) => {
    if (onBid && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onBid();
    }
  };

  return (
    <div className={classes.rosterRow}>
      <span
        className={`${classes.pill} ${classes.slotChip} ${classes.rankChip}`}
        style={rankPillStyle(false)}
        aria-hidden
      >
        {data.rank}
      </span>
      <div
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-disabled={!onBid}
        aria-description={onBid ? "Bid" : undefined}
        onClick={onBid}
        onKeyDown={handleKeyDown}
        className={[
          classes.card,
          classes.wide,
          data.note ? classes.freeAgentRowNoted : classes.playerRow,
          classes.withHeadshot,
          onBid && classes.pressable,
        ]
          .filter(Boolean)
          .join(" ")}
        style={onBid ? undefined : { cursor: "default" }}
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
        <div
          className={`${classes.widePoints} ${classes.points}`}
          style={
            data.priceColor
              ? ({
                  color: `light-dark(var(--mantine-color-${data.priceColor}-7), var(--mantine-color-${data.priceColor}-4))`,
                } as CSSProperties)
              : undefined
          }
        >
          {data.price}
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
        <div className={classes.wideProj}>{data.bidLine}</div>
        {data.note && (
          <div className={classes.freeAgentNote}>
            <span className={classes.gameLineText}>{data.note}</span>
          </div>
        )}
      </div>
    </div>
  );
}
