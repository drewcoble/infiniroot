import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  query,
  ActionCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import { Id } from "../../_generated/dataModel";
import { resolveAlerts } from "./alerts";
import {
  buildYahooAuthorizeUrl,
  refreshYahooTokens,
  type YahooOAuthApp,
} from "./client";

const yahooOAuthAppValidator = v.union(
  v.literal("infinidraft"),
  v.literal("infinileague"),
  v.literal("infinifaab"),
  v.literal("infiniyoffs"),
);

// A stored state row older than this is treated as invalid (abandoned OAuth
// attempt, or someone replaying a stale URL) - consumeOAuthState deletes it
// either way rather than letting it accumulate.
const STATE_MAX_AGE_MS = 10 * 60 * 1000;

// Refresh proactively this far ahead of expiresAt rather than waiting for a
// 401 mid-request - Yahoo access tokens are short-lived (~1hr).
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export const requireSignedInUserId = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users">> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("You must be signed in.");
    }
    return userId;
  },
});

export const createOAuthState = internalMutation({
  args: {
    state: v.string(),
    userId: v.id("users"),
    seasonId: v.optional(v.id("seasons")),
    app: v.optional(yahooOAuthAppValidator),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("yahooOAuthState", { ...args, createdAt: Date.now() });
  },
});

// Looks up and deletes a state row - one-time use, whether or not it turns
// out valid. Returns null for a missing or stale row so the HTTP callback
// (convex/http.ts) can redirect to an error state instead of throwing.
export const consumeOAuthState = internalMutation({
  args: { state: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { userId: Id<"users">; seasonId: Id<"seasons"> | undefined; app: YahooOAuthApp }
    | null
  > => {
    const row = await ctx.db
      .query("yahooOAuthState")
      .withIndex("by_state", (q) => q.eq("state", args.state))
      .first();
    if (!row) return null;
    await ctx.db.delete(row._id);
    if (Date.now() - row.createdAt > STATE_MAX_AGE_MS) return null;
    return { userId: row.userId, seasonId: row.seasonId, app: row.app ?? "infinidraft" };
  },
});

export const getStoredToken = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("yahooOAuthTokens")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
  },
});

export const saveTokens = internalMutation({
  args: {
    userId: v.id("users"),
    accessToken: v.string(),
    refreshToken: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("yahooOAuthTokens")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    const updatedAt = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, { ...args, updatedAt });
    } else {
      await ctx.db.insert("yahooOAuthTokens", { ...args, updatedAt });
    }
    // A working token (reconnect, or a refresh that went through) closes the
    // "reconnect Yahoo" alert.
    await resolveAlerts(ctx, args.userId, { kind: "token_failed" });
    // A connect or reconnect (no token on file before - a dead one is
    // deleted): InfiniFaab syncs this owner's auction leagues right away
    // rather than at the next scheduled run. A plain refresh doesn't.
    if (!existing) {
      await ctx.scheduler.runAfter(
        0,
        internal.infinileague.auction.platformSync.syncOwnerAuctionSeasons,
        { userId: args.userId },
      );
    }
  },
});

// Drops a token Yahoo has revoked (password reset, app access removed) so
// getConnectionStatus reads disconnected and the UI offers Connect again.
export const deleteStoredToken = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("yahooOAuthTokens")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (existing) await ctx.db.delete(existing._id);
  },
});

// Whether the signed-in user has a connected Yahoo account - drives the
// Season Settings UI's "Connect Yahoo Account" vs. league-picker state.
export const getConnectionStatus = query({
  args: {},
  handler: async (ctx): Promise<{ connected: boolean }> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return { connected: false };
    const token = await ctx.db
      .query("yahooOAuthTokens")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return { connected: !!token };
  },
});

