import type { Position } from "@shared/positionColors";
import type { SlotLight } from "@shared/glass/GlassSlot";
import { matchupSummary, type MatchupGrade } from "../../lib/matchupDifficulty";

// Shared by the base Matchup card (GlassMatchupCard.tsx) and its long-press
// detail card (components/player/PlayerPopover.tsx).

// Where this player's game is this week - drives the card's emphasis and
// which projection it shows (pregame vs. live), same states the current
// Matchup tab derives from lib/liveGames.ts.
export type GameState = "pre" | "live" | "final" | "bye";

export interface GlassMatchupCardData {
  // Absent for an empty roster slot - no game log then.
  fpid?: number | undefined;
  name: string;
  position: Position;
  // Projected rest-of-season position rank (the Players tab's rosVOR
  // positionRank) - detail card only, labeled "ROS rank" there.
  positionRank: number;
  team: string;
  // "vs. KC" / "@ BUF" / "BYE", and "Q3 8:12" / "Sun 4:25 PM" / "Final"
  // (absent on a bye) - lib/liveGames.ts's formatMatchup/formatGameStatus.
  matchup: string;
  status?: string;
  gameState: GameState;
  projectedPoints?: number;
  // Live projection (points so far + unplayed share of the projection) -
  // only read while gameState is "live".
  liveProjectedPoints?: number;
  actualPoints?: number;
  injury?: { status: string; statusShort: string };
  // In the starting lineup but on a bye, or ruled out of a game that hasn't
  // kicked off - lights his slot red.
  cantPlay?: boolean;
  // On the bench, IR or taxi - his points don't count, so a finished game
  // fades the card rather than lighting its slot.
  benched?: boolean;
  // Detail-card only.
  isRookie?: boolean;
  byeWeek?: number;
  // Season-to-date and rest-of-season points per game, and this week's
  // projected position rank - the Players tab's rosVOR snapshot fields
  // (actualPpg, rosPpg, weekPositionRank).
  seasonPpg?: number;
  rosPpg?: number;
  // Season-to-date position rank (lib/seasonPositionRanks.ts) - the
  // detail card's Season counterpart of positionRank.
  seasonPositionRank?: number;
  weekPositionRank?: number;
  // Position rank by points actually scored this week, among everyone at
  // the position - recomputed from each live scoring poll, so it moves
  // during games. Only shown once their game has started (see badgeRank).
  weekActualPositionRank?: number;
  // This week's opponent's matchup grade at his position (lib/
  // matchupDifficulty.ts) - absent before week 5, on a bye, or while
  // loading. Adds its rank to the game line, colored when the tier isn't
  // neutral.
  matchupGrade?: MatchupGrade;
}

// The rank on the position badge: this week's actual rank once their game
// has kicked off (live, updating each poll; then final), nothing before
// kickoff or on a bye - a badge too small to say which rank it is should
// only ever mean one thing.
export function badgeRank(data: GlassMatchupCardData): number | undefined {
  if (data.gameState !== "live" && data.gameState !== "final") return undefined;
  return data.weekActualPositionRank;
}

export function positionBadge(data: GlassMatchupCardData): string {
  return `${data.position}${badgeRank(data) ?? ""}`;
}

// A finished non-starter's card fades (see FINAL_CARD_OPACITY).
export function fadesWhenFinal(data: GlassMatchupCardData): boolean {
  return data.gameState === "final" && !!data.benched;
}

// The light in this player's roster slot, if any.
export function slotLight(data: GlassMatchupCardData): SlotLight | undefined {
  if (data.gameState === "live") return "live";
  if (data.gameState === "final") return data.benched ? undefined : "final";
  return data.cantPlay ? "alert" : undefined;
}

// Card fades: finished non-starters a little, bye/IR players more (they
// won't score) - the latter also being the Matchup tab's "Live only" fade
// for non-live players. Mirrored in GlassMatchupCard.module.css's
// .finalCard / .muted.
export const FINAL_CARD_OPACITY = 0.65;
export const MUTED_CARD_OPACITY = 0.45;

