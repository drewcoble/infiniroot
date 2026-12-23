import { vOnEmailEventArgs } from "@convex-dev/resend";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { emailEventOutcome } from "./lib/emailSuppressions";

// Story 179: Resend's delivery events for mail sent through
// internal.email.send. Resend posts each event to /resend/webhook
// (convex/http.ts), the Resend component updates its own copy of the email,
// then calls recordResendEvent through its callback queue (the onEmailEvent
// option in convex/email.tsx). Events for email the component didn't send
// (the older convex/lib/email.ts password-reset sender, or another
// deployment's mail on the same Resend account) are dropped by the component
// before they reach us.

export const EMAIL_EVENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const PURGE_BATCH = 100;

// Writes at most two documents: the event row, and a do-not-send row the
// first time an address hard-bounces or gets a spam complaint.
export const recordResendEvent = internalMutation({
  args: vOnEmailEventArgs,
  handler: async (ctx, { event }) => {
    const outcome = emailEventOutcome(event);
    if (!outcome) return;
    const now = Date.now();

    await ctx.db.insert("emailEvents", {
      email: outcome.email,
      type: outcome.type,
      ...(outcome.bounce ? { bounce: outcome.bounce } : {}),
      resendId: outcome.resendId,
      createdAt: now,
    });

    if (!outcome.suppress) return;
    const existing = await ctx.db
      .query("emailSuppressions")
      .withIndex("by_email", (q) => q.eq("email", outcome.email))
      .first();
    if (existing) return;
    await ctx.db.insert("emailSuppressions", {
      email: outcome.email,
      reason: outcome.suppress,
      createdAt: now,
    });
    // The address itself stays out of the logs; the Resend id finds it.
    console.log(
      `Stopped sending to an address after a ${outcome.suppress === "bounced" ? "hard bounce" : "spam complaint"} (Resend email ${outcome.resendId}).`,
    );
  },
});

// Deletes events older than EMAIL_EVENT_RETENTION_MS, a batch at a time
// (daily cron, convex/crons.ts) - reschedules itself while there's more.
export const purgeOldEmailEvents = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number }> => {
    const cutoff = Date.now() - EMAIL_EVENT_RETENTION_MS;
    const old = await ctx.db
      .query("emailEvents")
      .withIndex("by_created", (q) => q.lt("createdAt", cutoff))
      .take(PURGE_BATCH);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === PURGE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.emailEvents.purgeOldEmailEvents, {});
    }
    return { deleted: old.length };
  },
});
