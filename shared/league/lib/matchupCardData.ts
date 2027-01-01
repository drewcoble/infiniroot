import type { GameState, GlassMatchupCardData } from "../components/cards/cardShared";
import type { RosVorRow, SlotLabel, TeamRosterRow } from "../types/season";
import { cannotPlay } from "@shared/injuryColor";
import { isStarter } from "./matchupSummary";
import { matchupGradeFor, type MatchupGrades } from "./matchupDifficulty";
import {
  formatGameStatus,
  formatMatchup,
  isGameFinal,
  isGameInProgress,
  liveProjection,
  remainingFraction,
  type WeekGame,
} from "./liveGames";

// One roster row as a glass card's data - this week's game state, game
// line, and points, plus the season/ROS context from the rosVOR board and
// this week's actual position rank (convex/infinileague/season/matchup.ts's
// getWeekPositionRanks). `gamesByTeam` undefined (slate still loading, or
// never synced) falls back to a plain pregame card with just the NFL team.
// `matchupGrades` (lib/matchupDifficulty.ts's useMatchupGrades) adds his
// opponent's matchup grade.
export function toMatchupCardData(
  row: TeamRosterRow,
  gamesByTeam: Map<string, WeekGame> | undefined,
  now: number,
  vor: RosVorRow | undefined,
  weekRank: number | undefined,
  seasonPositionRank?: number,
  matchupGrades?: MatchupGrades,
): GlassMatchupCardData {
  let base: Omit<GlassMatchupCardData, "matchup" | "gameState"> = {
    fpid: row.fpid,
    name: row.name ?? "",
    position: row.position ?? "QB",
    positionRank: vor?.positionRank ?? 0,
    team: row.team ?? "",
    ...(row.projectedPoints !== undefined ? { projectedPoints: row.projectedPoints } : {}),
    ...(row.actualPoints !== undefined ? { actualPoints: row.actualPoints } : {}),
    ...(row.injury ? { injury: row.injury } : {}),
    ...(row.isRookie ? { isRookie: true } : {}),
    ...(row.byeWeek !== undefined ? { byeWeek: row.byeWeek } : {}),
    ...(vor ? { seasonPpg: vor.actualPpg, rosPpg: vor.rosPpg } : {}),
    ...(vor && vor.weekPositionRank > 0 ? { weekPositionRank: vor.weekPositionRank } : {}),
    ...(weekRank !== undefined ? { weekActualPositionRank: weekRank } : {}),
    ...(seasonPositionRank !== undefined ? { seasonPositionRank } : {}),
  };

  const gameState = rowGameState(row, gamesByTeam, now);
  const ruledOut = gameState === "pre" && !!row.injury && cannotPlay(row.injury.status);
  if (!isStarter(row)) base = { ...base, benched: true };
  else if (gameState === "bye" || ruledOut) base = { ...base, cantPlay: true };
  if (!gamesByTeam || gamesByTeam.size === 0 || !row.team) {
    return { ...base, matchup: row.team ?? "", gameState };
  }
  const game = gamesByTeam.get(row.team);
  if (!game) return { ...base, matchup: "BYE", gameState };

  const matchup = formatMatchup(game);
  const status = formatGameStatus(game, now);
  const matchupGrade = row.position ? matchupGradeFor(matchupGrades, game.opponent, row.position) : undefined;
  if (matchupGrade) base = { ...base, matchupGrade };
  if (gameState === "live") {
    return {
      ...base,
      matchup,
      status,
      gameState,
      liveProjectedPoints: liveProjection(row, remainingFraction(game, now)),
    };
  }
  return { ...base, matchup, status, gameState };
}

// A player's game this week: still to play (or no games loaded yet), live,
// final, or a bye. IR players don't play even when their team does - a
// bye, same "no live emphasis for IR" rule the old cards had. The card's
// state, and what matchupSummary.ts's isSideFinal counts.
export function rowGameState(
  row: TeamRosterRow,
  gamesByTeam: Map<string, WeekGame> | undefined,
  now: number,
): GameState {
  if (!gamesByTeam || gamesByTeam.size === 0 || !row.team) return "pre";
  const game = gamesByTeam.get(row.team);
  if (!game || row.slot === "IR") return "bye";
  if (isGameInProgress(game, now)) return "live";
  return isGameFinal(game, now) ? "final" : "pre";
}

// Short label for a roster slot, as shown on the glass slot chips.
export function slotLabel(slot: SlotLabel | undefined): string {
  if (slot === undefined) return "";
  if (slot === "BENCH") return "BN";
  if (slot === "TAXI") return "Taxi";
  if (slot === "SUPERFLEX") return "SFLEX";
  return slot;
}
