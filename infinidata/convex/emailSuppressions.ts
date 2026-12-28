import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { emailSuppressionReasonValidator, normalizeEmailAddress } from "./lib/emailSuppressions";

// Checked by internal.email.send before every send: why this address is on
// the do-not-send list, or null when it isn't. convex/emailEvents.ts adds
// rows from Resend's bounce and complaint events (story 179).
export const suppressionReason = internalQuery({
  args: { email: v.string() },
  returns: v.union(emailSuppressionReasonValidator, v.null()),
  handler: async (ctx, { email }) => {
    const row = await ctx.db
      .query("emailSuppressions")
      .withIndex("by_email", (q) => q.eq("email", normalizeEmailAddress(email)))
      .first();
    return row?.reason ?? null;
  },
});
