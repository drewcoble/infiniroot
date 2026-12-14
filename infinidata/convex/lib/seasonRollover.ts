// Pure helpers behind InfiniFaab's season rollover
// (infinileague/auction/rollover.ts), kept apart so they can be tested
// without a database or a platform.

// A team on the platform, with the account ids of the people who run it
// (Yahoo's manager guids; the manager and any co-managers).
export interface PlatformTeamManagers {
  teamKey: string;
  managerIds: string[];
}

// Yahoo account ids look like "ABCDEFGHIJKLMNOPQRSTUVWXYZ" - long, letters
// and digits only. Anything else (empty, or a placeholder Yahoo might send
// for a hidden manager) can't prove two teams are run by the same person,
// so it's ignored rather than matched on.
const MANAGER_ID_PATTERN = /^[A-Za-z0-9]{8,}$/;

export function usableManagerIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => MANAGER_ID_PATTERN.test(id)))];
}

// Which new-season team carries over which old-season team: the ones run by
// the same people. A new team carries an old one only when they share a
// manager AND that pairing is the only one either side has - a manager who
// moved to another team, two old teams merged under one person, or a team
// with no usable manager id all carry nothing, and the commissioner sends a
// fresh invite instead. Returns new team key -> old team key.
export function matchTeamsByManager(
  oldTeams: readonly PlatformTeamManagers[],
  newTeams: readonly PlatformTeamManagers[],
): Map<string, string> {
  const candidates = (from: PlatformTeamManagers, pool: readonly PlatformTeamManagers[]) => {
    const ids = new Set(usableManagerIds(from.managerIds));
    if (ids.size === 0) return [];
    return pool.filter((team) => usableManagerIds(team.managerIds).some((id) => ids.has(id)));
  };

  const matches = new Map<string, string>();
  for (const newTeam of newTeams) {
    const oldCandidates = candidates(newTeam, oldTeams);
    const oldTeam = oldCandidates.length === 1 ? oldCandidates[0] : undefined;
    if (!oldTeam) continue;
    // The old team must point back at this new team alone, too.
    const backCandidates = candidates(oldTeam, newTeams);
    if (backCandidates.length !== 1 || backCandidates[0]?.teamKey !== newTeam.teamKey) continue;
    matches.set(newTeam.teamKey, oldTeam.teamKey);
  }
  return matches;
}

// The season a renewed league is for must come after the one it renews.
// Years are stored as strings ("2027").
export function isLaterSeason(newYear: string, oldYear: string): boolean {
  const next = Number(newYear);
  const prev = Number(oldYear);
  return Number.isInteger(next) && Number.isInteger(prev) && next > prev;
}
