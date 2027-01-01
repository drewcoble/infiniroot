import { v } from "convex/values";
import { action, internalQuery, type ActionCtx, type QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { Doc, Id } from "../../_generated/dataModel";
import { fetchYahooApi, mergeYahooFields, findNodesByKey } from "./client";
import { withYahooToken } from "./oauth";
import { DEF_TEAM_FPIDS } from "../../sleeper/client";
import {
  createFallbackMatcher,
  normalizeYahooPlayerName,
  playerMatchFields,
} from "../../playerNameMatch";
import { recordablePosition } from "../../lib/platformPosition";
import {
  mapYahooRosterPositions,
  mapYahooScoringSettings,
  mapYahooSixPointPassTds,
  mapYahooTeScoring,
  mapYahooWaiverReadings,
  mapYahooWaiverType,
  type MappedRosterSlots,
} from "./leagueSettingsMapping";
import type { WaiverReadings } from "../../lib/waiverSettingsCheck";
import type { Scoring, TeScoring } from "../../scoring";
import type { LeagueType } from "../../leagueType";
import { nflSeasonYear } from "../../lib/nflSeason";

export const listMyYahooLeagues = action({
  args: {},
  handler: async (ctx): Promise<Array<{ leagueKey: string; name: string }>> => {
    const userId: Id<"users"> = await ctx.runQuery(
      internal.infinidraft.yahoo.oauth.requireSignedInUserId,
      {},
    );
    return await withYahooToken(ctx, userId, (accessToken) =>
      fetchYahooLeaguesForLogin(accessToken),
    );
  },
});

// The signed-in Yahoo account's leagues in the current NFL game (Yahoo's
// "nfl" game key always means this season's game). Shared with InfiniFaab's
// season rollover (infinileague/auction/rollover.ts), which looks through
// them for the league that renews last season's.
export async function fetchYahooLeaguesForLogin(
  accessToken: string,
): Promise<Array<{ leagueKey: string; name: string }>> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    "/users;use_login=1/games;game_keys=nfl/leagues",
  );
  const seen = new Map<string, { leagueKey: string; name: string }>();
  for (const node of findNodesByKey(json, "league")) {
    const fields = mergeYahooFields(node);
    if (typeof fields.league_key !== "string") continue;
    seen.set(fields.league_key, {
      leagueKey: fields.league_key,
      name: typeof fields.name === "string" ? fields.name : "Unknown league",
    });
  }
  return [...seen.values()];
}

export interface YahooTeamRow {
  teamKey: string;
  teamName: string;
  managerName: string;
  // Yahoo's team resource sets is_owned_by_current_login: 1 on whichever
  // team belongs to the signed-in account - unverified against a live
  // response (see YAHOO.md), used by previewYahooImport below to
  // auto-select "which team is me" the same way previewSleeperImport uses
  // the resolved Sleeper user_id.
  isCurrentUser: boolean;
  // Yahoo's account id (guid) of every manager and co-manager on the team -
  // the same person keeps the same guid from season to season, which is how
  // InfiniFaab's season rollover (infinileague/auction/rollover.ts) tells
  // that the same people run a team. From Yahoo's documented manager fields,
  // NOT confirmed against a live response (see YAHOO.md); "" for a manager
  // node with no guid, empty when Yahoo sends no managers.
  managerGuids: string[];
}

// Shared by fetchYahooLeagueTeams (Season Settings' team-mapping step),
// previewYahooImport below (creation-time import) and InfiniFaab's season
// rollover - all need "every team in this league, with its manager name
// and whether it's the signed-in user's own team."
export async function fetchYahooTeamsForLeague(
  accessToken: string,
  leagueKey: string,
): Promise<YahooTeamRow[]> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/teams`,
  );
  const teamNodes = findNodesByKey(json, "team");
  if (teamNodes.length === 0) {
    // Diagnostic for the "opponent names required (got 0)" failure mode -
    // remove once the team-parsing shape in mergeYahooFields/findNodesByKey
    // is confirmed against a real response and this stops happening.
    console.error("fetchYahooTeamsForLeague: no team nodes found, raw response:", JSON.stringify(json));
  }
  return teamNodes
    .map((node) => {
      const fields = mergeYahooFields(node);
      const managerFields = findNodesByKey(node, "manager").map((m) =>
        mergeYahooFields(m),
      );
      const managerName = managerFields[0]?.nickname;
      const isCurrentUser =
        fields.is_owned_by_current_login === 1 ||
        fields.is_owned_by_current_login === "1" ||
        fields.is_owned_by_current_login === true;
      return {
        teamKey: typeof fields.team_key === "string" ? fields.team_key : "",
        teamName: typeof fields.name === "string" ? fields.name : "Unknown team",
        managerName:
          typeof managerName === "string" ? managerName : "Unknown manager",
        isCurrentUser,
        // One entry per manager node: a manager Yahoo sends with no guid
        // (hidden) stays in as "", so rollover sees an unknown person on the
        // team instead of losing them.
        managerGuids: managerFields.map((m) => (typeof m.guid === "string" ? m.guid : "")),
      };
    })
    .filter((team) => team.teamKey !== "");
}

export interface YahooTeamStandings {
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  pointsAgainst: number;
  // The team's current name - Yahoo's standings collection returns full
  // team resources, so this rides along for free and lets the sync pick up
  // a manager's mid-season rename. Absent if the node had no name.
  name?: string;
  // The team's logo URL, from the same team resource - see yahooTeamLogoUrl.
  logoUrl?: string;
}

// Yahoo's team resource carries `team_logos: [{ team_logo: { size, url } }]`
// (Yahoo hosts a default logo for teams without a custom one) - from Yahoo's
// documented response shape, NOT confirmed against a live response (see
// YAHOO.md). Prefers the "large" size; undefined when none is found, which
// leaves any stored logo alone.
function yahooTeamLogoUrl(teamLogos: unknown): string | undefined {
  const logos = findNodesByKey(teamLogos, "team_logo").map((node) => mergeYahooFields(node));
  const pick = logos.find((logo) => logo.size === "large") ?? logos[0];
  return typeof pick?.url === "string" && pick.url ? pick.url : undefined;
}

// One request covers every team in the league (unlike the per-team FAAB
// balance lookup in syncYahooLeagueRoster below, which has no known
// collection-level equivalent) - endpoint `/league/{leagueKey}/standings`,
// each team node's `team_standings.outcome_totals.wins/losses/ties` and
// `team_standings.points_for/points_against` fields, from general knowledge
// of Yahoo's Fantasy API and NOT confirmed against a live response (see
// YAHOO.md). Best-effort per team: one missing/unreachable team_standings
// subtree just leaves that team out of the returned map rather than failing
// the whole sync - syncYahooLeagueRoster falls back to zeroed standings for
// any team not found here.
async function fetchYahooStandingsForLeague(
  accessToken: string,
  leagueKey: string,
): Promise<Map<string, YahooTeamStandings>> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/standings`,
  );
  const standingsByTeamKey = new Map<string, YahooTeamStandings>();
  for (const node of findNodesByKey(json, "team")) {
    const fields = mergeYahooFields(node);
    const teamKey = typeof fields.team_key === "string" ? fields.team_key : undefined;
    if (!teamKey) continue;
    const standingsFields = mergeYahooFields(fields.team_standings);
    const outcomeTotals = mergeYahooFields(standingsFields.outcome_totals);
    const logoUrl = yahooTeamLogoUrl(fields.team_logos);
    standingsByTeamKey.set(teamKey, {
      wins: Number(outcomeTotals.wins) || 0,
      losses: Number(outcomeTotals.losses) || 0,
      ties: Number(outcomeTotals.ties) || 0,
      pointsFor: Number(standingsFields.points_for) || 0,
      pointsAgainst: Number(standingsFields.points_against) || 0,
      ...(typeof fields.name === "string" && fields.name
        ? { name: fields.name }
        : {}),
      ...(logoUrl ? { logoUrl } : {}),
    });
  }
  if (standingsByTeamKey.size === 0) {
    // Diagnostic for a still-unconfirmed shape - remove once checked
    // against a real response and this stops happening.
    console.error(
      "fetchYahooStandingsForLeague: no team standings found, raw response:",
      JSON.stringify(json),
    );
  }
  return standingsByTeamKey;
}

