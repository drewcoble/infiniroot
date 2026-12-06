import type { CSSProperties } from "react";
import type { GameResult, GroupResult } from "@playoffRules/evaluate";
import type { PlayoffFormat } from "@playoffRules/format";
import { TeamLogo } from "@shared/glass/TeamLogo";
import { useTeamLogoUrl } from "@shared/glass/teamLogos";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { keyGameId } from "../lib/odds";
import { TierPill } from "./TierPill";
import keyClasses from "./KeyGame.module.css";
import classes from "./GroupSection.module.css";

export interface GroupTeam {
  name: string;
  isMine: boolean;
  tier: string | null;
}

function record(row: { wins: number; losses: number; ties: number }): string {
  return row.ties > 0 ? `${row.wins}-${row.losses}-${row.ties}` : `${row.wins}-${row.losses}`;
}

function Logo({ teamId, name, size }: { teamId: string; name: string; size: number }) {
  return <TeamLogo name={name} logoUrl={useTeamLogoUrl(teamId)} size={size} />;
}

// One group as a page section under its own header: the table in a card
// (record, then the season points that break a tied record) with its open
// spots while the draft runs, then below it a stack of game cards per
// week - scores include the weekly bonus.
export function GroupSection({
  title,
  group,
  groupSize,
  weeks,
  advancePerGroup,
  teams,
  format,
  keyGames,
  onGamePress,
}: {
  title: string;
  group: GroupResult;
  groupSize: number;
  weeks: number[];
  advancePerGroup: number;
  teams: ReadonlyMap<string, GroupTeam>;
  format: PlayoffFormat;
  // Games whose winner looks decisive, highlighted (see odds.ts).
  keyGames: ReadonlySet<string>;
  onGamePress: (teamIds: (string | null)[], weeks: number[]) => void;
}) {
  const settled = group.games.length > 0 && group.games.every((game) => game.final);
  const open = groupSize - group.teamIds.length;
  return (
    <section className={classes.section}>
      <div className={classes.header}>
        <span className={classes.title}>{title}</span>
        {settled && <span className={glass.sectionLabel}>Final</span>}
      </div>
      <div className={glass.card}>
        <div className={classes.table}>
          <span className={`${glass.sectionLabel} ${classes.columnLabel}`}>W-L</span>
          <span className={`${glass.sectionLabel} ${classes.columnLabel}`}>
            {group.table[0]?.tiebreakPoints !== null ? "Season pts" : "Pts"}
          </span>
          {group.table.map((row, index) => {
            const team = teams.get(row.teamId);
            const name = team?.name ?? "Unknown team";
            const rowClass = [
              settled && index < advancePerGroup && classes.advancing,
              team?.isMine && classes.mine,
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <div key={row.teamId} className={rowClass} style={{ display: "contents" }}>
                <span className={classes.position}>{index + 1}</span>
                <Logo teamId={row.teamId} name={name} size={24} />
                <span className={classes.team}>
                  <span className={classes.name}>{name}</span>
                  {team?.tier && <TierPill format={format} tier={team.tier} />}
                </span>
                <span className={classes.record}>{record(row)}</span>
                <span className={classes.points}>
                  {(row.tiebreakPoints ?? row.points).toFixed(1)}
                </span>
              </div>
            );
          })}
          {open > 0 && (
            <span className={classes.open}>
              {open} {open === 1 ? "spot" : "spots"} to draft
            </span>
          )}
        </div>
      </div>
      {weeks.length > 0 && (
        <div
          className={classes.games}
          style={{ "--columns": weeks.length } as CSSProperties}
        >
          {weeks.map((week) => {
            const games = group.games.filter((game) => game.weeks.includes(week));
            return (
              <div key={week} className={classes.week}>
                <span className={`${glass.sectionLabel} ${classes.weekLabel}`}>Week {week}</span>
                {games.length === 0 ? (
                  <span className={classes.pending}>TBD</span>
                ) : (
                  games.map((game) => (
                    <GameTile
                    key={game.id}
                    game={game}
                    teams={teams}
                    isKey={keyGames.has(keyGameId(game.weeks, game.teamIds))}
                    onPress={onGamePress}
                  />
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// One game as a small tile: each team's logo and score on its own line (no
// names - the table above pairs logos with teams), the loser faded once
// final, and burlywood when it's a key game. Opens the game on the Matchup
// tab.
function GameTile({
  game,
  teams,
  isKey,
  onPress,
}: {
  game: GameResult;
  teams: ReadonlyMap<string, GroupTeam>;
  isKey: boolean;
  onPress: (teamIds: (string | null)[], weeks: number[]) => void;
}) {
  const line = (index: 0 | 1) => {
    const teamId = game.teamIds[index];
    const team = teamId ? teams.get(teamId) : undefined;
    const points = game.points[index];
    const outcome =
      game.winnerId === null ? "" : game.winnerId === teamId ? classes.won : classes.lost;
    return (
      <span className={`${classes.line} ${outcome} ${team?.isMine ? classes.mine : ""}`}>
        {teamId ? (
          <Logo teamId={teamId} name={team?.name ?? "Unknown team"} size={26} />
        ) : (
          <span className={classes.noLogo} />
        )}
        <span className={classes.tileScore}>{points === null ? "—" : points.toFixed(1)}</span>
      </span>
    );
  };
  const press = () => onPress(game.teamIds, game.weeks);
  return (
    <div
      className={`${classes.tile} ${isKey ? keyClasses.tint : ""}`}
      role="link"
      tabIndex={0}
      onClick={press}
      onKeyDown={(event) => {
        if (event.key === "Enter") press();
      }}
    >
      {line(0)}
      {line(1)}
    </div>
  );
}
