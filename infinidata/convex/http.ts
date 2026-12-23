import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { auth } from "./auth";
import { exchangeYahooCode, requireAppBaseUrl } from "./infinidraft/yahoo/client";
import { processEnv } from "./lib/env";
import { SvixVerificationError, verifySvixWebhook } from "./lib/svixWebhook";
import { clerkUserEventFromPayload } from "./lib/clerkWebhookPayload";

const http = httpRouter();

auth.addHttpRoutes(http);

// Back to the league the connect started from: InfiniFaab's league pages
// live at /league/<seasonId> (its Dashboard, where the reconnect button
// is); the other apps' at /season/<seasonId>/settings.
function yahooRedirectTarget(
  appBaseUrl: string,
  app: string,
  seasonId: string | undefined,
): string {
  if (!seasonId) return `${appBaseUrl}/`;
  return app === "infinifaab"
    ? `${appBaseUrl}/league/${seasonId}`
    : `${appBaseUrl}/season/${seasonId}/settings`;
}

// Yahoo redirects the bare browser here after the user approves (or denies)
// access on Yahoo's own consent screen - see convex/infinidraft/yahoo/oauth.ts's
// startYahooAuth (which generates the `state` this route validates) and
// YAHOO.md at the project root for the redirect-URI registration this
// depends on. Not authenticated by necessity (a top-level browser navigation
// carries no Convex auth session) - the one-time `state` row is what maps
// this request back to a specific app user instead.
http.route({
  path: "/yahoo/callback",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    // No app signal is available yet for these two early-bailout cases
    // (malformed callback, or a state row too stale/missing to read) - fall
    // back to infinidraft's own origin, same as before this app-aware
    // redirect existed.
    const fallbackBaseUrl = requireAppBaseUrl("infinidraft");

    if (!code || !state) {
      return Response.redirect(
        `${fallbackBaseUrl}/?yahooError=${encodeURIComponent("Missing code or state from Yahoo.")}`,
        302,
      );
    }

    const stateRow = await ctx.runMutation(
      internal.infinidraft.yahoo.oauth.consumeOAuthState,
      { state },
    );
    if (!stateRow) {
      return Response.redirect(
        `${fallbackBaseUrl}/?yahooError=${encodeURIComponent("This Yahoo connection attempt expired - try again.")}`,
        302,
      );
    }

    const appBaseUrl = requireAppBaseUrl(stateRow.app);
    const target = yahooRedirectTarget(appBaseUrl, stateRow.app, stateRow.seasonId);
    try {
      const tokens = await exchangeYahooCode(code);
      await ctx.runMutation(internal.infinidraft.yahoo.oauth.saveTokens, {
        userId: stateRow.userId,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: Date.now() + tokens.expires_in * 1000,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error.";
      return Response.redirect(
        `${target}?yahooError=${encodeURIComponent(message)}`,
        302,
      );
    }

    return Response.redirect(`${target}?yahooConnected=1`, 302);
  }),
});

// Stripe's server-to-server notification of subscription lifecycle events
// (see convex/infinidraft/billing/webhookHandler.ts) - necessarily unauthenticated (no
// Convex session), so the Stripe-Signature header + STRIPE_WEBHOOK_SECRET is
// what proves this request actually came from Stripe. Reads the raw body via
// request.text() - the signature is computed over those exact bytes, so it
// must be read once, before any JSON parsing, exactly like this.
http.route({
  path: "/stripe/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const signature = request.headers.get("stripe-signature");
    if (!signature) {
      return new Response("Missing Stripe-Signature header", { status: 400 });
    }
    const rawBody = await request.text();
    try {
      await ctx.runAction(internal.infinidraft.billing.webhookHandler.processStripeWebhookEvent, {
        rawBody,
        signature,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error.";
      return new Response(`Webhook error: ${message}`, { status: 400 });
    }
    return new Response(null, { status: 200 });
  }),
});

// Clerk's notifications about its users (story 166): user.created,
// user.updated (email/name changes) and user.deleted, carried onto our users
// row by convex/clerkUsers.ts's applyClerkUserEvent. Unauthenticated by
// necessity like the Stripe route above; the Svix signature over the raw
// body, checked with CLERK_WEBHOOK_SIGNING_SECRET (Convex env only, never a
// VITE_ variable - see AUTH.md), proves Clerk sent it. Read the body once,
// as text, before parsing: the signature covers those exact bytes.
http.route({
  path: "/clerk/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = processEnv?.CLERK_WEBHOOK_SIGNING_SECRET;
    if (!secret) {
      // Not set up on this deployment yet. A 5xx makes Clerk retry later
      // instead of dropping the event.
      return new Response("Clerk webhook isn't configured", { status: 503 });
    }
    const rawBody = await request.text();
    try {
      await verifySvixWebhook(
        secret,
        {
          id: request.headers.get("svix-id"),
          timestamp: request.headers.get("svix-timestamp"),
          signature: request.headers.get("svix-signature"),
        },
        rawBody,
      );
    } catch (err) {
      if (err instanceof SvixVerificationError) {
        return new Response("Invalid signature", { status: 400 });
      }
      throw err;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    const event = clerkUserEventFromPayload(payload);
    // Other event types (sessions, emails, ...) aren't ours to act on;
    // answering 200 stops Clerk retrying them.
    if (event) {
      await ctx.runMutation(internal.clerkUsers.applyClerkUserEvent, { event });
    }
    return new Response(null, { status: 200 });
  }),
});

// Resend's delivery events (story 179): delivered, bounced and complained,
// among others Resend may send. Unauthenticated by necessity like the routes
// above; Resend signs its webhooks the Svix way, checked with
// RESEND_WEBHOOK_SECRET (Convex env only, see EMAIL.md). This does what the
// Resend component's own handleResendEventWebhook does (verify, then hand
// the event to the component, which updates its copy of the email and calls
// convex/emailEvents.ts's recordResendEvent), but through our Svix check so
// a bad signature answers 400 instead of a 500 that Resend would retry.
http.route({
  path: "/resend/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = processEnv?.RESEND_WEBHOOK_SECRET;
    if (!secret) {
      // Not set up on this deployment yet. A 5xx makes Resend retry later
      // instead of dropping the event.
      return new Response("Resend webhook isn't configured", { status: 503 });
    }
    const rawBody = await request.text();
    try {
      await verifySvixWebhook(
        secret,
        {
          id: request.headers.get("svix-id"),
          timestamp: request.headers.get("svix-timestamp"),
          signature: request.headers.get("svix-signature"),
        },
        rawBody,
      );
    } catch (err) {
      if (err instanceof SvixVerificationError) {
        return new Response("Invalid signature", { status: 400 });
      }
      throw err;
    }

    let event: unknown;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    // The component checks the event's shape itself and ignores anything
    // it doesn't recognise or didn't send, so every signed event gets a 200.
    await ctx.runMutation(components.resend.lib.handleEmailEvent, { event });
    return new Response(null, { status: 200 });
  }),
});

export default http;
