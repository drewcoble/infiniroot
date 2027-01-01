import { Stack } from "@mantine/core";
import { ArrowDown, ArrowUp } from "lucide-react";
import { pillStyle } from "@shared/league/components/cards/cardShared";
import { GlassTeamCard } from "./cards/GlassTeamCard";
import { GlassRosterSkeletonCard } from "./cards/GlassRosterCard";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import type { PowerRankingRow, TeamPositionRanks } from "@shared/league/types/season";
import { CARD_GAP } from "@shared/glass/GlassSlot";

interface PowerRankingsListProps {
  leagueId: string;
  rows: PowerRankingRow[] | undefined;
  // See StandingsList's identical prop.
  positionRanksByTeam: Map<string, TeamPositionRanks> | undefined;
}

// Rest-of-season strength read: each team's optimal-lineup total from the
// current week through week 18 (see convex/infinileague/season/
// powerRankings.ts), as opposed to StandingsList's backward-looking win/
// loss record. rankChange is this week's rank vs. the last snapshot the
// backend saved (also powerRankings.ts) - absent, not zero, the very first
// time it's computed for a season.
// Week-over-week move as a glass badge on the team card - green up, red
// down. Only shown when the team actually moved: no badge for no change,
// or without a prior week to compare against. Also the Trade tab's
// post-trade move (`since` names what the move is measured against).
export function RankChangeBadge({
  rankChange,
  since = "since last week",
}: {
  rankChange: number | undefined;
  since?: string;
}) {
  if (rankChange === undefined || rankChange === 0) return null;
  const Icon = rankChange > 0 ? ArrowUp : ArrowDown;
  return (
    <span
      className={classes.pill}
      style={{ ...pillStyle(rankChange > 0 ? "green" : "red"), fontFamily: "var(--font-numeric)" }}
      aria-label={`${rankChange > 0 ? "Up" : "Down"} ${Math.abs(rankChange)} ${since}`}
    >
      <Icon size={12} strokeWidth={3} />
      {Math.abs(rankChange)}
    </span>
  );
}

function rankChangeText(rankChange: number | undefined): string {
  if (rankChange === undefined) return "—";
  if (rankChange === 0) return "No change";
  return `${rankChange > 0 ? "Up" : "Down"} ${Math.abs(rankChange)}`;
}

export function PowerRankingsList({ leagueId, rows, positionRanksByTeam }: PowerRankingsListProps) {
  if (rows === undefined) {
    return (
      <Stack gap={CARD_GAP}>
        {Array.from({ length: 8 }, (_, index) => (
          <GlassRosterSkeletonCard key={index} />
        ))}
      </Stack>
    );
  }

  return (
    <Stack gap={CARD_GAP}>
      {rows.map((row, index) => (
        <GlassTeamCard
          key={row.teamId}
          data={{
            leagueId,
            teamId: row.teamId,
            name: row.name,
            rank: index + 1,
            isSelf: row.isSelf,
            nameBadges: <RankChangeBadge rankChange={row.rankChange} />,
            // Rest-of-season points per game under the name, same spot as
            // Standings' PPG.
            secondaryLeft: (
              <span className="num">
                {row.rosPpg !== undefined ? `${row.rosPpg.toFixed(1)} ROS PPG` : "—"}
              </span>
            ),
            summary:
              row.rosPpg !== undefined ? `${row.rosPpg.toFixed(1)} rest-of-season PPG` : undefined,
            stats: [
              {
                label: "Rest of season",
                items: [
                  { label: "PPG", value: row.rosPpg !== undefined ? row.rosPpg.toFixed(1) : "—" },
                  { label: "Proj pts", value: row.totalProjectedPoints.toFixed(0) },
                  { label: "Since last wk", value: rankChangeText(row.rankChange) },
                ],
              },
            ],
          }}
          positionRanks={positionRanksByTeam?.get(row.teamId)}
          totalTeams={rows.length}
        />
      ))}
    </Stack>
  );
}
