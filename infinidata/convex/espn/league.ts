import { v } from "convex/values";
import { action, internalQuery, type ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { Doc, Id } from "../_generated/dataModel";
import { currentSeason } from "../lib/dataFetch";
import { DEF_TEAM_FPIDS } from "../sleeper/client";
import { createFallbackMatcher, normalizePlayerName } from "../playerNameMatch";
import { espnDstScoring, type DstScoring } from "../lib/dstScoring";
import {
  mapEspnDraftType,
  mapEspnRosterSlots,
  mapEspnScoring,
  mapEspnSixPointPassTds,
  mapEspnTeScoring,
  mapEspnWaiverReadings,
  mapEspnWaiverType,
  ESPN_IR_SLOT_ID,
  type EspnLeagueSettings,
} from "./leagueSettingsMapping";
import type { MappedRosterSlots } from "../sleeper/leagueSettingsMapping";
import type { WaiverReadings } from "../lib/waiverSettingsCheck";
import { ESPN_PRO_TEAM_ABBR } from "./client";
import { recordablePosition } from "../lib/platformPosition";
import type { Scoring, TeScoring } from "../scoring";
import type { DraftType } from "../draftType";

// ESPN's fantasy league API - same undocumented lm-api-reads host
// convex/espn/client.ts reads player rankings from. No auth: this only
// works for leagues the league manager has made public ("Make League
// Viewable to Public" in ESPN's Basic Settings). A private league needs the
// member's espn_s2/SWID cookies, which this app deliberately doesn't
// collect yet - ESPN answers 401 for those, surfaced as a plain-language
// error below. Every response shape here was confirmed live 2026-10-10
// against a real public league (164483).
const LEAGUE_API_BASE_URL =
  "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

interface EspnRosterEntry {
  playerId: number;
  lineupSlotId: number;
  playerPoolEntry?: {
    player?: {
      id: number;
      fullName?: string;
      defaultPositionId?: number;
      proTeamId?: number;
      // statSourceId 0 = actual, 1 = projected; appliedTotal is already in
      // this league's own scoring. One block per (season, period) - see
      // fetchEspnTeamWeekEntries.
      stats?: Array<{
        seasonId: number;
        scoringPeriodId: number;
        statSourceId: number;
        appliedTotal?: number;
      }>;
    };
  };
}

interface EspnTeam {
  id: number;
  // Newer leagues carry one `name`; older ones split it into location +
  // nickname (both null on the confirmed-live league) - see espnTeamName.
  name?: string | null;
  location?: string | null;
  nickname?: string | null;
  abbrev?: string;
  // mTeam's team logo - confirmed live on the public test league: an ESPN
  // logo-pack SVG (logoType VECTOR), a link to an image hosted anywhere
  // (CUSTOM / CUSTOM_VALID), or an upload to ESPN's own image host
  // (CUSTOM_UPLOAD), which answers 401 without an ESPN sign-in.
  logo?: string;
  logoType?: string;
  primaryOwner?: string;
  waiverRank?: number;
  // Playoff seed - confirmed live against league 164483: the final seeds
  // once the bracket is set (1-6 there, 7-10 for the rest).
  playoffSeed?: number;
  record?: {
    overall?: {
      wins?: number;
      losses?: number;
      ties?: number;
      pointsFor?: number;
      pointsAgainst?: number;
    };
  };
  // FAAB dollars spent so far this season (not remaining).
  transactionCounter?: { acquisitionBudgetSpent?: number };
  roster?: { entries?: EspnRosterEntry[] };
}

interface EspnMember {
  id: string;
  displayName?: string;
  firstName?: string;
  lastName?: string;
}

interface EspnScheduleEntry {
  matchupPeriodId: number;
  // totalPoints covers the whole matchup period.
  home?: { teamId: number; totalPoints?: number };
  away?: { teamId: number; totalPoints?: number };
  // "HOME" / "AWAY" once decided, else "UNDECIDED" - confirmed live.
  winner?: string;
  // "NONE" for a regular-season game, a bracket name (WINNERS_BRACKET etc.)
  // for playoffs/consolation - confirmed live against league 164483.
  playoffTierType?: string;
}

interface EspnLeague {
  id: number;
  seasonId: number;
  settings?: EspnLeagueSettings & { scheduleSettings?: EspnScheduleSettings };
  teams?: EspnTeam[];
  members?: EspnMember[];
  schedule?: EspnScheduleEntry[];
}

// mSettings' schedule block - matchupPeriods maps each matchup period id
// to the NFL weeks (scoring periods) it covers, e.g. { "1": [1], ... }.
// Confirmed live against league 164483.
interface EspnScheduleSettings {
  matchupPeriods?: Record<string, number[]>;
  // Regular-season matchup periods; playoff periods follow.
  matchupPeriodCount?: number;
  playoffTeamCount?: number;
}

export async function fetchEspnLeague(
  espnLeagueId: string,
  season: string,
  views: string[],
  // e.g. scoringPeriodId - scopes mRoster to that week's lineup.
  extraParams: Record<string, string> = {},
): Promise<EspnLeague> {
  const query = [
    ...views.map((view) => `view=${view}`),
    ...Object.entries(extraParams).map(
      ([key, value]) => `${key}=${encodeURIComponent(value)}`,
    ),
  ].join("&");
  const response = await fetch(
    `${LEAGUE_API_BASE_URL}/seasons/${season}/segments/0/leagues/${encodeURIComponent(espnLeagueId)}?${query}`,
  );
  if (response.status === 401) {
    throw new Error(
      "This ESPN league is private. Only public ESPN leagues can be added " +
        "right now - your league manager can turn on \"Make League Viewable " +
        "to Public\" in ESPN's League Settings > Basic Settings.",
    );
  }
  if (response.status === 404) {
    throw new Error(
      `No ESPN league found with id ${espnLeagueId} for the ${season} season.`,
    );
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `ESPN league request failed: ${response.status} ${response.statusText}` +
        (body ? ` - ${body}` : ""),
    );
  }
  return await response.json();
}