// Who a Yahoo-linked team is playing in a given week - endpoint
// `/league/{leagueKey}/scoreboard;week={week}`, from general knowledge of
// Yahoo's Fantasy API and NOT confirmed against a live response (see
// YAHOO.md). Each "matchup" node is expected to nest exactly two "team"
// resources under it (the pairing for that matchup); findNodesByKey digs
// into just that one matchup's subtree rather than the whole scoreboard, so
// it isn't fooled by every other matchup's teams appearing elsewhere in the
// same response. Returns null for a team not found in any matchup (a bye,
// on an odd-sized league) rather than throwing - this is a "best guess,
// fall back to manual" lookup for infinileague's Matchup tab, not a
// hard requirement.
export async function fetchYahooOpponentTeamKey(
  accessToken: string,
  leagueKey: string,
  week: string,
  selfTeamKey: string,
): Promise<string | null> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/scoreboard;week=${week}`,
  );
  for (const teamKeys of parseYahooScoreboardPairs(json)) {
    if (!teamKeys.includes(selfTeamKey)) continue;
    return teamKeys.find((key) => key !== selfTeamKey) ?? null;
  }
  // Diagnostic for an unconfirmed shape - remove once checked against a
  // real response and this stops happening.
  console.error(
    "fetchYahooOpponentTeamKey: self team not found in any matchup, raw response:",
    JSON.stringify(json),
  );
  return null;
}

// Each matchup's team keys from a scoreboard response - see
// fetchYahooOpponentTeamKey above for the expected shape.
function parseYahooScoreboardPairs(json: unknown): string[][] {
  return findNodesByKey(json, "matchup").map((matchupNode) =>
    findNodesByKey(matchupNode, "team")
      .map((node) => mergeYahooFields(node).team_key)
      .filter((key): key is string => typeof key === "string"),
  );
}

// Every pairing in one week's scoreboard, for infinileague's projected
// standings.
export async function fetchYahooWeekPairs(
  accessToken: string,
  leagueKey: string,
  week: number,
): Promise<[string, string][]> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/scoreboard;week=${week}`,
  );
  return parseYahooScoreboardPairs(json)
    .filter((keys) => keys.length === 2)
    .map((keys) => [keys[0]!, keys[1]!]);
}

// The last regular-season week, from the league settings' playoff_start_week
// (or end_week for a league with no playoffs) - documented Yahoo fields, NOT
// confirmed against a live response (see YAHOO.md). Searched for at any
// depth, same as fetchYahooLeagueSettings' other fields.
export function yahooRegularSeasonEndWeek(settingsRaw: unknown): number | null {
  const field = (key: string): unknown => findNodesByKey(settingsRaw, key)[0];
  const endWeek = Number(field("end_week"));
  if (String(field("uses_playoff")) === "0") return endWeek > 0 ? endWeek : null;
  const playoffStart = Number(field("playoff_start_week"));
  if (playoffStart > 1) return playoffStart - 1;
  return endWeek > 0 ? endWeek : null;
}

// Where the playoffs start and how many teams make them, from the same
// documented settings fields (plus num_playoff_teams) - NOT confirmed
// against a live response (see YAHOO.md). Null for a league with no
// playoffs.
export function yahooPlayoffSettings(
  settingsRaw: unknown,
): { startWeek: number; teamCount: number } | null {
  const field = (key: string): unknown => findNodesByKey(settingsRaw, key)[0];
  if (String(field("uses_playoff")) === "0") return null;
  const startWeek = Number(field("playoff_start_week"));
  const teamCount = Number(field("num_playoff_teams"));
  return startWeek > 1 && teamCount > 1 ? { startWeek, teamCount } : null;
}

export interface YahooPlayoffGame {
  teams: { teamKey: string; points: number | null }[];
  winnerTeamKey: string | null;
}

