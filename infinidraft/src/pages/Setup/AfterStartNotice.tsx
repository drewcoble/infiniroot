import { useQuery } from "convex/react";
import { Alert } from "@mantine/core";
import { TriangleAlert } from "lucide-react";
import { api } from "@infinidata/api";
import type { SetupStepId } from "./steps";
import type { SetupLeague } from "./useSetupLeague";

// Story 491 (warn, not lock), design D17/D18: a step opened from Options
// after the draft has started says what saving it will do to the live
// draft, and the limit the picks already made set, before the user saves.
// The server enforces the same limits (settingsChecks.ts) and its message
// shows if a save goes past one.
export function AfterStartNotice({
  league,
  step,
}: {
  league: SetupLeague;
  step: SetupStepId;
}) {
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, {
    seasonId: league.season._id,
  });
  if (!league.isStarted || picks === undefined) return null;
  const season = league.season;
  const isAuction = (season.draftType ?? "auction") === "auction";
  const teamName = (teamId: string) =>
    league.teams.find((team) => team._id === teamId)?.name ?? "A team";

  const countByTeam = new Map<string, number>();
  const spentByTeam = new Map<string, number>();
  for (const pick of picks) {
    countByTeam.set(pick.teamId, (countByTeam.get(pick.teamId) ?? 0) + 1);
    spentByTeam.set(pick.teamId, (spentByTeam.get(pick.teamId) ?? 0) + (pick.price ?? 0));
  }
  const most = (map: Map<string, number>, include: (teamId: string) => boolean = () => true) => {
    let best: [string, number] | null = null;
    for (const entry of map) {
      if (include(entry[0]) && (!best || entry[1] > best[1])) best = entry;
    }
    return best;
  };

  let detail: string | null;
  switch (step) {
    case "roster": {
      const top = most(countByTeam);
      // Snake/linear: a round with a keeper also sets a floor (traded or
      // forfeited picks do too; the server names the round if so).
      const keeperRound = picks
        .filter((pick) => pick.isKeeper)
        .reduce((max, pick) => Math.max(max, pick.round ?? 0), 0);
      const lead = isAuction
        ? "Adding a spot gives every team one more player to buy."
        : "Adding a spot adds a round for every team, and the clock and autopick keep going.";
      const floor = top
        ? ` Roster spots can go down to ${top[1]}, the most players ${teamName(top[0])} has.`
        : "";
      const keeperFloor =
        !isAuction && keeperRound > (top?.[1] ?? 0)
          ? ` A keeper is in round ${keeperRound}, so not below ${keeperRound}.`
          : "";
      detail = `${lead}${floor}${keeperFloor}`;
      break;
    }
    case "budget": {
      // Teams with their own budget don't follow the league budget.
      const top = most(spentByTeam, (teamId) =>
        league.teams.some((team) => team._id === teamId && team.salaryCapOverride === undefined),
      );
      detail = `Every team's max bid updates.${
        top && top[1] > 0
          ? ` ${teamName(top[0])} has spent $${top[1]}, so the budget can't go below $${top[1]}.`
          : ""
      }`;
      break;
    }
    case "scoring":
      detail = "Player values and rankings update for the new scoring. Picks already made stay as they are.";
      break;
    case "type":
      detail = "Keepers already set stay as they are.";
      break;
    case "teams":
      detail = isAuction
        ? "Teams can change until the first pick."
        : "Teams can change until the first pick. Who's up first may change.";
      break;
    case "draftType":
      detail = "Draft type can change until the first pick, and only before any keepers are set.";
      break;
    case "keeperRules":
      detail = "Keepers already set keep their prices and rounds.";
      break;
    case "pickKeepers":
      detail = isAuction
        ? "Each keeper has to fit its team's roster and what it has left to spend."
        : "Each keeper has to fit its team's roster. Keepers in rounds the draft has reached stay where they are.";
      break;
    case "order":
      detail = isAuction
        ? "The new nomination order starts with the next nomination."
        : "The draft order can change until the first pick.";
      break;
    default:
      detail = null;
  }
  if (!detail) return null;
  return (
    <Alert
      color="yellow"
      variant="light"
      icon={<TriangleAlert size={18} />}
      title="The draft has started."
    >
      {detail}
    </Alert>
  );
}