// Accepts either a bare league id or anything pasted from the browser's
// address bar on an ESPN league page (every ESPN fantasy URL for a league
// carries ?leagueId=...), since ESPN shows the id nowhere else.
export function parseEspnLeagueId(input: string): string {
  const trimmed = input.trim();
  const fromUrl = /[?&]leagueId=(\d+)/i.exec(trimmed);
  if (fromUrl?.[1]) return fromUrl[1];
  if (/^\d+$/.test(trimmed)) return trimmed;
  throw new Error("Enter an ESPN league ID, or paste your league's ESPN URL.");
}

function espnTeamName(team: EspnTeam): string {
  if (team.name?.trim()) return team.name.trim();
  const joined = [team.location, team.nickname].filter(Boolean).join(" ").trim();
  return joined || team.abbrev || `Team ${team.id}`;
}

function espnMemberName(member: EspnMember | undefined): string | undefined {
  if (!member) return undefined;
  const fullName = [member.firstName, member.lastName].filter(Boolean).join(" ");
  return member.displayName || fullName || undefined;
}

// ESPN defaultPositionId -> ours (same mapping convex/espn/rankings.ts
// confirmed, plus 16 = D/ST).
const ESPN_POSITION_TO_OURS: Record<number, Doc<"players">["position"]> = {
  1: "QB",
  2: "RB",
  3: "WR",
  4: "TE",
  5: "K",
  16: "DST",
};

interface EspnRosterPlayer {
  espnId: number;
  name: string;
  position?: string;
  proTeamId?: number;
}

function extractRosterPlayers(team: EspnTeam): EspnRosterPlayer[] {
  return (team.roster?.entries ?? []).map((entry) => {
    const player = entry.playerPoolEntry?.player;
    const position =
      player?.defaultPositionId !== undefined
        ? ESPN_POSITION_TO_OURS[player.defaultPositionId]
        : undefined;
    return {
      espnId: entry.playerId,
      name: player?.fullName ?? "",
      ...(position ? { position } : {}),
      ...(player?.proTeamId !== undefined ? { proTeamId: player.proTeamId } : {}),
    };
  });
}

