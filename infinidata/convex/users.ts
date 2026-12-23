import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { MutationCtx, QueryCtx } from "./_generated/server";
import { getCurrentUserId, isClerkIdentity } from "./lib/currentUser";
import { cleanName, clerkFactsFromIdentity, linkClerkUser } from "./lib/clerkUsers";
import { signInAppValidator } from "./schema";

function normalizeEmail(value?: string | null) {
  return value?.trim().toLowerCase() ?? "";
}

// The users table is the source of truth for email/name. Convex Auth's JWT
// carries no email/name claims (no jwt.customClaims configured in
// convex/auth.ts), so identity.email/identity.name are never populated for
// it - always read profile fields off the users row instead. (Clerk's token
// does carry them; convex/lib/clerkUsers.ts copies them onto the row when
// it links or creates it.)
async function getAuthUser(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
): Promise<Doc<"users"> | null> {
  return await ctx.db.get(userId);
}

// identity.tokenIdentifier embeds a session id that rotates on every sign-in
// (@convex-dev/auth JWT `sub` is `${userId}|${sessionId}`), so it cannot key
// long-lived profile data. userId (from getCurrentUserId) is the stable
// anchor; the tokenIdentifier/email lookups below are legacy fallbacks for
// profiles created before userId was tracked, and self-heal via the patch in
// callers. A fallback only ever returns a profile with no userId yet or this
// same one: never another user's profile (and its role) just because it
// shares an email, which two users rows can once Clerk sign-ins exist.
function isUnclaimedOrMine(profile: Doc<"userProfiles">, userId: Id<"users">) {
  return profile.userId === undefined || profile.userId === userId;
}

async function getCurrentUserDoc(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  tokenIdentifier: string,
  email?: string | null,
) {
  const byUserId = await ctx.db
    .query("userProfiles")
    .withIndex("by_user_id", (q) => q.eq("userId", userId))
    .unique();

  if (byUserId) {
    return byUserId;
  }

  const byTokenIdentifier = await ctx.db
    .query("userProfiles")
    .withIndex("by_token_identifier", (q) =>
      q.eq("tokenIdentifier", tokenIdentifier),
    )
    .first();

  if (byTokenIdentifier && isUnclaimedOrMine(byTokenIdentifier, userId)) {
    return byTokenIdentifier;
  }

  if (email) {
    const byEmail = await ctx.db
      .query("userProfiles")
      .withIndex("by_email", (q) => q.eq("email", normalizeEmail(email)))
      .first();

    if (byEmail && isUnclaimedOrMine(byEmail, userId)) {
      return byEmail;
    }
  }

  return null;
}

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      return null;
    }

    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return null;
    }

    const authUser = await getAuthUser(ctx, userId);
    return await getCurrentUserDoc(
      ctx,
      userId,
      identity.tokenIdentifier,
      authUser?.email ?? null,
    );
  },
});

