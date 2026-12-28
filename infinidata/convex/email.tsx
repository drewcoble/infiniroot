"use node";
import { Resend } from "@convex-dev/resend";
import { v } from "convex/values";
import { LANDING_URL } from "../emails/brand";
import { renderEmail } from "../emails";
import { components, internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { requireAppBaseUrl } from "./infinidraft/yahoo/client";
import { emailAppValidator, emailMessageValidator, type EmailApp } from "./lib/emailMessages";
import { normalizeEmailAddress, suppressionLogReason } from "./lib/emailSuppressions";
import { processEnv } from "./lib/env";

// The one way any app sends email (story 177, EMAIL.md). Mutations call it
// through the scheduler, never inline, so a send runs outside the user's
// transaction and a failed send can't fail what they did:
//
//   await ctx.scheduler.runAfter(0, internal.email.send, { to, app, message, idempotencyKey });
//
// Rendering React Email needs Node, hence "use node". The component takes
// it from there: it queues, batches, retries and dedupes by idempotencyKey.
// testMode off, or it would only deliver to Resend's test addresses.
// onEmailEvent: Resend's delivery events (posted to /resend/webhook in
// convex/http.ts) reach convex/emailEvents.ts, which puts hard-bouncing and
// complaining addresses on the do-not-send list (story 179). The component
// stores these options with each send, so an event only reaches it once
// this version has sent at least one email.
export const resend: Resend = new Resend(components.resend, {
  testMode: false,
  onEmailEvent: internal.emailEvents.recordResendEvent,
});

// A local backend (`npx convex dev --local`) runs on this machine; its
// CONVEX_CLOUD_URL points at localhost.
function isLocalBackend(): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(processEnv?.CONVEX_CLOUD_URL ?? "");
}

function appUrlFor(app: EmailApp): string {
  if (!app) return LANDING_URL;
  try {
    return requireAppBaseUrl(app);
  } catch (error) {
    // A missing base URL shouldn't cost the person their email: send them
    // to the landing site instead, and say so in the logs.
    console.warn(`Email for ${app} links to the landing site: ${(error as Error).message}`);
    return LANDING_URL;
  }
}

export const send = internalAction({
  args: {
    to: v.string(),
    app: emailAppValidator,
    message: emailMessageValidator,
    // Derived from what triggered the email (e.g. `welcome:<userId>`): the
    // same key never sends twice.
    idempotencyKey: v.string(),
  },
  handler: async (ctx, { to, app, message, idempotencyKey }): Promise<string | null> => {
    const address = normalizeEmailAddress(to);
    const suppressed = await ctx.runQuery(internal.emailSuppressions.suppressionReason, { email: address });
    if (suppressed) {
      console.log(
        `Not sending ${message.template} (${idempotencyKey}): the address is on the do-not-send list because ${suppressionLogReason(suppressed)}.`,
      );
      return null;
    }

    if (!processEnv?.RESEND_API_KEY?.trim()) {
      // Local sign-ups still work without a key; anywhere else this is a
      // misconfigured deployment and should be loud.
      if (isLocalBackend()) {
        console.log(`RESEND_API_KEY isn't set, so ${message.template} to ${address} was not sent.`);
        return null;
      }
      throw new Error("RESEND_API_KEY is not set. See infinidata/EMAIL.md.");
    }
    const from = processEnv.RESEND_FROM_EMAIL?.trim();
    if (!from) throw new Error("RESEND_FROM_EMAIL is not set. See infinidata/EMAIL.md.");
    const replyTo = processEnv.RESEND_REPLY_TO?.trim();

    const { subject, html, text } = await renderEmail(message, {
      app,
      appUrl: appUrlFor(app),
      canReply: Boolean(replyTo),
    });
    return await resend.sendEmail(ctx, {
      from,
      to: address,
      subject,
      html,
      text,
      ...(replyTo ? { replyTo: [replyTo] } : {}),
      idempotencyKey,
    });
  },
});
