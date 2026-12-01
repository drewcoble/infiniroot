import type { GameResult, PlayoffState, StageResult } from "@playoffRules/evaluate";
import type { PlayoffFormat, Stage } from "@playoffRules/format";

// Where each team stands once the playoffs are set: still alive (and in
// what) or out - for the Picture tab's playoff view. Each stage works out
// where a team went out too, but every team out shows as just "Out".

export interface PlayoffStatus {
  alive: boolean;
  champion: boolean;
  label: string;
  // A double elimination's side, colored as in the preview.
  side?: "winners" | "losers";
}

// The stages that lead to the title: the championship stage and every stage
// it draws teams from, back to the seeds - not a toilet bowl.
function titlePath(format: PlayoffFormat): Set<string> {
  const byId = new Map(format.stages.map((stage) => [stage.id, stage]));
  const path = new Set<string>();
  const visit = (id: string) => {
    const stage = byId.get(id);
    if (!stage || path.has(id)) return;
    path.add(id);
    for (const source of stage.entrants) {
      if (source.from === "advancers" || source.from === "eliminated") visit(source.stageId);
      if (source.from === "wildcards") source.stageIds.forEach(visit);
    }
  };
  visit(format.championshipStageId);
  return path;
}

const lostFinal = (game: GameResult, teamId: string) =>
  game.final && game.winnerId !== null && game.winnerId !== teamId && game.teamIds.includes(teamId);

function bracketStatus(result: StageResult, teamId: string): PlayoffStatus {
  for (const round of result.rounds ?? []) {
    const game = round.games.find((g) => g.teamIds.includes(teamId));
    if (!game) continue;
    if (lostFinal(game, teamId)) {
      const label = round.name === "Final" ? "Lost the final" : `Out in ${round.name}`;
      return { alive: false, champion: false, label };
    }
    if (!game.final) return { alive: true, champion: false, label: round.name };
  }
  // Off a bye, waiting on the next round's matchup.
  const next = (result.rounds ?? []).find((round) =>
    round.games.some((g) => !g.final && g.teamIds.includes(null)),
  );
  return { alive: true, champion: false, label: next?.name ?? "Playoffs" };
}

function groupStatus(stage: Stage, result: StageResult, teamId: string): PlayoffStatus {
  const row = result.groups
    ?.flatMap((group) => group.table)
    .find((r) => r.teamId === teamId);
  const record = row ? ` ${row.wins}-${row.losses}${row.ties ? `-${row.ties}` : ""}` : "";
  if (result.advancers && !result.advancers.includes(teamId)) {
    return { alive: false, champion: false, label: `Out in ${stage.name}` };
  }
  return { alive: true, champion: false, label: `${stage.name}${record}` };
}

function doubleElimStatus(result: StageResult, teamId: string): PlayoffStatus {
  const de = result.doubleElim;
  if (!de) return { alive: true, champion: false, label: "Playoffs" };
  // Out after a second loss: "Out in week 14".
  const lastLoss = Math.max(
    0,
    ...de.weeks.flatMap((week) =>
      [...week.winners, ...week.losers].some((game) => lostFinal(game, teamId)) ? [week.week] : [],
    ),
  );
  const outLabel = lastLoss ? `Out in week ${lastLoss}` : "Out";
  if (de.final) {
    if (!de.final.teamIds.includes(teamId)) {
      const label = de.rumble ? rumbleOut(de, teamId, outLabel) : outLabel;
      return { alive: false, champion: false, label };
    }
    return lostFinal(de.final, teamId)
      ? { alive: false, champion: false, label: "Lost the final" }
      : { alive: true, champion: false, label: "Final" };
  }
  if (de.rumble) {
    if (!de.rumble.entries.some((entry) => entry.teamId === teamId)) {
      return { alive: false, champion: false, label: outLabel };
    }
    if (de.rumble.final && de.rumble.winnerId !== teamId) {
      return { alive: false, champion: false, label: "Out in the InfiniRumble" };
    }
    return { alive: true, champion: false, label: "InfiniRumble" };
  }
  if (de.unbeaten.includes(teamId)) {
    return { alive: true, champion: false, label: "Winners", side: "winners" };
  }
  if (de.onceBeaten.includes(teamId)) {
    return { alive: true, champion: false, label: "Losers", side: "losers" };
  }
  return { alive: false, champion: false, label: outLabel };
}

// Out once a Rumble's played: in the Rumble itself, or before it.
function rumbleOut(
  de: NonNullable<StageResult["doubleElim"]>,
  teamId: string,
  outLabel: string,
): string {
  const played = de.rumble?.entries.some((entry) => entry.teamId === teamId);
  return played ? "Out in the InfiniRumble" : outLabel;
}

function pointsStatus(stage: Stage, result: StageResult, teamId: string): PlayoffStatus {
  if (result.advancers && !result.advancers.includes(teamId)) {
    return { alive: false, champion: false, label: `Out in ${stage.name}` };
  }
  return { alive: true, champion: false, label: stage.name };
}

// Each team's status, or null while the seeds aren't final.
export function playoffStatuses(
  format: PlayoffFormat,
  state: PlayoffState,
): Map<string, PlayoffStatus> | null {
  if (!state.regularSeasonFinal) return null;
  const path = titlePath(format);
  const pathStages = format.stages.filter((stage) => path.has(stage.id));
  const statuses = new Map<string, PlayoffStatus>();
  for (const { teamId } of state.standings) {
    if (state.championId === teamId) {
      statuses.set(teamId, { alive: true, champion: true, label: "Champion" });
      continue;
    }
    // The latest title-path stage the team is in.
    const current = [...pathStages]
      .reverse()
      .find((stage) => state.stages[stage.id]?.entrants?.includes(teamId));
    const result = current && state.stages[current.id];
    if (!current || !result) {
      statuses.set(teamId, { alive: false, champion: false, label: "Out" });
      continue;
    }
    const status =
      current.kind === "bracket"
        ? bracketStatus(result, teamId)
        : current.kind === "groups"
          ? groupStatus(current, result, teamId)
          : current.kind === "doubleElim"
            ? doubleElimStatus(result, teamId)
            : pointsStatus(current, result, teamId);
    // Out once a champion's crowned, whatever the last stage said; every
    // team out reads just "Out".
    const out = state.championId !== null || !status.alive;
    statuses.set(teamId, out ? { alive: false, champion: false, label: "Out" } : status);
  }
  return statuses;
}
