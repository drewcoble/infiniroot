import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { linkClerkUser, cleanName, verifiedEmail } from "./lib/clerkUsers";

// What the Clerk webhook route (convex/http.ts, /clerk/webhook) hands over
// after checking the Svix signature - just the fields we keep, pulled out of
// Clerk's user object there (see clerkUserEventFromPayload in
// convex/lib/clerkWebhookPayload.ts).
const clerkUserFactsValidator = v.object({
  clerkUserId: v.string(),
  externalId: v.union(v.string(), v.null()),
  email: v.union(v.string(), v.null()),
  emailVerified: v.boolean(),
  name: v.union(v.string(), v.null()),
});

// Clerk delivers each event at least once and doesn't promise their order,
// so every branch is safe to run again and an update for an account we
// haven't seen yet links or creates it first. Writes at most one users row
// and one userProfiles row.
export const applyClerkUserEvent = internalMutation({
  args: {
    event: v.union(
      v.object({ type: v.literal("user.created"), user: clerkUserFactsValidator }),
      v.object({ type: v.literal("user.updated"), user: clerkUserFactsValidator }),
      v.object({ type: v.literal("user.deleted"), clerkUserId: v.string() }),
    ),
  },
  handler: async (ctx, { event }) => {
    if (event.type === "user.deleted") {
      const user = await ctx.db
        .query("users")
        .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", event.clerkUserId))
        .unique();
      // Only marks the row: their leagues, bids and history stay, and the
      // Clerk sign-in stops resolving to it (convex/lib/currentUser.ts).
      if (user && user.deletedAt === undefined) {
        await ctx.db.patch(user._id, { deletedAt: Date.now() });
      }
      return;
    }

    const linked = await linkClerkUser(ctx, event.user);
    if (linked.status === "deleted" || event.type === "user.created") return;

    // user.updated: carry an email or name change onto our row, and onto the
    // userProfiles row ensureCurrentUser keeps (name falls back to email,
    // the same way it does there).
    const user = linked.user;
    const email = verifiedEmail(event.user);
    const name = cleanName(event.user.name);
    const patch: Partial<Doc<"users">> = {};
    if (email && email !== user.email) patch.email = email;
    if (name && name !== user.name) patch.name = name;
    if (Object.keys(patch).length > 0) await ctx.db.patch(user._id, patch);

    const updated = { ...user, ...patch };
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user_id", (q) => q.eq("userId", user._id))
      .unique();
    if (profile) {
      const profileEmail = updated.email ?? null;
      const profileName = updated.name ?? profileEmail ?? "User";
      if (profile.email !== profileEmail || profile.name !== profileName) {
        await ctx.db.patch(profile._id, { email: profileEmail, name: profileName });
      }
    }
  },
});