// One week's championship-bracket games (is_playoffs, not is_consolation)
// for infinileague's playoffs view, from the same scoreboard resource as
// fetchYahooWeekPairs - the matchup flags and team_points are documented
// Yahoo fields, NOT confirmed against a live response (see YAHOO.md).
export async function fetchYahooPlayoffGames(
  accessToken: string,
  leagueKey: string,
  week: number,
): Promise<YahooPlayoffGame[]> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/scoreboard;week=${week}`,
  );
  const games: YahooPlayoffGame[] = [];
  for (const matchupNode of findNodesByKey(json, "matchup")) {
    const fields = mergeYahooFields(matchupNode);
    if (String(fields.is_playoffs) !== "1" || String(fields.is_consolation) === "1") continue;
    const teams = findNodesByKey(matchupNode, "team").flatMap((node) => {
      const teamFields = mergeYahooFields(node);
      if (typeof teamFields.team_key !== "string") return [];
      const total = Number(mergeYahooFields(teamFields.team_points).total);
      return [{ teamKey: teamFields.team_key, points: Number.isFinite(total) ? total : null }];
    });
    games.push({
      teams,
      winnerTeamKey: typeof fields.winner_team_key === "string" ? fields.winner_team_key : null,
    });
  }
  return games;
}

export const fetchYahooLeagueTeams = action({
  args: { leagueKey: v.string() },
  handler: async (ctx, args): Promise<YahooTeamRow[]> => {
    const userId: Id<"users"> = await ctx.runQuery(
      internal.infinidraft.yahoo.oauth.requireSignedInUserId,
      {},
    );
    return await withYahooToken(ctx, userId, (accessToken) =>
      fetchYahooTeamsForLeague(accessToken, args.leagueKey),
    );
  },
});

// Yahoo's `editorial_team_abbr` field (present on every player, including
// DEF/DST entries - it's just "which NFL team is this") doesn't always
// match Sleeper's DEF_TEAM_FPIDS keys byte-for-byte. These two are the
// mismatches commonly documented between Yahoo's and other providers' team
// abbreviation conventions - not confirmed against a live Yahoo response
// (see YAHOO.md). Anything else is assumed to already match after
// uppercasing; an abbreviation that still doesn't resolve just drops that
// team's DST from the roster (see matchPlayersToFpids below) rather than
// guessing further.
const YAHOO_TEAM_ABBR_ALIASES: Record<string, string> = {
  JAC: "JAX",
  WSH: "WAS",
};

function normalizeYahooTeamAbbr(abbr: string): string {
  const upper = abbr.toUpperCase();
  return YAHOO_TEAM_ABBR_ALIASES[upper] ?? upper;
}

// Yahoo's own player ids share nothing with Sleeper's (the numbering
// convex/sleeper/client.ts's DEF_TEAM_FPIDS/player_id ids come from, which
// is what this app's fpid actually is) - there's no official crosswalk, so
// this resolves a Yahoo roster to fpids by matching full name + position
// against convex/schema.ts's players table. Inherently imperfect (name
// punctuation/suffix mismatches, genuine name collisions) - see YAHOO.md.
// Team defenses are matched separately (see normalizeYahooTeamAbbr above),
// since Yahoo names them by city/mascot ("49ers") rather than a name that'd
// ever match our DST rows, which are keyed by Sleeper's own synthetic ids.
//
// Shared match core for both resolveFpidsByName (live roster sync, only
// needs the resulting fpid set) and resolvePlayerKeysToFpids below (keeper-
// history import, which needs the fpid correlated back to a specific draft
// pick) - `index` lets each caller re-associate a match with whatever it
// sent in at that position, since unmatched/DEF entries are dropped rather
// than returned as null (a dense, positional array would force every caller
// to filter out placeholders anyway).
//
// Story 146: this runs per team on every roster sync, on every waiver sync
// and on every drop check, so it looks each player up through the name-key
// indexes on players (see schema.ts and playerNameMatch.ts's
// playerMatchFields) instead of reading the whole table. It falls back to
// the old full read, with identical results, while any players row still
// lacks its keys (between deploying this and players.ts's
// backfillPlayerMatchKeys finishing) and for a list so long that a full
// read is the cheaper way.
export const INDEXED_MATCH_MAX_PLAYERS = 500;

export async function matchPlayersToFpids(
  ctx: QueryCtx,
  players: Array<{ name: string; position: string; teamAbbr?: string }>,
): Promise<Array<{ index: number; fpid: number }>> {
  const findFpid =
    players.length <= INDEXED_MATCH_MAX_PLAYERS && (await playerMatchKeysReady(ctx))
      ? (player: { name: string; position: string }, team: string | undefined) =>
          findFpidByIndex(ctx, player, team)
      : await fullScanMatcher(ctx);
  const matches = await Promise.all(
    players.map(async (player, index) => {
      let fpid: number | undefined;
      if (player.position === "DEF" || player.position === "DST") {
        fpid = player.teamAbbr
          ? DEF_TEAM_FPIDS[normalizeYahooTeamAbbr(player.teamAbbr)]
          : undefined;
      } else {
        fpid = await findFpid(
          player,
          player.teamAbbr ? normalizeYahooTeamAbbr(player.teamAbbr) : undefined,
        );
      }
      return fpid === undefined ? null : { index, fpid };
    }),
  );
  return matches.filter((m): m is { index: number; fpid: number } => m !== null);
}

// True once every players row carries its name keys - one indexed read for
// any row still missing them.
async function playerMatchKeysReady(ctx: QueryCtx): Promise<boolean> {
  const unkeyed = await ctx.db
    .query("players")
    .withIndex("by_yahoo_name_position", (q) => q.eq("yahooNameKey", undefined))
    .first();
  return unkeyed === null;
}

// One player, through the indexes - the same three steps, in the same
// order, as fullScanMatcher below:
// 1. Full name + position. On a collision the newest row wins, which is the
//    row the full read's map ended up holding (it reads in creation order).
// 2. With a team: createFallbackMatcher's same-name-on-that-team match (only
//    when exactly one), then its "a name we already have anywhere isn't a
//    nickname" stop, then its last name + position + team match (only when
//    exactly one).
async function findFpidByIndex(
  ctx: QueryCtx,
  player: { name: string; position: string },
  team: string | undefined,
): Promise<number | undefined> {
  const keys = playerMatchFields(player.name);
  // A Yahoo position outside ours (e.g. "WR,TE") just finds nothing, as it
  // did in the full read's map.
  const position = player.position as Doc<"players">["position"];
  const exact = await ctx.db
    .query("players")
    .withIndex("by_yahoo_name_position", (q) =>
      q.eq("yahooNameKey", keys.yahooNameKey).eq("position", position),
    )
    .order("desc")
    .first();
  if (exact) return exact.fpid;
  if (team === undefined) return undefined;

  const sameNameOnTeam = await ctx.db
    .query("players")
    .withIndex("by_match_name_team", (q) => q.eq("matchName", keys.matchName).eq("team", team))
    .take(2);
  if (sameNameOnTeam.length === 1) return sameNameOnTeam[0]!.fpid;
  if (sameNameOnTeam.length > 1) return undefined;

  const knownName = await ctx.db
    .query("players")
    .withIndex("by_match_name_team", (q) => q.eq("matchName", keys.matchName))
    .first();
  if (knownName) return undefined;

  const sameLastName = await ctx.db
    .query("players")
    .withIndex("by_match_last_name", (q) =>
      q.eq("matchLastName", keys.matchLastName).eq("position", position).eq("team", team),
    )
    .take(2);
  return sameLastName.length === 1 ? sameLastName[0]!.fpid : undefined;
}

// The pre-146 matcher: reads every players row once and matches in memory.
async function fullScanMatcher(
  ctx: QueryCtx,
): Promise<(player: { name: string; position: string }, team: string | undefined) => number | undefined> {
  const allPlayers: Doc<"players">[] = await ctx.db.query("players").collect();
  const byKey = new Map<string, number>();
  for (const player of allPlayers) {
    byKey.set(`${normalizeYahooPlayerName(player.name)}|${player.position}`, player.fpid);
  }
  const matchFallback = createFallbackMatcher(allPlayers);
  return (player, team) => {
    const fpid = byKey.get(`${normalizeYahooPlayerName(player.name)}|${player.position}`);
    if (fpid !== undefined || team === undefined) return fpid;
    return matchFallback(player.name, player.position, team);
  };
}

export const resolveFpidsByName = internalQuery({
  args: {
    players: v.array(
      v.object({
        name: v.string(),
        position: v.string(),
        teamAbbr: v.optional(v.string()),
        reserve: v.optional(v.boolean()),
      }),
    ),
  },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ fpid: number; position: string; index: number; reserve?: boolean }>> => {
    const matches = await matchPlayersToFpids(ctx, args.players);
    return matches.map((m) => {
      const player = args.players[m.index]!;
      return {
        fpid: m.fpid,
        position: player.position,
        index: m.index,
        ...(player.reserve ? { reserve: true } : {}),
      };
    });
  },
});

// "Name (POS, TEAM)" for each player in `players` that `resolved` (from
// resolveFpidsByName, which carries each match's input index) has no match
// for - the ones that would otherwise silently drop off rosters and the
// waiver board.
export function describeUnmatchedPlayers(
  players: Array<{ name: string; position: string; teamAbbr?: string }>,
  resolved: Array<{ index: number }>,
): string[] {
  const matched = new Set(resolved.map((r) => r.index));
  return players.flatMap((p, i) =>
    matched.has(i) ? [] : [`${p.name} (${p.position}${p.teamAbbr ? `, ${p.teamAbbr}` : ""})`],
  );
}

// resolveFpidsByName's matches -> players.recordPlatformPositions rows.
export function yahooPositionRows(
  resolved: Array<{ fpid: number; position: string }>,
): Array<{ fpid: number; position: Doc<"players">["position"] }> {
  return resolved.flatMap(({ fpid, position }) => {
    const recordable = recordablePosition(position);
    return recordable ? [{ fpid, position: recordable }] : [];
  });
}

// Keeper-history counterpart to resolveFpidsByName - preserves which
// player_key each resolved fpid came from, so fetchPreviousYahooSeasonPreview
// below can re-attach a draft pick's price to the right fpid, and
// convex/infinileague/season/teamRoster.ts's per-week Yahoo lineup /
// convex/infinidraft/yahoo/draftSync.ts's live poller can re-attach a
// slot/pick. teamAbbr is optional since not every caller's source data
// carries it, but fetchYahooPlayersByKeys below does fetch it now, so DST
// resolves here too, not just via the roster-sync/live-poller paths.
export const resolvePlayerKeysToFpids = internalQuery({
  args: {
    players: v.array(
      v.object({
        playerKey: v.string(),
        name: v.string(),
        position: v.string(),
        teamAbbr: v.optional(v.string()),
      }),
    ),
  },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ playerKey: string; fpid: number }>> => {
    const matches = await matchPlayersToFpids(ctx, args.players);
    return matches.map((m) => ({
      playerKey: args.players[m.index]!.playerKey,
      fpid: m.fpid,
    }));
  },
});

// Primary player-resolution path for convex/infinidraft/yahoo/draftSync.ts's
// live poller - a direct point lookup via schema.ts's players.by_yahoo_id
// index (populated from Sleeper's own player directory, see that field's
// schema comment) instead of the lossier name-match matchPlayersToFpids
// above uses. NOT confirmed live that Sleeper's yahoo_id numbering actually
// matches the numeric id Yahoo's own player_key encodes (see YAHOO.md) -
// callers should fall back to resolvePlayerKeysToFpids (name-match) for any
// playerId this misses, same as it already must for DST (no yahooId at
// all).
export const resolveFpidsByYahooId = internalQuery({
  args: { playerIds: v.array(v.number()) },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ playerId: number; fpid: number }>> => {
    const matches: Array<{ playerId: number; fpid: number }> = [];
    for (const playerId of args.playerIds) {
      const player = await ctx.db
        .query("players")
        .withIndex("by_yahoo_id", (q) => q.eq("yahooId", playerId))
        .unique();
      if (player) matches.push({ playerId, fpid: player.fpid });
    }
    return matches;
  },
});

// Exported for convex/infinidraft/yahoo/waivers.ts's reuse - same
// name+position(+team, for DEF/DST) extraction from a Yahoo player node,
// needed by anything that has to resolve a Yahoo player list to our own
// fpids (see resolveFpidsByName below). teamAbbr comes from
// editorial_team_abbr, present on every player node (not just DEF/DST) -
// field name from general knowledge of Yahoo's Fantasy API, not confirmed
// against a live response (see YAHOO.md).
// Yahoo slots that don't count against the roster limit - the same codes
// leagueSettingsMapping.ts leaves out of rosterSlots (IR, IR+) plus NA,
// which it doesn't map either. Read from each roster player's
// selected_position; not confirmed against a live roster response.
const YAHOO_RESERVE_SLOTS = new Set(["IR", "IR+", "NA"]);

type YahooRosterPlayer = { name: string; position: string; teamAbbr?: string; reserve?: boolean };

export function extractRosterPlayers(playerNodes: unknown[]): YahooRosterPlayer[] {
  return playerNodes
    .map((node) => {
      const fields = mergeYahooFields(node);
      const nameField = fields.name as { full?: string } | undefined;
      const fullName = nameField?.full;
      const position = fields.display_position;
      if (typeof fullName !== "string" || typeof position !== "string") {
        return null;
      }
      const teamAbbr =
        typeof fields.editorial_team_abbr === "string"
          ? fields.editorial_team_abbr
          : undefined;
      const slot = mergeYahooFields(fields.selected_position).position;
      const reserve = typeof slot === "string" && YAHOO_RESERVE_SLOTS.has(slot);
      return {
        name: fullName,
        position,
        ...(teamAbbr ? { teamAbbr } : {}),
        ...(reserve ? { reserve: true } : {}),
      };
    })
    .filter((p): p is YahooRosterPlayer => p !== null);
}

interface YahooTeamRoster {
  players: YahooRosterPlayer[];
  // Remaining FAAB dollars, when the response carried it.
  faabBalance: number | undefined;
  // Yahoo's waiver priority (1 = first), when the response carried it.
  waiverPriority: number | undefined;
}

// A team resource's remaining FAAB balance - field name not confirmed live
// (see YAHOO.md); waiver_budget_used is the older fallback this sync has
// always read.
function readFaabBalance(fields: Record<string, unknown>): number | undefined {
  const raw = fields.faab_balance ?? fields.waiver_budget_used;
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const balance = Number(raw);
  return Number.isFinite(balance) ? balance : undefined;
}

// A team resource's waiver priority - Yahoo's team metadata field
// waiver_priority, present for FAAB leagues too (Yahoo breaks FAAB ties
// with it). Name from Yahoo's Fantasy API docs, not confirmed against a
// live response (see YAHOO.md). Seeds InfiniFaab's own waiver order
// (convex/infinileague/auction/waiverOrder.ts).
function readWaiverPriority(fields: Record<string, unknown>): number | undefined {
  const raw = fields.waiver_priority;
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const priority = Number(raw);
  return Number.isInteger(priority) && priority > 0 ? priority : undefined;
}

// Every team's current roster (and FAAB balance, when the team resource
// carries it) in one request - `/league/{leagueKey}/teams/roster`, the
// teams collection with each team's roster subresource, from Yahoo's
// documented resource/collection chaining and NOT confirmed against a live
// response (see YAHOO.md). Keyed by team_key. Returns an empty map when no
// team came back with any players - an unexpected shape, which would
// otherwise read as every roster being empty and wipe them - so the caller
// falls back to per-team requests.
async function fetchYahooLeagueRosters(
  accessToken: string,
  leagueKey: string,
): Promise<Map<string, YahooTeamRoster>> {
  const json = await fetchYahooApi<unknown>(accessToken, `/league/${leagueKey}/teams/roster`);
  const rosters = new Map<string, YahooTeamRoster>();
  for (const teamNode of findNodesByKey(json, "team")) {
    const fields = mergeYahooFields(teamNode);
    if (typeof fields.team_key !== "string") continue;
    rosters.set(fields.team_key, {
      players: extractRosterPlayers(findNodesByKey(teamNode, "player")),
      faabBalance: readFaabBalance(fields),
      waiverPriority: readWaiverPriority(fields),
    });
  }
  if (![...rosters.values()].some((roster) => roster.players.length > 0)) {
    // Diagnostic for the unconfirmed shape - remove once checked against a
    // real response.
    console.error(
      "fetchYahooLeagueRosters: no team rosters found, raw response:",
      JSON.stringify(json),
    );
    return new Map();
  }
  return rosters;
}

// Pulls every mapped team's current roster + FAAB spend from the linked
// Yahoo league (see schema.ts's seasons.yahooLeagueKey and
// seasonTeams.yahooTeamKey) and replaces rosterPlayers/faabSpent for each -
// same shape/purpose as convex/sleeper/league.ts's syncLeagueRoster, sharing
// its replaceRosterForTeam write path (convex/rosterSync.ts).
export const syncYahooLeagueRoster = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<{ syncedTeams: number }> => {
    const { season, league } = await ctx.runQuery(
      internal.rosterSync.requireOwnedSeasonForSync,
      { seasonId: args.seasonId },
    );
    const { syncedTeams } = await runYahooRosterSync(ctx, season, league);
    return { syncedTeams };
  },
});

// syncYahooLeagueRoster's work, minus the owner check - infiniyoffs runs it for a league
// member's visit (see convex/infiniyoffs/refresh.ts).
export async function runYahooRosterSync(
  ctx: ActionCtx,
  season: Doc<"seasons">,
  league: Doc<"leagues">,
): Promise<{ syncedTeams: number; waiverReadings: WaiverReadings }> {
  if (!season.yahooLeagueKey) {
    throw new Error("This league isn't linked to a Yahoo league yet.");
  }
  const yahooLeagueKey = season.yahooLeagueKey;

  const teams: Doc<"seasonTeams">[] = await ctx.runQuery(
    internal.seasonTeams.listSeasonTeamsInternal,
    { seasonId: season._id },
  );

  let syncedTeams = 0;
  const unmatched: string[] = [];
  let waiverReadings: WaiverReadings = {};
  await withYahooToken(ctx, league.ownerId, async (accessToken) => {
    // withYahooToken may rerun this once after a forced token refresh.
    unmatched.length = 0;
    const [standingsByTeamKey, settings] = await Promise.all([
      fetchYahooStandingsForLeague(accessToken, yahooLeagueKey),
      fetchYahooLeagueSettings(accessToken, yahooLeagueKey),
    ]);

    // Re-read every sync, not just at connect time - same self-healing
    // rationale as convex/sleeper/league.ts's syncLeagueRoster. Doesn't
    // pass faabBudget (see mapYahooWaiverType's comment) - leaves
    // whatever the commissioner has set in Season Settings untouched.
    const waiverType = mapYahooWaiverType(settings.raw);
    // InfiniFaab's waiver settings check (lib/waiverSettingsCheck.ts).
    // maxTeamFaabLeft is filled in from the team balances below.
    waiverReadings = mapYahooWaiverReadings(settings.raw);
    let maxTeamFaabLeft: number | undefined;

    // Falls back to zeroed standings (rather than leaving them unset)
    // for any team fetchYahooStandingsForLeague didn't find a match
    // for, so a Yahoo-linked season's standings read as "no games yet"
    // instead of undefined/missing.
    await ctx.runMutation(internal.rosterSync.writeSeasonStandings, {
      seasonId: season._id,
      teams: teams.flatMap((team) => {
        if (!team.yahooTeamKey) return [];
        const standings = standingsByTeamKey.get(team.yahooTeamKey);
        return [
          {
            teamId: team._id,
            wins: standings?.wins ?? 0,
            losses: standings?.losses ?? 0,
            ties: standings?.ties ?? 0,
            pointsFor: standings?.pointsFor ?? 0,
            pointsAgainst: standings?.pointsAgainst ?? 0,
          },
        ];
      }),
    });
    await ctx.runMutation(internal.rosterSync.updateSeasonWaiverSettings, {
      seasonId: season._id,
      waiverType,
      logoUrl: settings.logoUrl ?? null,
    });

    // Every team's roster in one request rather than two per team (a
    // 12-team league was 26 back-to-back requests, the kind of burst
    // Yahoo throttles - see client.ts's fetchYahooApi). Unconfirmed
    // shape, so any team it doesn't cover falls back to its own requests,
    // as before.
    const leagueRosters = await fetchYahooLeagueRosters(accessToken, yahooLeagueKey).catch(
      (error: unknown) => {
        console.error("syncYahooLeagueRoster: league rosters fetch failed", error);
        return new Map<string, YahooTeamRoster>();
      },
    );

    for (const team of teams) {
      if (!team.yahooTeamKey) continue;

      let teamRoster = leagueRosters.get(team.yahooTeamKey);
      if (!teamRoster) {
        const rosterJson = await fetchYahooApi<unknown>(
          accessToken,
          `/team/${team.yahooTeamKey}/roster`,
        );
        const rosterTeamNode = findNodesByKey(rosterJson, "team")[0] ?? rosterJson;
        const rosterTeamFields = mergeYahooFields(rosterTeamNode);
        teamRoster = {
          players: extractRosterPlayers(findNodesByKey(rosterJson, "player")),
          faabBalance: readFaabBalance(rosterTeamFields),
          waiverPriority: readWaiverPriority(rosterTeamFields),
        };
      }
      const resolved: Array<{ fpid: number; position: string; index: number; reserve?: boolean }> =
        await ctx.runQuery(internal.infinidraft.yahoo.league.resolveFpidsByName, {
          players: teamRoster.players,
        });
      unmatched.push(...describeUnmatchedPlayers(teamRoster.players, resolved));
      const fpids = resolved.map((r) => r.fpid);
      await ctx.runMutation(internal.players.recordPlatformPositions, {
        platform: "yahoo",
        rows: yahooPositionRows(resolved),
      });

      // FAAB field name not confirmed live - see YAHOO.md. Best-effort:
      // a missing/unreachable field skips the faabSpent write rather
      // than failing the whole sync or storing 0. Only a FAAB league asks the team
      // resource itself when the roster response didn't carry it.
      let remainingBalance = teamRoster.faabBalance;
      if (remainingBalance === undefined && waiverType === "faab") {
        try {
          const teamJson = await fetchYahooApi<unknown>(
            accessToken,
            `/team/${team.yahooTeamKey}`,
          );
          const teamNode = findNodesByKey(teamJson, "team")[0] ?? teamJson;
          remainingBalance = readFaabBalance(mergeYahooFields(teamNode));
        } catch (error) {
          // Skip faabSpent, but say so - a wrong FAAB balance matters.
          console.warn(`syncYahooLeagueRoster: FAAB balance read failed for ${team.yahooTeamKey}`, error);
        }
      }
      // faab_balance is the team's current REMAINING FAAB dollars, not
      // amount spent (confirmed live: every team read "-100 FAAB left"
      // when this stored the raw balance straight into faabSpent).
      // Converting remaining -> spent against whatever budget baseline
      // getStandings/bids.ts will later subtract it back out of
      // (faabBudgetOverride ?? season.faabBudget ?? 0) makes the two
      // operations exact inverses regardless of that budget's actual
      // value - this doesn't need Yahoo's real configured budget at all,
      // just internal consistency with the read side. See YAHOO.md.
      const faabSpent =
        remainingBalance === undefined
          ? undefined
          : (team.faabBudgetOverride ?? season.faabBudget ?? 0) - remainingBalance;
      if (remainingBalance !== undefined) {
        maxTeamFaabLeft = Math.max(maxTeamFaabLeft ?? remainingBalance, remainingBalance);
      }

      const standings = standingsByTeamKey.get(team.yahooTeamKey);
      await ctx.runMutation(internal.rosterSync.replaceRosterForTeam, {
        seasonId: season._id,
        teamId: team._id as Id<"seasonTeams">,
        fpids,
        reserveFpids: resolved.filter((r) => r.reserve).map((r) => r.fpid),
        ...(faabSpent !== undefined ? { faabSpent } : {}),
        ...(teamRoster.waiverPriority !== undefined
          ? { waiverPosition: teamRoster.waiverPriority }
          : {}),
        ...(standings?.name ? { name: standings.name } : {}),
        ...(standings?.logoUrl ? { logoUrl: standings.logoUrl } : {}),
      });
      syncedTeams += 1;
    }
    if (maxTeamFaabLeft !== undefined) waiverReadings = { ...waiverReadings, maxTeamFaabLeft };
  });

  await ctx.runMutation(internal.infinidraft.yahoo.alerts.reportUnmatchedPlayers, {
    ownerId: league.ownerId,
    seasonId: season._id,
    source: "roster",
    players: unmatched,
  });

  // Fills in this league's rest-of-season board now if it doesn't have
  // one yet (a just-connected league), rather than at the next daily
  // cron - see rosVor.ts's ensureSeasonRosVor.
  await ctx.scheduler.runAfter(0, internal.rosVor.ensureSeasonRosVor, { seasonId: season._id });

  return { syncedTeams, waiverReadings };
}

interface YahooLeagueSettingsSummary {
  name: string;
  season: string;
  teamCount: number;
  // Community-documented field marking a league renewed from a prior
  // season, format "{prior_game_id}_{prior_league_id}" (e.g. "423_9034") -
  // unverified against a live response, see YAHOO.md. Absent for a
  // brand-new (first-year) league.
  renew: string | undefined;
  // Yahoo's own guillotine flag, sibling of name/season/num_teams/renew on
  // the same "league" node - confirmed live 2026-09-09 against a real Yahoo
  // Guillotine league ("1"/"0" string, not a boolean). NOT the same as
  // scoring_type, which stays "head" even for a guillotine league (that
  // field describes the underlying head-to-head-style points mechanic, not
  // the elimination format layered on top) - scoring_type was tried first
  // and confirmed wrong against this same live league before is_guillotine
  // was found. Unlike Sleeper, this is a real auto-detectable signal rather
  // than something the wizard has to ask for manually (see leagueType.ts,
  // previewYahooImport below).
  isGuillotine: boolean;
  // The commissioner-uploaded league logo (logo_url, a sibling of name/
  // season on the same "league" node) - Yahoo sends false rather than
  // omitting it when there's none, so only an http(s) string counts.
  logoUrl: string | undefined;
  // The full settings response, handed to mapYahooRosterPositions/
  // mapYahooScoringSettings, which each do their own deep search rather
  // than assume one exact nesting.
  raw: unknown;
}

// Exported for convex/infinidraft/yahoo/draftSync.ts's reuse - the live
// poller re-fetches this at draft-start and again once Yahoo confirms
// "postdraft" to catch a league's roster/scoring settings changing after
// this app's own season config was last synced (see draftSync.ts's
// resyncSeasonSettingsFromYahoo).
export async function fetchYahooLeagueSettings(
  accessToken: string,
  leagueKey: string,
): Promise<YahooLeagueSettingsSummary> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/settings`,
  );
  // Merge every node literally keyed "league" (not just the first) - Yahoo's
  // tree nests general league metadata (name/season/num_teams/renew) and the
  // settings sub-resource separately, and it's not confirmed which exact
  // depth each lands at. See YAHOO.md.
  const leagueFields = findNodesByKey(json, "league").reduce<
    Record<string, unknown>
  >((acc, node) => ({ ...acc, ...mergeYahooFields(node) }), {});
  return {
    name: typeof leagueFields.name === "string" ? leagueFields.name : "Unknown league",
    season:
      typeof leagueFields.season === "string"
        ? leagueFields.season
        : nflSeasonYear(Date.now()),
    teamCount: Number(leagueFields.num_teams) || 0,
    renew:
      typeof leagueFields.renew === "string" && leagueFields.renew
        ? leagueFields.renew
        : undefined,
    isGuillotine:
      leagueFields.is_guillotine === "1" ||
      leagueFields.is_guillotine === 1 ||
      leagueFields.is_guillotine === true,
    logoUrl:
      typeof leagueFields.logo_url === "string" && /^https?:\/\//.test(leagueFields.logo_url)
        ? leagueFields.logo_url
        : undefined,
    raw: json,
  };
}

