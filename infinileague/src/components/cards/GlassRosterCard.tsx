import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault } from "@shared/positionColors";
import {
  ariaSummary,
  fadesWhenFinal,
  formatPoints,
  formatProj,
  pillStyle,
  positionBadge,
  slotLight,
  type GlassMatchupCardData,
} from "@shared/league/components/cards/cardShared";
import { FittedName } from "@shared/glass/FittedName";
import { GameLineText } from "@shared/league/components/cards/GameLineText";
import { GameStatusGlyph } from "@shared/league/components/cards/GameStatusGlyph";
import { GlassSlotChip } from "@shared/league/components/cards/GlassMatchupCard";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import { PlayerPopover } from "@shared/league/components/player/PlayerPopover";
import { usePlayerPopoverQueries } from "@shared/league/components/player/usePlayerPopoverQueries";
import { PointsMeter } from "@shared/league/components/cards/PointsMeter";
import { GlassSlot } from "@shared/glass/GlassSlot";
import { useExpandableCard } from "@shared/glass/useExpandableCard";
import classes from "@shared/glass/GlassMatchupCard.module.css";

// Full-width (My Team) version of the glass player card - same pieces as
// GlassMatchupCard, laid out for a full row on mobile: the roster slot chip
// sits outside the card on the left (like the Matchup tab's slot chips
// between columns), and inside it the player's headshot (see
// PlayerHeadshot), then the full name (and injury badge) with position/game
// beneath, status (live clock / icon) on the name's row with the projection
// and actual score on the game line's row, and the meter running the width
// underneath. Full names when they fit (see FittedName).
export function GlassRosterCard({
  data,
  slot,
  scaleMax,
}: {
  data: GlassMatchupCardData;
  slot: string;
  scaleMax: number;
}) {
  const isLive = data.gameState === "live";
  const isBye = data.gameState === "bye";
  const { cardProps, anchor, expanded, pressing, close } = useExpandableCard(
    `${slot}, ${ariaSummary(data)}`,
  );
  // Start the popover's data loading as soon as a press begins, so it
  // opens fully drawn (see usePlayerPopoverQueries).
  usePlayerPopoverQueries(data.fpid, pressing || expanded);

  return (
    <div className={classes.rosterRow}>
      <GlassSlotChip label={slot} />
      <GlassSlot light={slotLight(data)}>
        <div
          {...cardProps}
          className={[
            classes.card,
            classes.wide,
            classes.withHeadshot,
            classes.pressable,
            isBye && classes.wideBye,
            isBye && !data.cantPlay && classes.muted,
            fadesWhenFinal(data) && classes.finalCard,
            pressing && classes.pressing,
            expanded && classes.hidden,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <PlayerHeadshot fpid={data.fpid} position={data.position} team={data.team} />
          {/* Two shared rows so each side lines up with the other: name |
              status icon + points, then position/injury/game | projection. */}
          {/* Injury badge after the name, same as the Matchup cards. */}
          <div className={`${classes.nameRow} ${classes.wideName}`} aria-hidden>
            <FittedName name={data.name} shorten={data.position !== "DST"} />
            {data.injury && (
              <span
                className={`${classes.pill} ${classes.nameBadge}`}
                style={pillStyle(injuryColor(data.injury.status))}
                title={data.injury.status}
              >
                {data.injury.statusShort}
              </span>
            )}
          </div>
          <div className={classes.widePoints} aria-hidden>
            {/* Status on the name row - the clock beside the live dot,
                "FINAL" once it's over, the clock icon before kickoff (the game
                line below then shows just the opponent when live or final) -
                same as the Matchup cards' top row. */}
            {isLive && data.status && <span className={classes.topClock}>{data.status}</span>}
            {data.gameState === "final" && <span className={classes.topClock}>FINAL</span>}
            <GameStatusGlyph state={data.gameState} />
          </div>

          <div className={classes.wideDetail} aria-hidden>
            <span className={classes.pill} style={pillStyle(positionColorOrDefault(data.position))}>
              {positionBadge(data)}
            </span>
            <span
              className={`${classes.gameLine} ${classes.wideGameLine} ${classes.wideGameLineFill}`}
            >
              <GameLineText data={data} statusInTopRow />
            </span>
          </div>
          {/* The numbers share the second row: the projection spelled out
              small (start/sit is what this screen is for, so not just the
              meter's tick), then the actual score once the game has started.
              Status (clock / dot) stays on the row above. */}
          {data.gameState !== "bye" && (
            <div className={`${classes.wideProj} ${classes.wideNumbers}`} aria-hidden>
              {/* Live: the live projection (points so far + the unplayed share
                  of the projection), still labeled "Proj" - same as the
                  Matchup cards. */}
              <span>Proj {formatProj(isLive ? data.liveProjectedPoints : data.projectedPoints)}</span>
              {data.gameState !== "pre" && (
                <span className={`${classes.points} ${classes.playerPoints}`}>
                  {formatPoints(data.actualPoints)}
                </span>
              )}
            </div>
          )}

          {!isBye && (
            <div className={classes.wideMeter}>
              <PointsMeter
                actual={data.actualPoints ?? 0}
                projected={data.projectedPoints}
                liveProjected={isLive ? data.liveProjectedPoints : undefined}
                isFinal={data.gameState === "final"}
                scaleMax={scaleMax}
              />
            </div>
          )}
        </div>
      </GlassSlot>
      {anchor && (
        <PlayerPopover
          fpid={data.fpid}
          anchor={anchor}
          onClose={close}
          context={{ game: data, scaleMax }}
        />
      )}
    </div>
  );
}

export function EmptyGlassRosterCard({ slot }: { slot: string }) {
  return (
    <div className={classes.rosterRow} role="group" aria-label={`${slot}, empty slot`}>
      <GlassSlotChip label={slot} />
      <div className={`${classes.card} ${classes.wide} ${classes.wideEmpty}`} aria-hidden />
    </div>
  );
}

// Loading placeholder in the full-width card's shape (slot chip outside,
// headshot well, name/detail bars and a meter bar inside) - see GlassSkeletonCard.
// `inSlot` for a roster; other lists' cards lie on the page.
export function GlassRosterSkeletonCard({ inSlot = false }: { inSlot?: boolean }) {
  const card = (
    <div
      className={`${classes.card} ${classes.wide} ${classes.withHeadshot} ${classes.wideSkeleton}`}
    >
      <span className={`${classes.skeletonBar} ${classes.headshot}`} />
      <span
        className={`${classes.skeletonBar} ${classes.wideName}`}
        style={{ width: "55%", height: 14 }}
      />
      <span
        className={`${classes.skeletonBar} ${classes.widePoints}`}
        style={{ width: 44, height: 15 }}
      />
      <span
        className={`${classes.skeletonBar} ${classes.wideDetail}`}
        style={{ width: "70%", height: 12 }}
      />
      <span
        className={`${classes.skeletonBar} ${classes.wideMeter}`}
        style={{ height: 5, marginTop: 6 }}
      />
    </div>
  );
  return (
    <div className={classes.rosterRow} aria-hidden>
      <GlassSlotChip label="" />
      {inSlot ? <GlassSlot>{card}</GlassSlot> : card}
    </div>
  );
}