// ESPN player id -> fpid. Primary path is the exact players.by_espn_id join
// (Sleeper's own espn_id crosswalk - see schema.ts's players.espnId); D/ST
// goes through proTeamId instead, and anyone the crosswalk misses (rookies
// before Sleeper backfills their espn_id, mostly) falls back to the same
// normalized name+position match convex/espn/rankings.ts uses, then to
// createFallbackMatcher's team-scoped position-mismatch/nickname matches.
export const resolveEspnPlayersToFpids = internalQuery({
  args: {
    players: v.array(
      v.object({
        espnId: v.number(),
        name: v.string(),
        position: v.optional(v.string()),
        proTeamId: v.optional(v.number()),
      }),
    ),
  },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ espnId: number; fpid: number }>> => {
    const matches: Array<{ espnId: number; fpid: number }> = [];
    const misses: typeof args.players = [];
    for (const player of args.players) {
      if (player.position === "DST") {
        const abbr =
          player.proTeamId !== undefined
            ? ESPN_PRO_TEAM_ABBR[player.proTeamId]
            : undefined;
        const fpid = abbr ? DEF_TEAM_FPIDS[abbr] : undefined;
        if (fpid !== undefined) matches.push({ espnId: player.espnId, fpid });
        continue;
      }
      const linked = await ctx.db
        .query("players")
        .withIndex("by_espn_id", (q) => q.eq("espnId", player.espnId))
        .first();
      if (linked) {
        matches.push({ espnId: player.espnId, fpid: linked.fpid });
      } else {
        misses.push(player);
      }
    }

    if (misses.length > 0) {
      const allPlayers = await ctx.db.query("players").collect();
      const byNameAndPosition = new Map<string, number>();
      for (const player of allPlayers) {
        byNameAndPosition.set(
          `${normalizePlayerName(player.name)}|${player.position}`,
          player.fpid,
        );
      }
      const matchFallback = createFallbackMatcher(allPlayers);
      for (const player of misses) {
        if (!player.position || !player.name) continue;
        let fpid = byNameAndPosition.get(
          `${normalizePlayerName(player.name)}|${player.position}`,
        );
        const team =
          player.proTeamId !== undefined ? ESPN_PRO_TEAM_ABBR[player.proTeamId] : undefined;
        if (fpid === undefined && team) {
          fpid = matchFallback(player.name, player.position, team);
        }
        if (fpid !== undefined) matches.push({ espnId: player.espnId, fpid });
      }
    }
    return matches;
  },
});

export interface EspnTeamRow {
  teamId: string;
  teamName: string;
  ownerName: string | undefined;
}

function teamRows(league: EspnLeague): EspnTeamRow[] {
  const memberById = new Map((league.members ?? []).map((m) => [m.id, m]));
  return (league.teams ?? []).map((team) => ({
    teamId: String(team.id),
    teamName: espnTeamName(team),
    ownerName: espnMemberName(
      team.primaryOwner ? memberById.get(team.primaryOwner) : undefined,
    ),
  }));
}

export interface EspnImportPreview {
  espnLeagueId: string;
  name: string;
  season: string;
  teamCount: number;
  // Undefined for an ESPN draft type this app has no equivalent for - the
  // wizard falls back to auction, same as Sleeper's preview.
  draftType: DraftType | undefined;
  scoring: Scoring;
  teScoring: TeScoring;
  sixPointPassTds: boolean;
  rosterSlots: MappedRosterSlots["rosterSlots"];
  flexPositions: MappedRosterSlots["flexPositions"];
  superflexPositions: MappedRosterSlots["superflexPositions"];
  droppedSlots: string[];
  teams: EspnTeamRow[];
}

// Powers every app's "Add League > ESPN" wizard - one round trip for the
// settings to pre-fill and the team list to map. No auth check, same as
// previewSleeperImport: it only reads ESPN's own public data. Takes the raw
// user input (id or pasted URL) and returns the parsed id, so the wizard
// never has to parse ESPN URLs itself. No ESPN-account concept exists to
// pre-select "which team is me", so the wizard asks.
export const previewEspnImport = action({
  args: { leagueInput: v.string() },
  handler: async (_ctx, args): Promise<EspnImportPreview> => {
    const espnLeagueId = parseEspnLeagueId(args.leagueInput);
    const season = currentSeason();
    const league = await fetchEspnLeague(espnLeagueId, season, [
      "mSettings",
      "mTeam",
    ]);
    const settings = league.settings;
    if (!settings) {
      throw new Error("ESPN didn't return settings for this league.");
    }
    const mapped = mapEspnRosterSlots(settings.rosterSettings?.lineupSlotCounts);
    const teams = teamRows(league);
    return {
      espnLeagueId,
      name: settings.name,
      season,
      teamCount: settings.size || teams.length,
      draftType: mapEspnDraftType(settings.draftSettings),
      scoring: mapEspnScoring(settings.scoringSettings),
      teScoring: mapEspnTeScoring(settings.scoringSettings),
      sixPointPassTds: mapEspnSixPointPassTds(settings.scoringSettings),
      rosterSlots: mapped.rosterSlots,
      flexPositions: mapped.flexPositions,
      superflexPositions: mapped.superflexPositions,
      droppedSlots: mapped.droppedSlots,
      teams,
    };
  },
});