// Bare `/league/{leagueKey}` (not `/settings`) so convex/infinidraft/yahoo/
// draftSync.ts's live poller can check this every tick without pulling the
// much larger settings/roster_positions/stat_categories payload each time.
// Confirmed (public Yahoo docs) values: "predraft", "postdraft" - the
// in-progress value's exact string is NOT confirmed; callers should treat
// anything other than "predraft" as "drafting has started" rather than
// check for a specific in-progress string, and only treat "postdraft" as
// complete (never inferred from absence of "predraft") - see YAHOO.md.
export async function fetchYahooDraftStatus(
  accessToken: string,
  leagueKey: string,
): Promise<string | undefined> {
  const json = await fetchYahooApi<unknown>(accessToken, `/league/${leagueKey}`);
  const leagueFields = findNodesByKey(json, "league").reduce<
    Record<string, unknown>
  >((acc, node) => ({ ...acc, ...mergeYahooFields(node) }), {});
  const draftStatus =
    typeof leagueFields.draft_status === "string" ? leagueFields.draft_status : undefined;
  if (draftStatus === undefined) {
    // Diagnostic for an unconfirmed shape - remove once checked against a
    // real response and this stops happening.
    console.error(
      "fetchYahooDraftStatus: draft_status not found, raw response:",
      JSON.stringify(json),
    );
  }
  return draftStatus;
}

