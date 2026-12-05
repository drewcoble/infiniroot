import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import {
  BanknoteArrowDown,
  BatteryLow,
  Crosshair,
  HandCoins,
  Rocket,
  ShieldCheck,
  ThumbsDown,
  TrendingDown,
  TrendingUpDown,
} from "lucide-react";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { FittedName } from "@shared/glass/FittedName";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { consistencyColor, type ConsistencyLabel } from "../../lib/consistency";
import type { PlayerTag, ValueGap } from "../../types";

export interface GlassDraftPlayerRowData {
  fpid: number;
  // This league's own rank - $ order for auction, our value rank for
  // snake/linear. Undefined until values load.
  rank: number | undefined;
  name: string;
  position: Position;
  positionRank: number | undefined;
  team: string | null;
  tierLabel: string | undefined;
  isRookie: boolean;
  injury: { status: string; statusShort: string } | undefined;
  tag: PlayerTag | undefined;
  valueGap: ValueGap | undefined;
  consistency: ConsistencyLabel | undefined;
  // Set once he's entered as a keeper (Keepers tab) - "Kept $12" / "Kept R3".
  keeperLabel: string | undefined;
  // Live-draft state worth a badge beside the name ("On the block").
  status?: { label: string; color: string } | undefined;
  // Tints the big value - green when the price fits your budget plan.
  valueColor?: string | undefined;
  // Big on the name's row: the price ($57) for auction, ADP for snake -
  // projected points when the list is sorted by them.
  value: string;
  // Small under it: how that compares to the market (+$2 / +3), tinted
  // green when it's a bargain and red when it's a reach - or, sorted by
  // points, the price/ADP the big slot gave up (diff 0: untinted).
  versus: { label: string; diff: number } | undefined;
}

const VALUE_GAP_META: Record<
  ValueGap["direction"],
  { icon: typeof Rocket; color: string; label: string }
> = {
  undervalued: { icon: HandCoins, color: "yellow", label: "Undervalued" },
  breakout: { icon: Rocket, color: "grape", label: "Breakout" },
  falloff: { icon: TrendingDown, color: "red", label: "Falloff" },
  overvalued: { icon: BanknoteArrowDown, color: "red", label: "Overvalued" },
};

const CONSISTENCY_ICON: Record<ConsistencyLabel, typeof ShieldCheck> = {
  Reliable: ShieldCheck,
  "Boom/Bust": TrendingUpDown,
  "Low Output": BatteryLow,
};

function IconPill({ color, label, children }: { color: string; label: string; children: ReactNode }) {
  return (
    <span
      className={`${classes.pill} ${classes.nameBadge}`}
      style={{ ...pillStyle(color), padding: "0 4px" }}
      title={label}
      aria-label={label}
    >
      {children}
    </span>
  );
}

// One player in infinidraft's Players list, in infinileague's full-width
// glass player card layout: rank chip | headshot, name with badges | value,
// then position rank + NFL team + tier + signals | vs the market. Tap (or
// Enter/Space) opens the player's detail.
export function GlassDraftPlayerRow({
  data,
  onSelect,
}: {
  data: GlassDraftPlayerRowData;
  onSelect: (fpid: number) => void;
}) {
  const valueGap = data.valueGap ? VALUE_GAP_META[data.valueGap.direction] : undefined;
  const ConsistencyIcon = data.consistency ? CONSISTENCY_ICON[data.consistency] : undefined;
  const label = [
    data.rank !== undefined ? `Rank ${data.rank}` : null,
    data.name,
    `${data.position}${data.positionRank ? ` ${data.positionRank}` : ""}`,
    data.team,
    data.tierLabel,
    data.isRookie ? "rookie" : null,
    data.injury?.status,
    data.status?.label,
    data.tag,
    data.keeperLabel,
    valueGap?.label,
    data.consistency,
    data.value,
    data.versus?.label,
  ]
    .filter(Boolean)
    .join(", ");

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(data.fpid);
    }
  };

  return (
    <div className={classes.rosterRow}>
      <span
        className={`${classes.pill} ${classes.slotChip} ${classes.rankChip}`}
        style={rankPillStyle(false)}
        aria-hidden
      >
        {data.rank ?? ""}
      </span>
      <div
        role="button"
        tabIndex={0}
        aria-label={label}
        onClick={() => onSelect(data.fpid)}
        onKeyDown={onKeyDown}
        className={[
          classes.card,
          classes.wide,
          classes.playerRow,
          classes.withHeadshot,
          classes.pressable,
        ].join(" ")}
        style={{ cursor: "pointer", ...(data.tag === "avoid" ? { opacity: 0.55 } : {}) }}
      >
        <PlayerHeadshot fpid={data.fpid} position={data.position} team={data.team} />
        <div className={`${classes.wideName} ${classes.teamCardName}`}>
          <FittedName name={data.name} shorten={data.position !== "DST"} />
          {data.status && (
            <span
              className={`${classes.pill} ${classes.nameBadge}`}
              style={pillStyle(data.status.color)}
            >
              {data.status.label}
            </span>
          )}
          {data.tag === "target" && (
            <IconPill color="green" label="Target">
              <Crosshair size={11} strokeWidth={2.5} />
            </IconPill>
          )}
          {data.tag === "avoid" && (
            <IconPill color="red" label="Avoid">
              <ThumbsDown size={11} strokeWidth={2.5} />
            </IconPill>
          )}
          {data.keeperLabel && (
            <span className={`${classes.pill} ${classes.nameBadge}`} style={pillStyle("blue")}>
              {data.keeperLabel}
            </span>
          )}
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
            data.valueColor ? { color: `var(--mantine-color-${data.valueColor}-4)` } : undefined
          }
        >
          {data.value}
        </div>
        <div className={classes.wideDetail}>
          <span className={classes.pill} style={pillStyle(positionColorOrDefault(data.position))}>
            {data.position}
            {data.positionRank ?? ""}
          </span>
          <span className={`${classes.gameLine} ${classes.wideGameLine}`}>
            <span className={classes.gameLineText}>
              {[data.team, data.tierLabel].filter(Boolean).join(" · ")}
            </span>
          </span>
          {valueGap && (
            <IconPill color={valueGap.color} label={valueGap.label}>
              <valueGap.icon size={11} strokeWidth={2.5} />
            </IconPill>
          )}
          {data.consistency && ConsistencyIcon && (
            <IconPill color={consistencyColor(data.consistency)} label={data.consistency}>
              <ConsistencyIcon size={11} strokeWidth={2.5} />
            </IconPill>
          )}
        </div>
        <div
          className={classes.wideProj}
          style={
            data.versus && data.versus.diff !== 0
              ? ({
                  color: `var(--mantine-color-${data.versus.diff > 0 ? "green" : "red"}-4)`,
                } as CSSProperties)
              : undefined
          }
        >
          {data.versus?.label ?? ""}
        </div>
      </div>
    </div>
  );
}
