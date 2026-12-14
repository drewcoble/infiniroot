import { v } from "convex/values";
import { internalAction, internalQuery } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { fetchYahooApi, findNodesByKey, mergeYahooFields } from "./client";
import { withYahooToken } from "./oauth";
import { describeUnmatchedPlayers, extractRosterPlayers, yahooPositionRows } from "./league";

/**
 * Yahoo's own API can filter its players resource directly to the current
 * waiver pool (`;status=W`) - unlike Sleeper, no drop-time/settings
 * derivation needed here, see AUCTION_PLAN's "Waiver-eligibility data"
 * section. Just a periodic poll: whatever's returned right now IS the
 * eligible set, so this is a plain replace-all-on-sync with no computed
 * clearsAt (see schema.ts's waiverPlayers.clearsAt comment).
 *
 * Yahoo returns players 25 at a time (its maximum `count`), so the sync
 * walks `;start=` forward until a short or empty page. Anything it can't
 * match to one of our players is reported as an alert (see alerts.ts)
 * instead of silently dropping off the board.
 */
export const WAIVER_PAGE_SIZE = 25;
// 120 pages = 3,000 waiver players. Right after the draft every undrafted
// player is on Yahoo waivers (story 120) - well over 1,000 in a normal
// league, so the old 40-page cap failed the first post-draft sync. Hitting
// this one means something's wrong (Yahoo ignoring `start`), so the sync
// fails rather than replacing the pool with a truncated one. The walk
// stops at the first short page, so a normal in-season pool still costs a
// few pages.
export const WAIVER_MAX_PAGES = 120;
const POSITION_WRITE_CHUNK = 200;

export function waiverPagePath(yahooLeagueKey: string, start: number): string {
  return `/league/${yahooLeagueKey}/players;status=W;start=${start};count=${WAIVER_PAGE_SIZE}`;
}

// Every player node on Yahoo's waiver list, across all pages. `fetchPage`
// takes the `start` offset and returns that page's raw JSON. Stops on a short
// page, an empty page, or a page with nothing new (a server that ignores
// `start` would otherwise loop on page one).
export async function fetchAllWaiverPlayerNodes(
  fetchPage: (start: number) => Promise<unknown>,
): Promise<unknown[]> {
  const seen = new Set<string>();
  const all: unknown[] = [];
  for (let page = 0; page < WAIVER_MAX_PAGES; page++) {
    const nodes = findNodesByKey(await fetchPage(page * WAIVER_PAGE_SIZE), "player");
    let added = 0;
    for (const node of nodes) {
      const key = mergeYahooFields(node).player_key;
      if (typeof key === "string") {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      all.push(node);
      added += 1;
    }
    if (nodes.length < WAIVER_PAGE_SIZE || added === 0) return all;
  }
  throw new Error(
    `Yahoo waiver list still returning players after ${WAIVER_MAX_PAGES} pages - not replacing the pool with a partial list.`,
  );
}

// No auth check - only ever called from our own cron-triggered orchestrator
// (convex/infinileague/auction/waiverSync.ts), never exposed publicly.
export const getSeasonAndOwnerForWaiverSync = internalQuery({
  args: { seasonId: v.id("seasons") },
  handler: async (
    ctx,
    args,
  ): Promise<{ season: Doc<"seasons">; league: Doc<"leagues"> } | null> => {
    const season = await ctx.db.get(args.seasonId);
    if (!season) return null;
    const league = await ctx.db.get(season.leagueId);
    if (!league) return null;
    return { season, league };
  },
});

export const syncYahooWaiverPlayers = internalAction({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<{ upserted: number }> => {
    const result = await ctx.runQuery(
      internal.infinidraft.yahoo.waivers.getSeasonAndOwnerForWaiverSync,
      { seasonId: args.seasonId },
    );
    if (!result || !result.season.yahooLeagueKey) {
      return { upserted: 0 };
    }
    const { season, league } = result;

    let unmatched: string[] = [];
    const rows = await withYahooToken(ctx, league.ownerId, async (accessToken) => {
      const nodes = await fetchAllWaiverPlayerNodes((start) =>
        fetchYahooApi<unknown>(accessToken, waiverPagePath(season.yahooLeagueKey!, start)),
      );
      const waiverPlayers = extractRosterPlayers(nodes);
      const resolved: Array<{ fpid: number; position: string; index: number }> =
        await ctx.runQuery(internal.infinidraft.yahoo.league.resolveFpidsByName, {
          players: waiverPlayers,
        });
      unmatched = describeUnmatchedPlayers(waiverPlayers, resolved);
      // Chunked so a big pool stays well inside one mutation's read/write limits.
      const positionRows = yahooPositionRows(resolved);
      for (let i = 0; i < positionRows.length; i += POSITION_WRITE_CHUNK) {
        await ctx.runMutation(internal.players.recordPlatformPositions, {
          platform: "yahoo",
          rows: positionRows.slice(i, i + POSITION_WRITE_CHUNK),
        });
      }
      return [...new Set(resolved.map(({ fpid }) => fpid))].map((fpid) => ({ fpid }));
    });

    await ctx.runMutation(internal.infinidraft.yahoo.alerts.reportUnmatchedPlayers, {
      ownerId: league.ownerId,
      seasonId: args.seasonId,
      source: "waivers",
      players: unmatched,
    });
    await ctx.runMutation(
      internal.infinileague.auction.waiverPlayersData.replaceWaiverPlayersForSeason,
      { seasonId: args.seasonId, rows },
    );
    return { upserted: rows.length };
  },
});