// A logo our app can actually load - not CUSTOM_UPLOAD (see EspnTeam.logo).
// null otherwise, so infinileague shows the team's initials.
function espnTeamLogoUrl(team: EspnTeam): string | null {
  if (!team.logo || team.logoType === "CUSTOM_UPLOAD") return null;
  return team.logo;
}

// infinidraft's Season Settings team-mapping step (for a league linked
// after creation rather than through the import wizard).
export const fetchEspnLeagueTeams = action({
  args: { espnLeagueId: v.string() },
  handler: async (_ctx, args): Promise<EspnTeamRow[]> => {
    const league = await fetchEspnLeague(args.espnLeagueId, currentSeason(), [
      "mTeam",
    ]);
    return teamRows(league);
  },
});

// Pulls every mapped team's roster, FAAB spend, record and waiver rank from
// the linked ESPN league in one request (unlike Yahoo's per-team calls) and
// writes them through the same shared rosterSync.ts path as the Sleeper/
// Yahoo syncs. Reads the season's own year as ESPN's seasonId, since ESPN
// keeps one league id across seasons.
export const syncEspnLeagueRoster = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx: ActionCtx, args): Promise<{ syncedTeams: number }> => {
    const { season } = await ctx.runQuery(
      internal.rosterSync.requireOwnedSeasonForSync,
      { seasonId: args.seasonId },
    );
    const { syncedTeams } = await runEspnRosterSync(ctx, season);
    return { syncedTeams };
  },
});

// syncEspnLeagueRoster's work, minus the owner check - infiniyoffs runs it for a league
// member's visit (see convex/infiniyoffs/refresh.ts).
export async function runEspnRosterSync(
  ctx: ActionCtx,
  season: Doc<"seasons">,
): Promise<{ syncedTeams: number; waiverReadings: WaiverReadings }> {
  if (!season.espnLeagueId) {
    throw new Error("This league isn't linked to an ESPN league yet.");
  }

  const league = await fetchEspnLeague(season.espnLeagueId, season.year, [
    "mSettings",
    "mTeam",
    "mRoster",
    "mStandings",
  ]);
  const acquisition = league.settings?.acquisitionSettings;
  const waiverType = mapEspnWaiverType(acquisition);

  // Re-read every sync, same self-healing rationale as Sleeper's. Unlike
  // Yahoo, ESPN reports the real league-wide FAAB budget.
  await ctx.runMutation(internal.rosterSync.updateSeasonWaiverSettings, {
    seasonId: season._id,
    waiverType,
    ...(waiverType === "faab" && acquisition?.acquisitionBudget !== undefined
      ? { faabBudget: acquisition.acquisitionBudget }
      : {}),
  });

  const espnTeamById = new Map(
    (league.teams ?? []).map((team) => [String(team.id), team]),
  );
  const teams: Doc<"seasonTeams">[] = await ctx.runQuery(
    internal.seasonTeams.listSeasonTeamsInternal,
    { seasonId: season._id },
  );
  const linked = teams.flatMap((team) => {
    const espnTeam = team.espnTeamId
      ? espnTeamById.get(team.espnTeamId)
      : undefined;
    return espnTeam ? [{ team, espnTeam }] : [];
  });

  // One resolution pass across every roster, so the name-match fallback's
  // full players scan happens at most once per sync.
  const rosterPlayers = linked.flatMap(({ espnTeam }) => extractRosterPlayers(espnTeam));
  const resolved: Array<{ espnId: number; fpid: number }> = await ctx.runQuery(
    internal.espn.league.resolveEspnPlayersToFpids,
    { players: rosterPlayers },
  );
  const fpidByEspnId = new Map(resolved.map((r) => [r.espnId, r.fpid]));
  await ctx.runMutation(internal.players.recordPlatformPositions, {
    platform: "espn",
    rows: rosterPlayers.flatMap((player) => {
      const fpid = fpidByEspnId.get(player.espnId);
      const position = recordablePosition(player.position);
      return fpid !== undefined && position ? [{ fpid, position }] : [];
    }),
  });

  await ctx.runMutation(internal.rosterSync.writeSeasonStandings, {
    seasonId: season._id,
    teams: linked.map(({ team, espnTeam }) => {
      const record = espnTeam.record?.overall;
      return {
        teamId: team._id,
        wins: record?.wins ?? 0,
        losses: record?.losses ?? 0,
        ties: record?.ties ?? 0,
        pointsFor: record?.pointsFor ?? 0,
        pointsAgainst: record?.pointsAgainst ?? 0,
      };
    }),
  });

  for (const { team, espnTeam } of linked) {
    const fpids = (espnTeam.roster?.entries ?? [])
      .map((entry) => fpidByEspnId.get(entry.playerId))
      .filter((fpid): fpid is number => fpid !== undefined);
    // ESPN's IR slot doesn't count against the roster limit.
    const reserveFpids = (espnTeam.roster?.entries ?? [])
      .filter((entry) => entry.lineupSlotId === ESPN_IR_SLOT_ID)
      .map((entry) => fpidByEspnId.get(entry.playerId))
      .filter((fpid): fpid is number => fpid !== undefined);
    await ctx.runMutation(internal.rosterSync.replaceRosterForTeam, {
      seasonId: season._id,
      teamId: team._id as Id<"seasonTeams">,
      fpids,
      reserveFpids,
      faabSpent: espnTeam.transactionCounter?.acquisitionBudgetSpent ?? 0,
      ...(waiverType === "priority" && espnTeam.waiverRank !== undefined
        ? { waiverPosition: espnTeam.waiverRank }
        : {}),
      name: espnTeamName(espnTeam),
      logoUrl: espnTeamLogoUrl(espnTeam),
    });
  }

  // Fills in this league's rest-of-season board now if it doesn't have
  // one yet (a just-connected league), rather than at the next daily
  // cron - see rosVor.ts's ensureSeasonRosVor.
  await ctx.scheduler.runAfter(0, internal.rosVor.ensureSeasonRosVor, { seasonId: season._id });

  // InfiniFaab's waiver settings check (lib/waiverSettingsCheck.ts).
  return { syncedTeams: linked.length, waiverReadings: mapEspnWaiverReadings(acquisition) };
}

