import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner } from "../../lib/access";
import { requireAppBaseUrl } from "./client";

/**
 * Yahoo connection alerts (schema.ts's yahooAlerts): things the commissioner
 * has to act on that a sync can't fix by retrying - a dead refresh token, and
 * Yahoo players we couldn't match to one of ours. Shown through
 * listYahooAlerts until dismissed or resolved; a dead token also emails the
 * commissioner a reconnect link, once per failure.
 */

// Most players listed on one alert - the rest are counted in the message.
const MAX_LISTED_PLAYERS = 50;
// Open alerts one owner can have is tiny (a token, plus a couple per season);
// this just bounds the read.
const MAX_OPEN_ALERTS = 100;

type AlertKind = Doc<"yahooAlerts">["kind"];

async function openAlertsForOwner(
  ctx: Pick<QueryCtx, "db">,
  ownerId: Id<"users">,
): Promise<Doc<"yahooAlerts">[]> {
  return await ctx.db
    .query("yahooAlerts")
    .withIndex("by_owner_open", (q) =>
      q.eq("ownerId", ownerId).eq("dismissedAt", undefined).eq("resolvedAt", undefined),
    )
    .take(MAX_OPEN_ALERTS);
}

function sameAlert(
  row: Doc<"yahooAlerts">,
  key: { kind: AlertKind; seasonId?: Id<"seasons">; source?: string },
): boolean {
  return row.kind === key.kind && row.seasonId === key.seasonId && row.source === key.source;
}

// Opens the alert, or refreshes the already-open one with the same
// (kind, season, source). `created` is false for a refresh, so callers only
// notify the first time; `alertId` names the open alert either way.
export const raiseAlert = internalMutation({
  args: {
    ownerId: v.id("users"),
    kind: v.union(v.literal("token_failed"), v.literal("unmatched_players")),
    seasonId: v.optional(v.id("seasons")),
    source: v.optional(v.string()),
    message: v.string(),
    link: v.optional(v.string()),
    players: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<{ created: boolean; alertId: Id<"yahooAlerts"> }> => {
    const now = Date.now();
    const existing = (await openAlertsForOwner(ctx, args.ownerId)).find((row) =>
      sameAlert(row, args),
    );
    if (existing) {
      await ctx.db.patch(existing._id, {
        message: args.message,
        link: args.link,
        players: args.players,
        updatedAt: now,
      });
      return { created: false, alertId: existing._id };
    }
    const alertId = await ctx.db.insert("yahooAlerts", { ...args, createdAt: now, updatedAt: now });
    return { created: true, alertId };
  },
});

// Marks the matching open alerts fixed (a clean sync, a successful reconnect).
export async function resolveAlerts(
  ctx: Pick<MutationCtx, "db">,
  ownerId: Id<"users">,
  key: { kind: AlertKind; seasonId?: Id<"seasons">; source?: string },
): Promise<void> {
  const now = Date.now();
  for (const row of await openAlertsForOwner(ctx, ownerId)) {
    if (sameAlert(row, key)) await ctx.db.patch(row._id, { resolvedAt: now });
  }
}

// Called after every roster/waiver sync with the players that couldn't be
// matched (empty = all matched, which closes the alert).
export const reportUnmatchedPlayers = internalMutation({
  args: {
    ownerId: v.id("users"),
    seasonId: v.id("seasons"),
    source: v.string(),
    players: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<void> => {
    const key = { kind: "unmatched_players" as const, seasonId: args.seasonId, source: args.source };
    const unique = [...new Set(args.players)];
    if (unique.length === 0) {
      await resolveAlerts(ctx, args.ownerId, key);
      return;
    }
    console.warn(
      `Yahoo ${args.source} sync: ${unique.length} player(s) not matched for season ${args.seasonId}: ${unique.slice(0, MAX_LISTED_PLAYERS).join("; ")}`,
    );
    const noun = unique.length === 1 ? "player" : "players";
    await ctx.runMutation(internal.infinidraft.yahoo.alerts.raiseAlert, {
      ownerId: args.ownerId,
      ...key,
      message: `${unique.length} Yahoo ${noun} couldn't be matched and won't show up in InfiniFaab.`,
      players: unique.slice(0, MAX_LISTED_PLAYERS),
    });
  },
});

export interface YahooAlertRow {
  id: Id<"yahooAlerts">;
  kind: AlertKind;
  message: string;
  link?: string;
  players?: string[];
  createdAt: number;
}

// Commissioner-only: open alerts for this season, plus the commissioner's
// season-less ones (a dead Yahoo token affects every season they run).
export const listYahooAlerts = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<YahooAlertRow[]> => {
    const { league } = await requireSeasonOwner(ctx, args.seasonId);
    const rows = await openAlertsForOwner(ctx, league.ownerId);
    return rows
      .filter((row) => row.seasonId === undefined || row.seasonId === args.seasonId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => ({
        id: row._id,
        kind: row.kind,
        message: row.message,
        ...(row.link ? { link: row.link } : {}),
        ...(row.players ? { players: row.players } : {}),
        createdAt: row.createdAt,
      }));
  },
});