// Upserts the caller's userProfiles row on sign-in. Never grants a role:
// super-admin is only ever set by editing a userProfiles row directly (e.g.
// in the Convex dashboard) - an existing role is just carried over, and a
// new profile always starts as "user". allowlistedEmails is IGNORED - it's
// only still accepted so browsers holding an older bundle (which sent it)
// don't fail argument validation; remove it once those have cycled out.
// It used to be merged into a super-admin allowlist, which let any
// signed-in caller grant themselves super-admin by passing their own email.
//
// With a Clerk sign-in this is also where the Clerk account is linked to
// our users row (convex/lib/clerkUsers.ts's linkClerkUser): until it runs
// once, getCurrentUserId returns null for that person. `app` says which web
// app they're in, recorded on a row created for a new Clerk account (the
// welcome email's hook, story 178). Optional so older bundles still pass.
//
// `displayName` is the name typed while creating an account on the shared
// Clerk sign-in (story 168; shared/auth/pendingDisplayName.ts). It's stored
// only on a row created for a new Clerk account that has no name yet, so it
// can't rename an existing person.
export const ensureCurrentUser = mutation({
  args: {
    allowlistedEmails: v.optional(v.array(v.string())),
    app: v.optional(signInAppValidator),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("You must be signed in.");
    }

    let userId: Id<"users">;
    let authUser: Doc<"users"> | null;
    if (isClerkIdentity(identity)) {
      // Linking needs the email claims the `convex` JWT template adds
      // (AUTH.md). Without them every existing person would silently get a
      // new, empty account - and clerkUserId is written once, so that
      // couldn't be undone by fixing the template later.
      if (typeof identity.emailVerified !== "boolean") {
        throw new Error(
          "Clerk's Convex token has no true/false email_verified claim - see infinidata/AUTH.md.",
        );
      }
      const linked = await linkClerkUser(ctx, clerkFactsFromIdentity(identity), args.app);
      if (linked.status === "deleted") {
        throw new Error("This account was deleted.");
      }
      userId = linked.user._id;
      authUser = linked.user;
      const displayName = cleanName(args.displayName);
      if (displayName && authUser.createdVia === "clerk" && authUser.name === undefined) {
        await ctx.db.patch(userId, { name: displayName });
        authUser = { ...authUser, name: displayName };
      }
    } else {
      const convexAuthUserId = await getCurrentUserId(ctx);
      if (!convexAuthUserId) {
        throw new Error("You must be signed in.");
      }
      userId = convexAuthUserId;
      authUser = await getAuthUser(ctx, userId);
    }

    const email = authUser?.email ?? null;
    const name = authUser?.name ?? email ?? "User";

    const existing = await getCurrentUserDoc(
      ctx,
      userId,
      identity.tokenIdentifier,
      email,
    );
    const role = existing?.role === "super-admin" ? "super-admin" : "user";

    if (existing) {
      const needsUpdate =
        existing.userId !== userId ||
        existing.tokenIdentifier !== identity.tokenIdentifier ||
        existing.name !== name ||
        existing.email !== email ||
        existing.role !== role;

      if (needsUpdate) {
        await ctx.db.patch(existing._id, {
          userId,
          tokenIdentifier: identity.tokenIdentifier,
          name,
          email,
          role,
        });
      }

      return await ctx.db.get(existing._id);
    }

    const newUserId = await ctx.db.insert("userProfiles", {
      userId,
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role,
      createdAt: Date.now(),
    });

    return await ctx.db.get(newUserId);
  },
});

export const getCurrentUserForDataFetch = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      return null;
    }

    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return null;
    }

    const authUser = await getAuthUser(ctx, userId);
    return await getCurrentUserDoc(
      ctx,
      userId,
      identity.tokenIdentifier,
      authUser?.email ?? null,
    );
  },
});

// One-off backfill for accounts created before convex/auth.ts's Password
// `profile` callback started lowercasing email on sign-up/sign-in - without
// this, an account that originally signed up with mixed-case letters (e.g.
// "User@Example.com") would stop matching its own lookups the moment that
// normalization shipped, since every sign-in attempt now normalizes the
// input before searching. Fixes all three places email is stored
// (authAccounts.providerAccountId, users.email, userProfiles.email) so
// login keeps working under the new case-insensitive behavior. Idempotent -
// safe to run again, it just no-ops on anything already lowercase. Run via
// `npx convex run users:normalizeExistingEmailCasing`.
export const normalizeExistingEmailCasing = internalMutation({
  args: {},
  handler: async (ctx) => {
    let patched = 0;

    for (const account of await ctx.db.query("authAccounts").collect()) {
      if (
        account.provider === "password" &&
        account.providerAccountId !== account.providerAccountId.toLowerCase()
      ) {
        await ctx.db.patch(account._id, {
          providerAccountId: account.providerAccountId.toLowerCase(),
        });
        patched++;
      }
    }

    for (const user of await ctx.db.query("users").collect()) {
      if (user.email && user.email !== user.email.toLowerCase()) {
        await ctx.db.patch(user._id, { email: user.email.toLowerCase() });
        patched++;
      }
    }

    for (const profile of await ctx.db.query("userProfiles").collect()) {
      if (profile.email && profile.email !== profile.email.toLowerCase()) {
        await ctx.db.patch(profile._id, {
          email: profile.email.toLowerCase(),
        });
        patched++;
      }
    }

    return { patched };
  },
});

// The caller's users id for an action (actions have no ctx.db) - only
// called for Clerk tokens, by convex/lib/currentUser.ts's
// getCurrentUserIdInAction. Runs with the action's own caller identity.
export const currentUserIdForAction = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users"> | null> => {
    return await getCurrentUserId(ctx);
  },
});