// Who an ESPN team plays in a given week, for infinileague's Matchup tab.
// mMatchupScore is the lightest view that still carries the full schedule.
// Regular-season matchupPeriodId lines up 1:1 with the NFL week; a league
// with multi-week playoff rounds won't match there, which just falls back
// to null (manual opponent pick), same as a bye.
export async function fetchEspnOpponentTeamId(
  espnLeagueId: string,
  season: string,
  week: string,
  espnTeamId: string,
): Promise<string | null> {
  const league = await fetchEspnLeague(espnLeagueId, season, ["mMatchupScore"]);
  const selfId = Number(espnTeamId);
  for (const matchup of league.schedule ?? []) {
    if (String(matchup.matchupPeriodId) !== week) continue;
    const home = matchup.home?.teamId;
    const away = matchup.away?.teamId;
    if (home === selfId) return away !== undefined ? String(away) : null;
    if (away === selfId) return home !== undefined ? String(home) : null;
  }
  return null;
}

// Every regular-season ESPN pairing, for infinileague's projected
// standings - the whole season comes back in one request. Each matchup
// carries the NFL weeks its matchup period covers (one, except in a league
// with multi-week periods).
export async function fetchEspnRegularSeasonMatchups(
  espnLeagueId: string,
  season: string,
): Promise<{ weeks: number[]; teams: [string, string] }[]> {
  const league = await fetchEspnLeague(espnLeagueId, season, ["mMatchupScore", "mSettings"]);
  const matchupPeriods = league.settings?.scheduleSettings?.matchupPeriods ?? {};
  const matchups: { weeks: number[]; teams: [string, string] }[] = [];
  for (const entry of league.schedule ?? []) {
    if (entry.playoffTierType !== undefined && entry.playoffTierType !== "NONE") continue;
    const home = entry.home?.teamId;
    const away = entry.away?.teamId;
    if (home === undefined || away === undefined) continue;
    const weeks = matchupPeriods[String(entry.matchupPeriodId)] ?? [entry.matchupPeriodId];
    matchups.push({ weeks, teams: [String(home), String(away)] });
  }
  return matchups;
}

export interface EspnPlayoffGame {
  matchupPeriodId: number;
  // Missing away = a bye (round 1) or an opponent not set yet.
  home: { teamId: string; points: number | null } | null;
  away: { teamId: string; points: number | null } | null;
  winnerTeamId: string | null;
}

