import { useState } from "react";
import { Stack } from "@mantine/core";
import { Trophy } from "lucide-react";
import type { StageResult } from "@playoffRules/evaluate";
import type { DoubleElimStage } from "@playoffRules/format";
import { TeamLogo } from "@shared/glass/TeamLogo";
import { useTeamLogoUrl } from "@shared/glass/teamLogos";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import bracketClasses from "@shared/glass/TournamentBracket.module.css";
import {
  createBracketSync,
  TournamentBracket,
  type BracketTeam,
} from "@shared/glass/TournamentBracket";
import { useOpenMatchup } from "../hooks/useOpenMatchup";
import { doubleElimBrackets } from "../lib/bracketView";
import type { GroupTeam } from "./GroupSection";
import tints from "./DoubleElimView.module.css";
import classes from "./GroupSection.module.css";

function Logo({ teamId, name, size }: { teamId: string; name: string; size: number }) {
  return <TeamLogo name={name} logoUrl={useTeamLogoUrl(teamId)} size={size} />;
}

// A double elimination: the champion, then the winners and losers
// brackets, each swipeable round to round like the Knockout's and running
// on into the InfiniRumble (and, for the winners, the final).
export function DoubleElimView({
  stage,
  result,
  teams,
  currentWeek,
}: {
  stage: DoubleElimStage;
  result: StageResult;
  teams: ReadonlyMap<string, GroupTeam & BracketTeam>;
  currentWeek: number;
}) {
  // The two brackets swipe together, week for week.
  const [sync] = useState(createBracketSync);
  const openMatchup = useOpenMatchup();
  const de = result.doubleElim;
  const name = (teamId: string) => teams.get(teamId)?.name ?? "Team";
  if (!de) {
    return (
      <div className={bracketClasses.note}>
        The bracket is set when the regular season ends.
      </div>
    );
  }
  const championId = result.advancers?.[0] ?? null;
  const brackets = doubleElimBrackets(stage, result);
  // The final in gold - split blue/red when it's the two brackets' champions.
  const finalClass = stage.ending === "grandFinal" ? tints.grandFinal : tints.championship;
  const colorFinal = (columns: typeof brackets.winnersExtra) =>
    columns.map((column) =>
      column.key === "final" ? { ...column, className: finalClass } : column,
    );

  return (
    <Stack gap="md">
      {championId && (
        <div className={`${glass.card} ${bracketClasses.champion}`}>
          <Trophy size={26} color="#facc15" />
          <Logo teamId={championId} name={name(championId)} size={32} />
          <div style={{ minWidth: 0 }}>
            <div className={glass.sectionLabel}>Champion</div>
            <div className={bracketClasses.championName}>{name(championId)}</div>
          </div>
        </div>
      )}

      {(["winners", "losers"] as const).map((side) => (
        <Stack key={side} gap="sm">
          <span className={classes.title}>
            {side === "winners" ? "Winners bracket" : "Losers bracket"}
          </span>
          <TournamentBracket
            tournament={brackets[side]}
            teams={teams}
            currentWeek={currentWeek}
            leadingColumns={side === "winners" ? [] : brackets.losersLeading}
            extraColumns={colorFinal(
              side === "winners" ? brackets.winnersExtra : brackets.losersExtra,
            )}
            sync={sync}
            // The preview's colors: the winners' side blue past its seeded
            // first round, the losers' side red.
            onGamePress={openMatchup}
            gameClassName={(round) =>
              side === "losers" ? tints.losers : round > 0 ? tints.winners : undefined
            }
          />
        </Stack>
      ))}
    </Stack>
  );
}
