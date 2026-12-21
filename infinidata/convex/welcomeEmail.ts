import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

// How long after a new account's row is created the welcome email goes
// out. When the Clerk webhook creates the row before their first sign-in,
// this gives that sign-in time to record which app they're in (createdApp,
// see linkClerkUser), so the email can be named for it.
export const WELCOME_EMAIL_DELAY_MS = 60_000;

// Story 178. Scheduled only by linkClerkUser (convex/lib/clerkUsers.ts) when
// it creates a brand-new users row - never for a row it links, so imported
// accounts and an existing account adding Google or Apple get nothing. The
// idempotency key makes a second schedule for the same account a no-op.
export const queueWelcomeEmail = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user || user.deletedAt !== undefined || !user.email) return;
    await ctx.scheduler.runAfter(0, internal.email.send, {
      to: user.email,
      app: user.createdApp ?? null,
      message: { template: "welcome", data: { name: user.name ?? null } },
      idempotencyKey: `welcome:${userId}`,
    });
  },
});
