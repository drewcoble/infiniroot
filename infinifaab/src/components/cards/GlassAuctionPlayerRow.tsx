import { useId, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { FittedName } from "@shared/glass/FittedName";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import { GlassPopover } from "@shared/glass/GlassPopover";
import { useExpandableCard } from "@shared/glass/useExpandableCard";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import highlightClasses from "./auctionHighlight.module.css";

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
  // Story 102 (all optional, so older callers look the same):
  // a part of the note shown in the warning color after the rest (a close
  // that's coming up soon),
  noteWarning?: string | undefined;
  // the whole card tinted green when you're winning, red when outbid,
  highlight?: "win" | "out" | undefined;
  // and a badge after the name's other badges ("Fix" on an invalid bid).
  badge?: { label: string; color: string } | undefined;
}

// One player in the auction lists (Players, Bids) - infinileague's glass
// Free Agents row (rank chip, headshot, name + badges | price, position +
// team | bid count, then a note line). Tapping the card bids on him;
// `onBid` absent means he isn't biddable right now (no open cycle, or no
// team to bid with).
export function GlassAuctionPlayerRow({
  data,
  onBid,
  renderDetail,
}: {
  data: GlassAuctionPlayerRowData;
  onBid?: (() => void) | undefined;
  // Story 102: a press and hold opens this detail card (a tap still bids).
  // It gets the close callback and the id its title should carry.
  renderDetail?: ((close: () => void, titleId: string) => ReactNode) | undefined;
}) {
  const label = [
    `${data.rank}`,
    data.name,
    `${data.position}${data.positionRank > 0 ? ` ${data.positionRank}` : ""}`,
    data.team,
    data.isRookie ? "rookie" : null,
    data.injury?.status,
    data.badge?.label,
    data.highlight === "win" ? "you're winning" : data.highlight === "out" ? "outbid" : null,
    data.price ? `price ${data.price}` : null,
    data.bidLine || null,
    data.note || null,
    data.noteWarning || null,
  ]
    .filter(Boolean)
    .join(", ");
  const titleId = useId();
  // Always called (hooks can't be conditional); only wired up to the card
  // when there's a detail card to open.
  const expandable = useExpandableCard(label, { onTap: onBid ?? (() => {}) });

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
        {...(renderDetail
          ? {
              ...expandable.cardProps,
              // The keyboard's menu key (or Shift+F10) opens the details,
              // since Enter and Space bid.
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault();
                  expandable.open();
                  return;
                }
                expandable.cardProps.onKeyDown(event);
              },
              role: "button",
              "aria-haspopup": "dialog" as const,
              "aria-expanded": expandable.expanded,
              "aria-disabled": !onBid,
              "aria-description": onBid
                ? "Bid. Press and hold for details"
                : "Press and hold for details",
            }
          : {
              role: "button",
              tabIndex: 0,
              "aria-label": label,
              "aria-disabled": !onBid,
              "aria-description": onBid ? "Bid" : undefined,
              onClick: onBid,
              onKeyDown: handleKeyDown,
            })}
        className={[
          classes.card,
          classes.wide,
          (data.note || data.noteWarning) ? classes.freeAgentRowNoted : classes.playerRow,
          classes.withHeadshot,
          (onBid || renderDetail) && classes.pressable,
          data.highlight === "win" && highlightClasses.win,
          data.highlight === "out" && highlightClasses.out,
          expandable.pressing && classes.pressing,
          expandable.expanded && classes.hidden,
        ]
          .filter(Boolean)
          .join(" ")}
        style={onBid || renderDetail ? undefined : { cursor: "default" }}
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
          {data.badge && (
            <span className={`${classes.pill} ${classes.nameBadge}`} style={pillStyle(data.badge.color)}>
              {data.badge.label}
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
        {(data.note || data.noteWarning) && (
          <div className={classes.freeAgentNote}>
            <span className={classes.gameLineText}>
              {data.note}
              {data.note && data.noteWarning ? " · " : ""}
              {data.noteWarning && (
                <span className={highlightClasses.warnText}>{data.noteWarning}</span>
              )}
            </span>
          </div>
        )}
      </div>
      {renderDetail && expandable.anchor && (
        <GlassPopover anchor={expandable.anchor} onClose={expandable.close} labelledBy={titleId}>
          {renderDetail(expandable.close, titleId)}
        </GlassPopover>
      )}
    </div>
  );
}