export function gameLine(data: GlassMatchupCardData): string {
  return data.status ? `${data.matchup} · ${data.status}` : data.matchup;
}

export { pillStyle, rankPillStyle } from "@shared/glass/pills";

export function formatPoints(points: number | undefined): string {
  return points === undefined ? "—" : points.toFixed(2);
}

export function formatProj(points: number | undefined): string {
  return points === undefined ? "—" : points.toFixed(1);
}

// How far the live projection can drift from the pregame one and still
// count as "on projection" - relative rather than a flat point count, since
// 2 points is noise for a 24-point QB but a big swing for an 8-point kicker.
// The floor keeps tiny projections from flipping on a single point.
const PACE_BUFFER_SHARE = 0.1;
const PACE_BUFFER_MIN = 1;

export type Pace = "ahead" | "even" | "behind";

export function paceVsProjection(
  projected: number | undefined,
  liveProjected: number | undefined,
): Pace | undefined {
  if (projected === undefined || liveProjected === undefined) return undefined;
  const buffer = Math.max(projected * PACE_BUFFER_SHARE, PACE_BUFFER_MIN);
  if (liveProjected > projected + buffer) return "ahead";
  if (liveProjected < projected - buffer) return "behind";
  return "even";
}

// Where the meter's pace color comes from: the live projection mid-game,
// the final score once it's over, nothing before kickoff or on a bye.
export function paceFor(data: GlassMatchupCardData): Pace | undefined {
  if (data.gameState === "live") {
    return paceVsProjection(data.projectedPoints, data.liveProjectedPoints);
  }
  if (data.gameState === "final") return paceVsProjection(data.projectedPoints, data.actualPoints);
  return undefined;
}

// Screen readers get one sentence instead of hopping through every pill
// and number in visual order.
export function ariaSummary(data: GlassMatchupCardData): string {
  const parts = [
    data.name,
    badgeRank(data) !== undefined
      ? `${data.position}, ${data.position}${badgeRank(data)} this week`
      : data.position,
    `${data.team} ${gameLine(data)}`,
  ];
  if (data.gameState === "live") parts.push("game in progress");
  if (data.matchupGrade) {
    const tier = data.matchupGrade.tier !== "neutral" ? `${data.matchupGrade.tier} matchup, ` : "";
    parts.push(`${tier}${matchupSummary(data.matchupGrade)}`);
  }
  if (data.injury) parts.push(data.injury.status);
  parts.push(`${formatPoints(data.actualPoints)} points`);
  parts.push(`projected ${formatProj(data.projectedPoints)}`);
  if (data.gameState === "live") {
    const pace = paceVsProjection(data.projectedPoints, data.liveProjectedPoints);
    const paceText =
      pace === "ahead" ? ", ahead of projection" : pace === "behind" ? ", behind projection" : "";
    parts.push(`on pace for ${formatProj(data.liveProjectedPoints)}${paceText}`);
  }
  if (data.gameState === "final") {
    const pace = paceVsProjection(data.projectedPoints, data.actualPoints);
    if (pace === "ahead") parts.push("beat projection");
    if (pace === "behind") parts.push("fell short of projection");
  }
  return parts.join(", ");
}

// Which part of a roster a slot belongs to - starters first, then bench,
// IR, and taxi, each set off with a GlassSectionDivider. Takes either the
// raw slot ("BENCH"/"TAXI") or its display label ("BN"/"Taxi").
export type RosterSection = "starters" | "bench" | "ir" | "taxi";

export function rosterSection(slot: string | undefined): RosterSection {
  const upper = (slot ?? "").toUpperCase();
  if (upper === "BENCH" || upper === "BN") return "bench";
  if (upper === "IR") return "ir";
  if (upper === "TAXI") return "taxi";
  return "starters";
}

export const ROSTER_SECTION_LABEL: Record<RosterSection, string> = {
  starters: "Starters",
  bench: "Bench",
  ir: "IR",
  taxi: "Taxi",
};