export function priorLeagueKeyFromRenew(renew: string): string | undefined {
  const match = /^(\d+)_(\d+)$/.exec(renew);
  if (!match) return undefined;
  return `${match[1]}.l.${match[2]}`;
}

export interface YahooDraftPick {
  teamKey: string;
  playerKey: string;
  // Only present for auction drafts - absent (not zero) for a snake draft,
  // same "isAuction detected from whether any pick has a price" approach
  // convex/sleeper/league.ts's fetchPreviousSeasonPreview uses.
  cost: number | undefined;
  // pick/round: confirmed present on draft_result entries per Yahoo's
  // public API docs (not this app's own live testing yet - see YAHOO.md).
  // Unused by the historical/keeper-price importer below (which only needs
  // teamKey/playerKey/cost), added for convex/infinidraft/yahoo/draftSync.ts's
  // live poller, which needs pick for insertion ordering (same role
  // Sleeper's pick_no plays in applySleeperSyncTick) and round for
  // resolveTeamPositionInRound in snake/linear leagues. Whether round is
  // present/meaningful for auction-type leagues is unconfirmed - the live
  // poller must tolerate its absence there.
  pick: number | undefined;
  round: number | undefined;
}

// Sub-resource name ("draftresults", no underscore) is from general
// knowledge of the Yahoo Fantasy API, not a confirmed live response - see
// YAHOO.md. Exported for convex/infinidraft/yahoo/draftSync.ts's reuse -
// same endpoint, live poller just needs pick/round too (see YahooDraftPick).
// Whether this endpoint returns anything before a draft is fully complete
// (as opposed to only once "postdraft") is the single biggest unconfirmed
// assumption behind the whole live-sync feature - see YAHOO.md.
export async function fetchYahooDraftResults(
  accessToken: string,
  leagueKey: string,
): Promise<YahooDraftPick[]> {
  const json = await fetchYahooApi<unknown>(
    accessToken,
    `/league/${leagueKey}/draftresults`,
  );
  return findNodesByKey(json, "draft_result")
    .map((node) => mergeYahooFields(node))
    .map((fields) => ({
      teamKey: typeof fields.team_key === "string" ? fields.team_key : "",
      playerKey: typeof fields.player_key === "string" ? fields.player_key : "",
      cost:
        fields.cost !== undefined && fields.cost !== null
          ? Number(fields.cost)
          : undefined,
      pick:
        fields.pick !== undefined && fields.pick !== null
          ? Number(fields.pick)
          : undefined,
      round:
        fields.round !== undefined && fields.round !== null
          ? Number(fields.round)
          : undefined,
    }))
    .filter((pick) => pick.teamKey && pick.playerKey);
}