export const dismissYahooAlert = mutation({
  args: { seasonId: v.id("seasons"), alertId: v.id("yahooAlerts") },
  handler: async (ctx, args): Promise<void> => {
    const { league } = await requireSeasonOwner(ctx, args.seasonId);
    const row = await ctx.db.get(args.alertId);
    if (!row || row.ownerId !== league.ownerId) throw new Error("Alert not found.");
    if (row.dismissedAt === undefined) await ctx.db.patch(row._id, { dismissedAt: Date.now() });
  },
});

export const getUserEmail = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<string | null> => {
    const user = await ctx.db.get(args.userId);
    return user?.email ?? null;
  },
});

function reconnectLink(): string | undefined {
  try {
    return `${requireAppBaseUrl("infinifaab")}/?yahooReconnect=1`;
  } catch {
    return undefined;
  }
}

// The commissioner's Yahoo refresh token is dead (revoked, expired, password
// reset). Opens the alert and, the first time, emails them the reconnect link
// - never throws, so it can't mask the sync error that triggered it. The email
// goes through internal.email.send (story 513), which skips an address on the
// do-not-send list and logs why; the alert's id as the idempotency key keeps
// it to one email per failure.
export const notifyTokenFailure = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<void> => {
    try {
      const link = reconnectLink();
      const { created, alertId } = await ctx.runMutation(internal.infinidraft.yahoo.alerts.raiseAlert, {
        ownerId: args.userId,
        kind: "token_failed",
        message:
          "Your Yahoo connection stopped working. Reconnect Yahoo so syncs and auction closes keep running.",
        ...(link ? { link } : {}),
      });
      if (!created) return;
      const email = await ctx.runQuery(internal.infinidraft.yahoo.alerts.getUserEmail, {
        userId: args.userId,
      });
      if (!email) return;
      await ctx.scheduler.runAfter(0, internal.email.send, {
        to: email,
        app: "infinifaab",
        message: { template: "yahooReconnect", data: { link: link ?? null } },
        idempotencyKey: `yahooReconnect:${alertId}`,
      });
    } catch (error) {
      console.error("notifyTokenFailure failed", error);
    }
  },
});

// Every owner of an auction-enabled Yahoo season, once each. Bounded: a
// handful of auction leagues, not every user.
export const listYahooAuctionOwners = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users">[]> => {
    const settingsRows = await ctx.db
      .query("faAuctionSettings")
      .take(MAX_OPEN_ALERTS);
    const owners = new Set<Id<"users">>();
    for (const settings of settingsRows) {
      if (!settings.enabled) continue;
      const season = await ctx.db.get(settings.seasonId);
      if (!season?.yahooLeagueKey) continue;
      const league = await ctx.db.get(season.leagueId);
      if (league) owners.add(league.ownerId);
    }
    return [...owners];
  },
});

// Hourly cron: exercises each commissioner's Yahoo token (withYahooToken
// refreshes it when it's near expiry and raises the alert if Yahoo refuses),
// so a dead token is caught between syncs rather than at the next close.
export const watchYahooTokens = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const owners = await ctx.runQuery(internal.infinidraft.yahoo.alerts.listYahooAuctionOwners, {});
    for (const userId of owners) {
      try {
        await ctx.runAction(internal.infinidraft.yahoo.oauth.checkYahooToken, { userId });
      } catch (error) {
        console.error(`Yahoo token check failed for ${userId}:`, error);
      }
    }
  },
});
