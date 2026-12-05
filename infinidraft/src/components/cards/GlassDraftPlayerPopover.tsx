import { useId, type CSSProperties } from "react";
import { Crosshair, ThumbsDown, X } from "lucide-react";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault } from "@shared/positionColors";
import { GlassPopover } from "@shared/glass/GlassPopover";
import { pillStyle } from "@shared/glass/pills";
import { StatGroups, type StatGroup } from "@shared/glass/StatGroups";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import type { PlayerTag } from "../../types";
import type { GlassDraftPlayerRowData } from "./GlassDraftPlayerRow";

export interface GlassDraftPlayerActions {
  // Same tag again clears it (convex/infinidraft/draft/tags.ts's
  // setPlayerTag).
  onSetTag: (tag: PlayerTag) => void;
  // The live draft's main action - Nominate (auction) or Draft (snake/
  // linear). Absent before the draft starts.
  primary?: { label: string; onClick: () => void; disabled?: boolean } | undefined;
}

function tintStyle(color: string): CSSProperties {
  return {
    "--pill-tint": `var(--mantine-color-${color}-6)`,
    "--chip-text": `color-mix(in srgb, var(--mantine-color-${color}-1) 30%, #fff)`,
  } as CSSProperties;
}

// A draft player's long-press detail card: who he is, his value against
// the market, projection and last season, and the Target / Avoid (and live
// Nominate / Draft) actions. Shell and placement are GlassPopover's, same
// as infinileague's PlayerPopover.
export function GlassDraftPlayerPopover({
  data,
  stats,
  actions,
  anchor,
  onClose,
}: {
  data: GlassDraftPlayerRowData;
  stats: StatGroup[];
  actions: GlassDraftPlayerActions | undefined;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const titleId = useId();
  return (
    <GlassPopover anchor={anchor} onClose={onClose} labelledBy={titleId}>
      <div className={classes.expandedHeader}>
        <PlayerHeadshot fpid={data.fpid} position={data.position} team={data.team} />
        <div style={{ minWidth: 0 }}>
          <div className={classes.teamCardPopoverTitle}>
            <span id={titleId} className={classes.expandedName}>
              {data.name}
            </span>
          </div>
          <div className={classes.gameLine}>
            <span className={classes.gameLineText}>
              {[data.team ?? "FA", data.tierLabel].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>
        <button type="button" className={classes.closeButton} onClick={onClose} aria-label="Close">
          <X size={16} strokeWidth={2.5} />
        </button>
      </div>

      <div className={classes.pills}>
        <span className={classes.pill} style={pillStyle(positionColorOrDefault(data.position))}>
          {data.position}
          {data.positionRank ?? ""}
        </span>
        {data.status && (
          <span className={classes.pill} style={pillStyle(data.status.color)}>
            {data.status.label}
          </span>
        )}
        {data.injury && (
          <span className={classes.pill} style={pillStyle(injuryColor(data.injury.status))}>
            {data.injury.status}
          </span>
        )}
        {data.isRookie && (
          <span className={classes.pill} style={pillStyle("grape")}>
            Rookie
          </span>
        )}
        {data.keeperLabel && (
          <span className={classes.pill} style={pillStyle("blue")}>
            {data.keeperLabel}
          </span>
        )}
      </div>

      <StatGroups groups={stats} />

      {actions && (
        <div className={classes.actionRow}>
          <button
            type="button"
            className={`${classes.actionButton} ${data.tag === "target" ? classes.actionButtonTinted : ""}`}
            style={tintStyle("green")}
            aria-pressed={data.tag === "target"}
            onClick={() => actions.onSetTag("target")}
          >
            <Crosshair size={15} strokeWidth={2.5} />
            Target
          </button>
          <button
            type="button"
            className={`${classes.actionButton} ${data.tag === "avoid" ? classes.actionButtonTinted : ""}`}
            style={tintStyle("red")}
            aria-pressed={data.tag === "avoid"}
            onClick={() => actions.onSetTag("avoid")}
          >
            <ThumbsDown size={15} strokeWidth={2.5} />
            Avoid
          </button>
          {actions.primary && (
            <button
              type="button"
              className={`${classes.actionButton} ${classes.actionButtonTinted}`}
              style={tintStyle("saddlebrown")}
              disabled={actions.primary.disabled}
              onClick={() => {
                actions.primary?.onClick();
                onClose();
              }}
            >
              {actions.primary.label}
            </button>
          )}
        </div>
      )}
    </GlassPopover>
  );
}
