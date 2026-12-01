import { useNavigate, useParams } from "@tanstack/react-router";

// Opens a bracket game on the Matchup tab: its (first) week, by the first
// of its teams that's known.
export function useOpenMatchup(): (teamIds: (string | null)[], weeks: number[]) => void {
  const navigate = useNavigate();
  const { leagueId } = useParams({ strict: false });
  return (teamIds, weeks) => {
    const team = teamIds.find((id): id is string => id !== null);
    const week = weeks[0];
    if (!leagueId || !team) return;
    void navigate({
      to: "/league/$leagueId/matchup",
      params: { leagueId },
      search: { team, ...(week !== undefined ? { week } : {}) },
    });
  };
}
