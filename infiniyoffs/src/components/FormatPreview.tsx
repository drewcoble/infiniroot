import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge, Stack, Text } from "@mantine/core";
import { Check, ChevronDown, ChevronUp, X } from "lucide-react";
import type { PlayoffFormat } from "@playoffRules/format";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { previewFormat, type DoubleElimPreview, type PreviewGame } from "../lib/formatPreview";
import classes from "./FormatPreview.module.css";

// "Wk 13" / "Wk 12-15", or - before the start week is chosen - the
// column's place in the playoffs ("Round 1", "Rounds 1-4"), from `rounds`
// (week -> round number).
function weekLabel(weeks: number[], rounds: Map<number, number> | null): string {
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  if (first === undefined || last === undefined) return "";
  if (rounds) {
    const from = rounds.get(first);
    const to = rounds.get(last);
    return to !== undefined && to !== from ? `Rounds ${from}-${to}` : `Round ${from ?? ""}`;
  }
  return first === last ? `Wk ${first}` : `Wk ${first}-${last}`;
}

// The playoffs as weeks and seed matchups - the saved rules, or the
// commissioner's unsaved edits as they make them. Minimizes to one line.
export function FormatPreview({
  format,
  teamCount,
  unsaved,
  relativeWeeks = false,
  aboveNav = false,
}: {
  format: PlayoffFormat | null;
  teamCount: number;
  unsaved: boolean;
  // Number rounds instead of weeks, before the start week is chosen.
  relativeWeeks?: boolean;
  // Sit above the mobile bottom nav (pages that have one).
  aboveNav?: boolean;
}) {
  // The sheet is fixed; the page keeps a spacer its height so nothing ends
  // up hidden underneath.
  const dockRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const observer = new ResizeObserver(() => setHeight(dock.offsetHeight));
    observer.observe(dock);
    return () => observer.disconnect();
  }, []);
  const [open, setOpen] = useState(true);
  const stages = useMemo(
    () => (format ? previewFormat(format, teamCount) : []),
    [format, teamCount],
  );
  // Every column's first week in order, numbered - stages playing the same
  // weeks (a toilet bowl) share round numbers.
  const rounds = useMemo(() => {
    if (!relativeWeeks) return null;
    // A group stage's weeks are each a round; a bracket round is one round
    // however many weeks it sums.
    const starts = stages.flatMap((stage) =>
      stage.columns.flatMap((c) => (c.groups ? c.weeks : c.weeks.slice(0, 1))),
    );
    const ordered = [...new Set(starts)].sort((a, b) => a - b);
    return new Map(ordered.map((week, i) => [week, i + 1]));
  }, [stages, relativeWeeks]);

  return (
    <>
      <div aria-hidden style={{ height, flexShrink: 0 }} />
      <div
        ref={dockRef}
        className={`${glass.card} ${classes.dock} ${aboveNav ? classes.aboveNav : ""}`}
      >
        <button
          type="button"
          className={classes.toggle}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className={glass.sectionLabel} style={{ flex: 1 }}>
            Playoff preview
          </span>
          {unsaved && (
            <Badge size="xs" color="yellow" variant="light">
              Unsaved
            </Badge>
          )}
          {open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
        {open && stages.length > 0 && (
          <div className={classes.body}>
            {stages.map((stage) => (
              <Stack key={stage.id} gap={4}>
                <span className={classes.stageName}>{stage.name}</span>
                {stage.doubleElim ? (
                  <DoubleElimGrid preview={stage.doubleElim} rounds={rounds} />
                ) : (
                  <div className={classes.columns}>
                    {stage.columns.map((column, i) => (
                      <div key={i} className={classes.column}>
                        <span className={classes.week}>
                          {column.groups && rounds
                            ? `${column.weeks.length}-Week Round Robin`
                            : weekLabel(column.weeks, rounds)}
                        </span>
                        <div className={`${classes.games} ${stage.tree ? classes.tree : ""}`}>
                          {column.games.map((game, g) => (
                            <GameBox key={g} game={game} />
                          ))}
                          {column.groups?.map((group) => (
                            <span key={group.name} className={`${classes.game} ${classes.group}`}>
                              <span className={classes.groupName}>Group {group.name}</span>
                              {group.seeds.map((seed) => (
                                <Seed key={seed} label={seed} />
                              ))}
                            </span>
                          ))}
                        </div>
                        {column.note && <span className={classes.note}>{column.note}</span>}
                      </div>
                    ))}
                  </div>
                )}
                {stage.caption && (
                  <Text size="xs" c="dimmed">
                    {stage.caption}
                  </Text>
                )}
              </Stack>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// One game: the better seed's badge on the left, the other's on the right
// ("bye" when the first sits out); gold for the title game.
function GameBox({
  game: { sides: [a, b], bye, championship, label },
  tint,
}: {
  game: PreviewGame;
  // A double elimination's side, or its grand final (both).
  tint?: "winners" | "losers" | "final" | undefined;
}) {
  const className = [
    classes.game,
    championship && classes.championship,
    tint === "winners" && classes.winnersSide,
    tint === "losers" && classes.losersSide,
    tint === "final" && classes.grandFinal,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={className}>
      {label && a === null && b === null ? (
        <>
          {/* A grand final: the winners' champion (blue) vs the losers' (red). */}
          {tint === "final" && <Seed label={null} tint="blue" />}
          <span className={classes.gameLabel}>{label}</span>
          {tint === "final" && <Seed label={null} tint="red" />}
        </>
      ) : (
        <GameSides a={a} b={b} bye={bye} />
      )}
    </span>
  );
}

function GameSides({
  a,
  b,
  bye,
}: {
  a: string | null;
  b: string | null;
  bye?: boolean | undefined;
}) {
  return (
    <>
      <Seed label={a} />
      {bye ? (
        <span className={classes.bye}>bye</span>
      ) : (
        <>
          <span className={classes.vs}>vs</span>
          <Seed label={b} />
        </>
      )}
    </>
  );
}

// A double elimination as a grid: a column per week, the winners' and
// losers' games in two rows, then the Rumble and the final across both.
function DoubleElimGrid({
  preview,
  rounds,
}: {
  preview: DoubleElimPreview;
  rounds: Map<number, number> | null;
}) {
  const weekCount = preview.weeks.length;
  // The losers' side drawn like a bracket too: a week where its games
  // start pairs spreads them out; a week that only takes in teams dropping
  // from the winners' side (as many games as the week before) pulls them
  // in toward the middle. It gets room for that - two games' height each.
  const losersMost = Math.max(1, ...preview.losers.map((games) => games.length));
  const losersHeight = losersMost * 2 * 30;
  const layoutOf = (side: "winners" | "losers", w: number) => {
    // The winners' side halves each week like a bracket - each game level
    // between the two before it.
    if (side === "winners") return classes.tree;
    const count = preview.losers[w]?.length ?? 0;
    const before = preview.losers[w - 1]?.length ?? 0;
    return count > 1 && count === before ? classes.inner : classes.tree;
  };
  // After the bracket weeks: the Rumble (if any), then the final.
  const finalColumn = weekCount + (preview.rumble ? 3 : 2);
  return (
    <div className={classes.columns}>
      <div
        className={classes.deGrid}
        style={{ gridTemplateColumns: `auto repeat(${finalColumn - 1}, auto)` }}
      >
        <span />
        {preview.weeks.map((week) => (
          <span key={week} className={classes.week}>
            {weekLabel([week], rounds)}
          </span>
        ))}
        {preview.rumble && (
          <span className={classes.week}>{weekLabel([preview.rumble.week], rounds)}</span>
        )}
        <span className={classes.week}>{weekLabel([preview.finalWeek], rounds)}</span>

        {/* Rows: labels, winners, a divider, losers. */}
        <div className={classes.deDivider} style={{ gridColumn: `1 / ${weekCount + 2}` }} />
        {(["winners", "losers"] as const).map((side, r) => (
          <Fragment key={side}>
            <span className={classes.deSide} style={{ gridRow: r * 2 + 2, gridColumn: 1 }}>
              {side === "winners" ? "Winners" : "Losers"}
            </span>
            {preview[side].map((games, w) => (
              <div
                key={w}
                className={`${classes.games} ${layoutOf(side, w)}`}
                style={{
                  gridRow: r * 2 + 2,
                  gridColumn: w + 2,
                  alignSelf: "stretch",
                  ...(side === "losers" ? { minHeight: losersHeight } : {}),
                }}
              >
                {games.map((game, g) => (
                  <GameBox
                    key={g}
                    game={game}
                    // Blue for the winners' side after its seeded first
                    // round, red for the losers' side.
                    tint={side === "losers" ? "losers" : w > 0 ? "winners" : undefined}
                  />
                ))}
              </div>
            ))}
          </Fragment>
        ))}
        {preview.rumble && (
          <div className={classes.deFinish} style={{ gridColumn: weekCount + 2 }}>
            <RumbleBox teams={preview.rumble.teams} unbeaten={preview.rumble.unbeaten} />
            <span className={`${classes.note} ${classes.rumbleNote}`}>
              InfiniRumble
              <br />
              top score wins
            </span>
          </div>
        )}
        <div className={classes.deFinish} style={{ gridColumn: finalColumn }}>
          {/* A grand final: winners' champion (left) vs losers' (right). */}
          <GameBox game={preview.final} tint={preview.rumble ? undefined : "final"} />
          {preview.finalNote && (
            <span className={`${classes.note} ${classes.finalNote}`}>{preview.finalNote}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// A side of a game: its seed in a glass badge, or a dimmed "?" for one
// that isn't known yet.
function Seed({ label, tint }: { label: string | null; tint?: "blue" | "red" }) {
  return (
    <span
      className={`${glass.pill} ${classes.seed} ${label === null ? classes.unknown : ""}`}
      style={tint ? pillStyle(tint) : rankPillStyle(false)}
    >
      {label ?? "?"}
    </span>
  );
}

// The InfiniRumble: a "?" per team - blue for each from the winners'
// side, red for each from the losers' - split to the box's sides, and
// between them how it ends: one moves on, the rest are out.
function RumbleBox({ teams, unbeaten }: { teams: number; unbeaten: number }) {
  // Square-ish: two across for four teams, three for nine - split either
  // side of the middle.
  const across = Math.max(2, Math.ceil(Math.sqrt(teams)));
  const left = Math.ceil(across / 2);
  const right = across - left;
  return (
    <span className={`${classes.game} ${classes.rumbleBox}`}>
      <span
        className={classes.rumbleField}
        style={{
          gridTemplateColumns: `repeat(${left}, auto) 1fr repeat(${right}, auto)`,
          // Explicit, so the outcome can span them all.
          gridTemplateRows: `repeat(${Math.ceil(teams / across)}, auto)`,
        }}
      >
        {Array.from({ length: teams }, (_, i) => {
          const column = i % across;
          return (
            <span
              key={i}
              style={{
                gridRow: Math.floor(i / across) + 1,
                gridColumn: column < left ? column + 1 : column + 2,
              }}
            >
              <Seed label={null} tint={i < unbeaten ? "blue" : "red"} />
            </span>
          );
        })}
        <span className={classes.rumbleOutcome} style={{ gridColumn: left + 1 }}>
          <span className={classes.rumbleAdvance}>
            1 <Check size={11} strokeWidth={3} />
          </span>
          <span className={classes.rumbleOut}>
            {teams - 1} <X size={11} strokeWidth={3} />
          </span>
        </span>
      </span>
    </span>
  );
}