// Batched (Yahoo caps how many resources one request can return) player_key
// -> name/position/team lookup, needed because draftresults only gives ids,
// not names - draft picks are the one place this app needs player identity
// by key instead of by roster (see extractRosterPlayers above for the
// roster case, which gets names directly from the roster response).
// Exported for convex/infinidraft/yahoo/draftSync.ts's reuse as the live
// poller's DST fallback path (see resolvePlayerKeysToFpids's teamAbbr arg,
// added for exactly this - editorial_team_abbr is what lets a DEF/DST pick
// resolve via the team-abbreviation crosswalk instead of being dropped, the
// same fix already applied to the roster-sync path in extractRosterPlayers).
export async function fetchYahooPlayersByKeys(
  accessToken: string,
  playerKeys: string[],
): Promise<Map<string, { name: string; position: string; teamAbbr?: string }>> {
  const map = new Map<string, { name: string; position: string; teamAbbr?: string }>();
  const BATCH_SIZE = 25;
  for (let i = 0; i < playerKeys.length; i += BATCH_SIZE) {
    const batch = playerKeys.slice(i, i + BATCH_SIZE);
    if (batch.length === 0) continue;
    const json = await fetchYahooApi<unknown>(
      accessToken,
      `/players;player_keys=${batch.join(",")}`,
    );
    for (const node of findNodesByKey(json, "player")) {
      const fields = mergeYahooFields(node);
      const key = typeof fields.player_key === "string" ? fields.player_key : undefined;
      const nameField = fields.name as { full?: string } | undefined;
      const fullName = nameField?.full;
      const position = fields.display_position;
      const teamAbbr =
        typeof fields.editorial_team_abbr === "string"
          ? fields.editorial_team_abbr
          : undefined;
      if (key && typeof fullName === "string" && typeof position === "string") {
        map.set(key, { name: fullName, position, ...(teamAbbr ? { teamAbbr } : {}) });
      }
    }
  }
  return map;
}

