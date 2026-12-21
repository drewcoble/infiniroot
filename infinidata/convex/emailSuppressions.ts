import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { normalizeEmailAddress } from "./lib/emailSuppressions";

// Checked by internal.email.send before every send. Story 179 fills the
// emailSuppressions table from Resend's bounce and complaint webhooks; until
// then rows are only added by hand in the dashboard.
export const isSuppressed = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const row = await ctx.db
      .query("emailSuppressions")
      .withIndex("by_email", (q) => q.eq("email", normalizeEmailAddress(email)))
      .first();
    return row !== null;
  },
});
