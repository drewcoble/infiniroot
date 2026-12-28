import { processEnv } from "../../lib/env";

/**
 * Yahoo Fantasy Sports API (https://developer.yahoo.com/fantasysports/guide/).
 * Unlike Sleeper, every call needs an OAuth 2.0 access token scoped to a
 * signed-in Yahoo account that's actually a member of the league being
 * queried - see YAHOO.md at the project root for the app-registration steps
 * (Client ID/Secret, redirect URI) this depends on, and for which pieces of
 * this file are still unverified against a real live response.
 */
const AUTHORIZE_URL = "https://api.login.yahoo.com/oauth2/request_auth";
const TOKEN_URL = "https://api.login.yahoo.com/oauth2/get_token";
export const YAHOO_API_BASE_URL = "https://fantasysports.yahooapis.com/fantasy/v2";

export function requireYahooEnv() {
  const clientId = processEnv?.YAHOO_CLIENT_ID?.trim();
  const clientSecret = processEnv?.YAHOO_CLIENT_SECRET?.trim();
  const redirectUri = processEnv?.YAHOO_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error(
      "YAHOO_CLIENT_ID / YAHOO_CLIENT_SECRET / YAHOO_REDIRECT_URI are not " +
        "fully set - see YAHOO.md at the project root for setup steps.",
    );
  }
  return { clientId, clientSecret, redirectUri };
}

// Every frontend app shares this one Convex deployment (and the same
// Yahoo app registration), but each needs the OAuth round trip to land back
// on its own origin - see startYahooAuth/consumeOAuthState in ./oauth.ts for
// where this discriminator is stashed across the redirect.
export type YahooOAuthApp = "infinidraft" | "infinileague" | "infinifaab" | "infiniyoffs";

const APP_BASE_URL_ENV_VAR: Record<YahooOAuthApp, string> = {
  infinidraft: "APP_BASE_URL",
  infinileague: "APP_BASE_URL_INFINILEAGUE",
  infinifaab: "APP_BASE_URL_INFINIFAAB",
  infiniyoffs: "APP_BASE_URL_INFINIYOFFS",
};

// Where the /yahoo/callback HTTP route (convex/http.ts) sends the browser
// back to once the OAuth round trip is done - the originating frontend's own
// origin, which is NOT the same as this Convex deployment's .convex.site
// domain. See YAHOO.md for what to set this to in each environment.
export function requireAppBaseUrl(app: YahooOAuthApp): string {
  const envVar = APP_BASE_URL_ENV_VAR[app];
  const value = processEnv?.[envVar]?.trim();
  if (!value) {
    throw new Error(
      `${envVar} is not set - see YAHOO.md at the project root.`,
    );
  }
  return value.replace(/\/$/, "");
}

export function buildYahooAuthorizeUrl(state: string): string {
  const { clientId, redirectUri } = requireYahooEnv();
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  url.searchParams.set("language", "en-us");
  return url.toString();
}

export interface YahooTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
}

async function requestYahooTokens(
  body: Record<string, string>,
): Promise<YahooTokenResponse> {
  const { clientId, clientSecret } = requireYahooEnv();
  const response = await fetchWithRetry("token", () =>
    fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      // Yahoo's token endpoint authenticates the app via HTTP Basic auth
      // (client_id:client_secret), not a body param - per general knowledge
      // of the OAuth2 spec Yahoo follows here. Verify against a real
      // exchange - see YAHOO.md.
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    },
    body: new URLSearchParams(body).toString(),
    }),
  );
  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");
    throw new Error(
      `Yahoo token request failed: ${response.status} ${response.statusText}` +
        (responseBody ? ` - ${responseBody}` : ""),
    );
  }
  return await response.json();
}