// Kicks off the OAuth round trip - generates a one-time state, stashes it
// (which app to return to, and optionally which league's Settings page),
// and returns the Yahoo authorize URL for the frontend to redirect the
// browser to.
export const startYahooAuth = action({
  args: {
    seasonId: v.optional(v.id("seasons")),
    app: v.optional(yahooOAuthAppValidator),
  },
  handler: async (ctx, args): Promise<{ authorizeUrl: string }> => {
    const userId: Id<"users"> = await ctx.runQuery(
      internal.infinidraft.yahoo.oauth.requireSignedInUserId,
      {},
    );
    const state = crypto.randomUUID();
    await ctx.runMutation(internal.infinidraft.yahoo.oauth.createOAuthState, {
      state,
      userId,
      app: args.app ?? "infinidraft",
      ...(args.seasonId ? { seasonId: args.seasonId } : {}),
    });
    return { authorizeUrl: buildYahooAuthorizeUrl(state) };
  },
});

// Loads this user's stored Yahoo token, refreshing it first if it's within
// REFRESH_MARGIN_MS of expiring, then calls `fn` with a valid access token.
// Every Yahoo API call in convex/infinidraft/yahoo/league.ts goes through this so token
// expiry is handled in exactly one place.
export async function withYahooToken<T>(
  ctx: ActionCtx,
  userId: Id<"users">,
  fn: (accessToken: string) => Promise<T>,
): Promise<T> {
  const stored = await ctx.runQuery(internal.infinidraft.yahoo.oauth.getStoredToken, {
    userId,
  });
  if (!stored) {
    throw new Error(
      "Yahoo account not connected - connect your Yahoo account and try again.",
    );
  }

  if (stored.expiresAt - Date.now() < REFRESH_MARGIN_MS) {
    return await fn(await refreshStoredToken(ctx, userId, stored.refreshToken));
  }

  try {
    return await fn(stored.accessToken);
  } catch (error) {
    // A password reset revokes the access token too, before it expires - so a
    // 401 on an unexpired token gets one forced refresh (which clears the token
    // and asks for a reconnect if the refresh token is dead as well) and a retry.
    if (!(error instanceof Error) || !error.message.startsWith("Yahoo API request failed: 401")) {
      throw error;
    }
    return await fn(await refreshStoredToken(ctx, userId, stored.refreshToken));
  }
}

// Hourly watch (alerts.ts's watchYahooTokens): a no-op call through
// withYahooToken, which refreshes the token if it's near expiry and raises the
// reconnect alert if Yahoo refuses. A user with no token row is skipped - the
// alert from when it was dropped is still open.
export const checkYahooToken = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<void> => {
    const stored = await ctx.runQuery(internal.infinidraft.yahoo.oauth.getStoredToken, {
      userId: args.userId,
    });
    if (!stored) return;
    await withYahooToken(ctx, args.userId, async () => undefined);
  },
});

async function refreshStoredToken(
  ctx: ActionCtx,
  userId: Id<"users">,
  refreshToken: string,
): Promise<string> {
  let refreshed;
  try {
    refreshed = await refreshYahooTokens(refreshToken);
  } catch (error) {
    // Yahoo revokes every refresh token on a password reset - retrying
    // can't recover, so clear it and send the user back through Connect.
    if (
      error instanceof Error &&
      /invalid_grant|invalid.?refresh|token request failed: 40[01]/i.test(error.message)
    ) {
      await ctx.runMutation(internal.infinidraft.yahoo.oauth.deleteStoredToken, { userId });
      console.error(`Yahoo refresh token rejected for user ${userId}: ${error.message}`);
      await ctx.runAction(internal.infinidraft.yahoo.alerts.notifyTokenFailure, { userId });
      // eslint-disable-next-line preserve-caught-error -- the apps' lib target predates Error `cause`
      throw new Error(
        "Your Yahoo connection expired - reconnect your Yahoo account and try again.",
      );
    }
    throw error;
  }
  await ctx.runMutation(internal.infinidraft.yahoo.oauth.saveTokens, {
    userId,
    accessToken: refreshed.access_token,
    // Yahoo may not always return a fresh refresh_token on refresh -
    // fall back to the one already on file when it doesn't.
    refreshToken: refreshed.refresh_token || refreshToken,
    expiresAt: Date.now() + refreshed.expires_in * 1000,
  });
  return refreshed.access_token;
}