export interface EspnPlayoffSchedule {
  regularSeasonPeriodCount: number;
  playoffTeamCount: number;
  matchupPeriods: Record<string, number[]>;
  // WINNERS_BRACKET games only, in schedule order - the consolation ladders
  // are left out. Empty until ESPN sets the bracket (it lists no playoff
  // games before then - confirmed live mid-season on league 164483).
  games: EspnPlayoffGame[];
  seeds: Record<string, number>;
}

// The championship bracket's games, for infinileague's playoffs view - one
// request, same views as fetchEspnRegularSeasonMatchups plus mTeam for
// seeds.
export async function fetchEspnPlayoffSchedule(
  espnLeagueId: string,
  season: string,
): Promise<EspnPlayoffSchedule> {
  const league = await fetchEspnLeague(espnLeagueId, season, [
    "mMatchupScore",
    "mSettings",
    "mTeam",
  ]);
  const scheduleSettings = league.settings?.scheduleSettings;
  const side = (entry: EspnScheduleEntry["home"]) =>
    entry ? { teamId: String(entry.teamId), points: entry.totalPoints ?? null } : null;
  const games: EspnPlayoffGame[] = [];
  for (const entry of league.schedule ?? []) {
    if (entry.playoffTierType !== "WINNERS_BRACKET") continue;
    const home = side(entry.home);
    const away = side(entry.away);
    games.push({
      matchupPeriodId: entry.matchupPeriodId,
      home,
      away,
      winnerTeamId:
        entry.winner === "HOME" ? (home?.teamId ?? null)
        : entry.winner === "AWAY" ? (away?.teamId ?? null)
        : null,
    });
  }
  const seeds: Record<string, number> = {};
  for (const team of league.teams ?? []) {
    if (team.playoffSeed !== undefined) seeds[String(team.id)] = team.playoffSeed;
  }
  return {
    regularSeasonPeriodCount: scheduleSettings?.matchupPeriodCount ?? 0,
    playoffTeamCount: scheduleSettings?.playoffTeamCount ?? 0,
    matchupPeriods: scheduleSettings?.matchupPeriods ?? {},
    games,
    seeds,
  };
}

export interface EspnWeekEntry {
  espnId: number;
  name: string;
  position?: string;
  proTeamId?: number;
  lineupSlotId: number;
  actualPoints?: number;
}

// One team's lineup for a given week, for infinileague's team page.
// Passing scoringPeriodId makes mRoster return the roster/lineup as it stood
// that week (confirmed live - a past week shows that week's starters, not
// today's), and each player's stats then include that week's actual block
// (statSourceId 0, absent until they've played) with appliedTotal already in
// the league's own scoring - the ESPN counterpart to Sleeper's
// players_points. mSettings rides along on the same request for the
// league's DST scoring (infinileague's DST projections).
export async function fetchEspnTeamWeekEntries(
  espnLeagueId: string,
  season: string,
  week: string,
  espnTeamId: string,
): Promise<{ entries: EspnWeekEntry[]; dstScoring: DstScoring }> {
  const league = await fetchEspnLeague(espnLeagueId, season, ["mRoster", "mSettings"], {
    scoringPeriodId: week,
  });
  const dstScoring = espnDstScoring(league.settings?.scoringSettings?.scoringItems);
  const team = (league.teams ?? []).find((t) => String(t.id) === espnTeamId);
  if (!team) return { entries: [], dstScoring };
  const rosterPlayers = new Map(
    extractRosterPlayers(team).map((player) => [player.espnId, player]),
  );
  const entries = (team.roster?.entries ?? []).map((entry) => {
    const actual = entry.playerPoolEntry?.player?.stats?.find(
      (block) =>
        block.statSourceId === 0 &&
        String(block.seasonId) === season &&
        String(block.scoringPeriodId) === week,
    );
    const player = rosterPlayers.get(entry.playerId);
    return {
      espnId: entry.playerId,
      name: player?.name ?? "",
      ...(player?.position ? { position: player.position } : {}),
      ...(player?.proTeamId !== undefined ? { proTeamId: player.proTeamId } : {}),
      lineupSlotId: entry.lineupSlotId,
      ...(actual?.appliedTotal !== undefined
        ? { actualPoints: actual.appliedTotal }
        : {}),
    };
  });
  return { entries, dstScoring };
}