export interface PreviousYahooSeasonTeamPreview {
  ownerId: string;
  teamName: string;
  // round is set for a snake draft (no prices), price for an auction.
  players: Array<{ fpid: number; price: number | undefined; round: number | undefined }>;
}

export interface PreviousYahooSeasonPreview {
  season: string;
  // Story 455: Yahoo's draft results only say auction (a cost on a pick)
  // or not, and Yahoo's non-auction draft is snake, so this is enough for
  // round-based keeper history (leagues.ts's importPreviousSeasonHistory).
  // Absent when the prior season has no draft results to tell from.
  draftType?: "auction" | "snake";
  teams: PreviousYahooSeasonTeamPreview[];
}

// Best-effort, same degrade-gracefully contract as convex/sleeper/league.ts's
// fetchPreviousSeasonPreview: a missing `renew` field, an unreachable prior
// league, or any failure anywhere in this chain (settings/teams/draft
// results/player lookup) just means "no price data" for the import wizard,
// never a failed import.
async function fetchPreviousYahooSeasonPreview(
  ctx: ActionCtx,
  accessToken: string,
  renew: string | undefined,
): Promise<PreviousYahooSeasonPreview | undefined> {
  if (!renew) return undefined;
  const priorLeagueKey = priorLeagueKeyFromRenew(renew);
  if (!priorLeagueKey) return undefined;
  try {
    const [priorSettings, priorTeams, draftPicks] = await Promise.all([
      fetchYahooLeagueSettings(accessToken, priorLeagueKey),
      fetchYahooTeamsForLeague(accessToken, priorLeagueKey),
      fetchYahooDraftResults(accessToken, priorLeagueKey),
    ]);

    const isAuction = draftPicks.some((pick) => pick.cost !== undefined);
    const playerKeys = [...new Set(draftPicks.map((pick) => pick.playerKey))];
    const playersByKey = await fetchYahooPlayersByKeys(accessToken, playerKeys);

    const playerList = [...playersByKey.entries()].map(([playerKey, info]) => ({
      playerKey,
      ...info,
    }));
    const resolved: Array<{ playerKey: string; fpid: number }> = await ctx.runQuery(
      internal.infinidraft.yahoo.league.resolvePlayerKeysToFpids,
      { players: playerList },
    );
    const fpidByPlayerKey = new Map(resolved.map((r) => [r.playerKey, r.fpid]));

    const picksByTeam = new Map<string, YahooDraftPick[]>();
    for (const pick of draftPicks) {
      const list = picksByTeam.get(pick.teamKey) ?? [];
      list.push(pick);
      picksByTeam.set(pick.teamKey, list);
    }

    const teams: PreviousYahooSeasonTeamPreview[] = priorTeams.map((team) => ({
      ownerId: team.teamKey,
      teamName: team.teamName,
      players: (picksByTeam.get(team.teamKey) ?? [])
        .map((pick) => {
          const fpid = fpidByPlayerKey.get(pick.playerKey);
          if (fpid === undefined) return null;
          return {
            fpid,
            price: isAuction ? pick.cost : undefined,
            round: isAuction ? undefined : pick.round,
          };
        })
        .filter(
          (p): p is { fpid: number; price: number | undefined; round: number | undefined } =>
            p !== null,
        ),
    }));

    return {
      season: priorSettings.season,
      ...(draftPicks.length > 0 ? { draftType: isAuction ? "auction" : "snake" } : {}),
      teams,
    };
  } catch {
    return undefined;
  }
}