export async function exchangeYahooCode(
  code: string,
): Promise<YahooTokenResponse> {
  const { redirectUri } = requireYahooEnv();
  return await requestYahooTokens({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
}

export async function refreshYahooTokens(
  refreshToken: string,
): Promise<YahooTokenResponse> {
  const { redirectUri } = requireYahooEnv();
  return await requestYahooTokens({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    redirect_uri: redirectUri,
  });
}

// Authenticated GET against the Fantasy Sports API, requesting JSON (Yahoo
// defaults to XML). Yahoo's JSON is a direct translation of its XML shape -
// notoriously full of numeric-string-keyed pseudo-arrays (e.g.
// `{"0": {...}, "1": {...}, "count": 2}` instead of a plain array) - callers
// in convex/infinidraft/yahoo/league.ts parse defensively and are flagged as unverified
// until checked against a real response. See YAHOO.md.
export async function fetchYahooApi<T>(
  accessToken: string,
  path: string,
  retry?: YahooRetryOptions,
): Promise<T> {
  const separator = path.includes("?") ? "&" : "?";
  const response = await fetchWithRetry(
    path,
    () =>
      fetch(`${YAHOO_API_BASE_URL}${path}${separator}format=json`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
    retry,
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Yahoo API request failed: ${response.status} ${response.statusText}` +
        (body ? ` - ${body}` : ""),
    );
  }
  return await response.json();
}

export interface YahooRetryOptions {
  maxAttempts?: number;
  // Injectable so tests don't wait out real backoff.
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 4;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_CAP_MS = 15_000;

// Throttling (429, or Yahoo's HTTP 999) and server-side hiccups (5xx) usually
// clear within seconds. 4xx other than 429 never will, so those return at once.
export function isRetryableYahooStatus(status: number): boolean {
  return status === 429 || status === 999 || (status >= 500 && status <= 599);
}

function retryDelayMs(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter === null ? NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, BACKOFF_CAP_MS);
  }
  return Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_CAP_MS);
}

// Runs `send`, retrying throttling and 5xx responses with exponential
// backoff (honouring Retry-After) and logging every retry and the final
// failure. The last response is returned as-is when attempts run out, so the
// caller's usual `!response.ok` error path reports the real status.
//
// Yahoo answers a caller it's throttling or blocking with HTTP 999 - outside
// the 200-599 range a Response can hold, so the runtime's fetch throws a
// RangeError instead of returning one (it surfaced in the app as "Failed to
// construct 'Response'"). That's treated as a 999 here. Network-level
// TypeErrors are retried the same way; anything else is rethrown.
export async function fetchWithRetry(
  label: string,
  send: () => Promise<Response>,
  options: YahooRetryOptions = {},
): Promise<Response> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    let response: Response | undefined;
    let failure: string;
    let retryAfter: string | null = null;
    try {
      response = await send();
      if (!isRetryableYahooStatus(response.status)) return response;
      failure = `HTTP ${response.status}`;
      retryAfter = response.headers.get("retry-after");
    } catch (error) {
      if (error instanceof RangeError) failure = "HTTP 999 (Yahoo throttling)";
      else if (error instanceof TypeError) failure = `network error: ${error.message}`;
      else throw error;
    }
    if (attempt >= maxAttempts) {
      console.error(`Yahoo ${label}: ${failure}, giving up after ${attempt} attempts`);
      if (response !== undefined) return response;
      throw new YahooUnavailableError(
        `Yahoo is temporarily refusing requests (${failure}) - try again in a few minutes.`,
      );
    }
    const delay = retryDelayMs(attempt, retryAfter);
    console.warn(`Yahoo ${label}: ${failure}, retrying in ${delay}ms (attempt ${attempt}/${maxAttempts})`);
    await sleep(delay);
  }
}

// Yahoo never answered with a usable response (throttled or unreachable)
// across every retry - distinct from an HTTP error status.
export class YahooUnavailableError extends Error {}

/**
 * Yahoo's `?format=json` output is a direct translation of its XML schema -
 * NOT verified against a live response (see YAHOO.md). From general
 * knowledge, a resource's fields typically arrive as an array of small
 * single-key objects to be merged (`[{"league_key": "..."}, {"name": "..."}, ...]`),
 * and collections arrive as an object keyed by stringified index plus a
 * "count" field (`{"0": {...}, "1": {...}, "count": 2}`) instead of a plain
 * JSON array. The two helpers below are written to be resilient to that
 * shape rather than assuming one exact path, since a wrong guess at an exact
 * path would silently return nothing instead of a clear error - but they
 * still need a real authenticated response to confirm against. Shared by
 * every caller in convex/infinidraft/yahoo/league.ts and convex/infinidraft/yahoo/leagueSettingsMapping.ts.
 */

// Merges an array of small field objects (Yahoo's field-list pattern) into
// one - no-op passthrough for anything not shaped that way. Some resources
// (e.g. "team") are documented as wrapping their field list in an extra
// array level - `team: [[{team_key: ...}, {name: ...}, ...]]` - rather than
// the flat `league: [{league_key: ...}, {name: ...}, ...]` shape other
// resources use, so nested array entries are recursively merged instead of
// skipped. This explains a real "opponent names required (got 0)" failure
// (teamCount from `league` fields was correct, but every team's fields came
// back empty) - still worth confirming against the actual raw JSON if teams
// come back empty again, per YAHOO.md.
export function mergeYahooFields(node: unknown): Record<string, unknown> {
  if (Array.isArray(node)) {
    const merged: Record<string, unknown> = {};
    for (const entry of node) {
      if (Array.isArray(entry)) {
        Object.assign(merged, mergeYahooFields(entry));
      } else if (entry && typeof entry === "object") {
        Object.assign(merged, entry);
      }
    }
    return merged;
  }
  if (node && typeof node === "object") {
    return node as Record<string, unknown>;
  }
  return {};
}

// Recursively finds every node that appears as the value of `key` at any
// depth in a Yahoo JSON tree - e.g. findNodesByKey(json, "league") finds
// every league resource regardless of how deeply the surrounding
// users/games/leagues wrapper nests it.
export function findNodesByKey(node: unknown, key: string): unknown[] {
  const found: unknown[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value && typeof value === "object") {
      for (const [k, v2] of Object.entries(value as Record<string, unknown>)) {
        if (k === key) found.push(v2);
        else visit(v2);
      }
    }
  };
  visit(node);
  return found;
}
