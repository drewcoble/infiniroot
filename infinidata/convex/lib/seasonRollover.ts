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

// The full set of people running a team, or null when it can't be known:
// no manager ids, or any id that isn't usable (hidden or a placeholder),
// since that unknown person may be the one who left.
function knownManagers(team: PlatformTeamManagers): Set<string> | null {
  if (team.managerIds.length === 0) return null;
  if (team.managerIds.some((id) => !MANAGER_ID_PATTERN.test(id))) return null;
  return new Set(team.managerIds);
}

// Which new-season team carries over which old-season team: the ones still
// run by the same people. Claims can't be told apart by person, so an old
// team carries only when EVERY one of its managers still runs the new team
// (a co-manager added on the new team is fine; one who left is not), and
// that pairing is the only one either side has. A manager who moved, a
// co-manager who left, two old teams merged under one person, or a team
// with any hidden manager id all carry nothing, and the commissioner sends
// a fresh invite instead. Returns new team key -> old team key.
export function matchTeamsByManager(
  oldTeams: readonly PlatformTeamManagers[],
  newTeams: readonly PlatformTeamManagers[],
): Map<string, string> {
  const runsAllOf = (newTeam: PlatformTeamManagers, oldTeam: PlatformTeamManagers) => {
    const oldIds = knownManagers(oldTeam);
    if (!oldIds) return false;
    const newIds = new Set(usableManagerIds(newTeam.managerIds));
    return [...oldIds].every((id) => newIds.has(id));
  };

  const matches = new Map<string, string>();
  for (const newTeam of newTeams) {
    const oldCandidates = oldTeams.filter((oldTeam) => runsAllOf(newTeam, oldTeam));
    const oldTeam = oldCandidates.length === 1 ? oldCandidates[0] : undefined;
    if (!oldTeam) continue;
    // The old team's people must run this new team alone, too.
    const newCandidates = newTeams.filter((team) => runsAllOf(team, oldTeam));
    if (newCandidates.length !== 1 || newCandidates[0]?.teamKey !== newTeam.teamKey) continue;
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