export interface YahooImportPreview {
  name: string;
  season: string;
  teamCount: number;
  scoring: Scoring;
  teScoring: TeScoring;
  sixPointPassTds: boolean;
  // Detected from Yahoo's own is_guillotine flag (see
  // YahooLeagueSettingsSummary.isGuillotine) - "guillotine" if Yahoo reports
  // it, "redraft" otherwise. Still user-editable on the review step before
  // creating, same as every other detected field here.
  leagueType: LeagueType;
  rosterSlots: MappedRosterSlots["rosterSlots"];
  flexPositions: MappedRosterSlots["flexPositions"];
  superflexPositions: MappedRosterSlots["superflexPositions"];
  droppedSlots: string[];
  teams: YahooTeamRow[];
  previousSeason: PreviousYahooSeasonPreview | undefined;
}

// Powers the "Import from Yahoo" league-creation wizard: one round trip
// that returns everything needed to pre-fill SettingsForm, the team/self-
// mapping step, and (if this league renews from a prior season) enough
// data to seed keeper price history - mirrors convex/sleeper/league.ts's
// previewSleeperImport. Requires the caller to already have a connected
// Yahoo account (see convex/infinidraft/yahoo/oauth.ts) - the wizard checks
// getConnectionStatus and prompts to connect first if not.
export const previewYahooImport = action({
  args: { leagueKey: v.string() },
  handler: async (ctx, args): Promise<YahooImportPreview> => {
    const userId: Id<"users"> = await ctx.runQuery(
      internal.infinidraft.yahoo.oauth.requireSignedInUserId,
      {},
    );
    return await withYahooToken(ctx, userId, async (accessToken) => {
      const settings = await fetchYahooLeagueSettings(accessToken, args.leagueKey);
      const mappedRoster = mapYahooRosterPositions(settings.raw);
      const scoring = mapYahooScoringSettings(settings.raw);
      const teScoring = mapYahooTeScoring(settings.raw);
      const sixPointPassTds = mapYahooSixPointPassTds(settings.raw);
      const leagueType: LeagueType = settings.isGuillotine
        ? "guillotine"
        : "redraft";
      const teams = await fetchYahooTeamsForLeague(accessToken, args.leagueKey);
      const previousSeason = await fetchPreviousYahooSeasonPreview(
        ctx,
        accessToken,
        settings.renew,
      );

      return {
        name: settings.name,
        season: settings.season,
        teamCount: settings.teamCount || teams.length,
        scoring,
        teScoring,
        sixPointPassTds,
        leagueType,
        rosterSlots: mappedRoster.rosterSlots,
        flexPositions: mappedRoster.flexPositions,
        superflexPositions: mappedRoster.superflexPositions,
        droppedSlots: mappedRoster.droppedSlots,
        teams,
        previousSeason,
      };
    });
  },
});
