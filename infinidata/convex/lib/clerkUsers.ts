import type { UserIdentity } from "convex/server";
import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { signInAppValidator } from "../schema";
import { internal } from "../_generated/api";
import { WELCOME_EMAIL_DELAY_MS } from "./emailMessages";

// Linking a Clerk account to OUR users row (story 166). Shared by
// ensureCurrentUser (convex/users.ts, runs on every app's sign-in) and the
// Clerk webhook (convex/clerkUsers.ts), so whichever reaches a new account
// first creates or links the row and the other finds it by clerkUserId.
// Convex mutations are serializable, so the two can't both insert: the
// by_clerk_user_id read in one conflicts with the other's insert and the
// retry finds the row.

export type SignInApp = Infer<typeof signInAppValidator>;

export type ClerkUserFacts = {
  clerkUserId: string;
  // Clerk's externalId: our users id, set on accounts the import story
  // (167) brings over from Convex Auth.
  externalId?: string | null;
  email?: string | null;
  emailVerified: boolean;
  name?: string | null;
};

// Apple's "Hide My Email" addresses are unique per app, so they never match
// anyone's real address - a match would only ever be a coincidence. Such an
// account links only by clerkUserId/externalId.
const APPLE_PRIVATE_RELAY_SUFFIX = "@privaterelay.appleid.com";

const NAME_MAX_LENGTH = 40; // same cap as convex/auth.ts's sign-up name

export function normalizeEmail(email?: string | null): string | null {
  const normalized = email?.trim().toLowerCase() ?? "";
  return normalized.includes("@") ? normalized : null;
}

// The email to store on a users row: only a verified one (Clerk verifies
// every address it signs someone in with by code, but a provider could
// report an unverified one).
export function verifiedEmail(facts: Pick<ClerkUserFacts, "email" | "emailVerified">): string | null {
  return facts.emailVerified ? normalizeEmail(facts.email) : null;
}

// The email it's safe to LINK by: verified, and not an Apple relay address.
// Never link by an unverified email - anyone can type one in.
export function linkableEmail(facts: Pick<ClerkUserFacts, "email" | "emailVerified">): string | null {
  const email = verifiedEmail(facts);
  if (!email || email.endsWith(APPLE_PRIVATE_RELAY_SUFFIX)) return null;
  return email;
}

export function cleanName(name?: string | null): string | null {
  const trimmed = name?.trim().slice(0, NAME_MAX_LENGTH) ?? "";
  return trimmed || null;
}

// What a Clerk session token says about the person. The dev instance's
// `convex` JWT template (AUTH.md) adds email, email_verified, name and
// external_id; Convex maps the standard ones onto UserIdentity and leaves
// external_id as a custom claim.
export function clerkFactsFromIdentity(identity: UserIdentity): ClerkUserFacts {
  const externalId = identity["external_id"];
  return {
    clerkUserId: identity.subject,
    externalId: typeof externalId === "string" && externalId ? externalId : null,
    email: identity.email ?? null,
    emailVerified: identity.emailVerified === true,
    name: identity.name ?? null,
  };
}

// A row a new Clerk account may claim: still active and not already linked
// to some other Clerk account (a Clerk id is written once, never replaced).
function isClaimable(user: Doc<"users">): boolean {
  return user.deletedAt === undefined && user.clerkUserId === undefined;
}

export type LinkResult =
  | { status: "linked"; user: Doc<"users">; created: boolean }
  // The Clerk webhook marked this account deleted.
  | { status: "deleted"; user: Doc<"users"> };

// Finds or creates the users row for a Clerk account, in this order:
// clerkUserId, then Clerk externalId (our users id), then verified email,
// else a new row. Writes at most one users row; reads only through indexes
// (by_clerk_user_id, a direct get, the email index, and the auth tables'
// own indexes when an email claim removes the row's Convex Auth sign-ins).
export async function linkClerkUser(
  ctx: MutationCtx,
  facts: ClerkUserFacts,
  app?: SignInApp,
): Promise<LinkResult> {
  const name = cleanName(facts.name);

  const linked = await ctx.db
    .query("users")
    .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", facts.clerkUserId))
    .unique();
  if (linked) {
    if (linked.deletedAt !== undefined) return { status: "deleted", user: linked };
    // A row the webhook created before their first sign-in learns which
    // app they signed up in on that sign-in, once.
    const patch: Partial<Doc<"users">> = {};
    if (linked.createdVia === "clerk" && linked.createdApp === undefined && app) {
      patch.createdApp = app;
    }
    if (linked.name === undefined && name) patch.name = name;
    if (Object.keys(patch).length > 0) await ctx.db.patch(linked._id, patch);
    return { status: "linked", user: { ...linked, ...patch }, created: false };
  }

  const claim = async (
    user: Doc<"users">,
    { byEmail }: { byEmail: boolean },
  ): Promise<LinkResult> => {
    // Convex Auth's password sign-up never checks the email it stores, so
    // a row found by email may have been registered by someone else first.
    // The verified Clerk account becomes the row's only way in.
    if (byEmail) await removeConvexAuthSignIns(ctx, user._id);
    const patch: Partial<Doc<"users">> = { clerkUserId: facts.clerkUserId };
    if (user.name === undefined && name) patch.name = name;
    await ctx.db.patch(user._id, patch);
    return { status: "linked", user: { ...user, ...patch }, created: false };
  };

  if (facts.externalId) {
    const usersId = ctx.db.normalizeId("users", facts.externalId);
    const user = usersId ? await ctx.db.get(usersId) : null;
    if (user && isClaimable(user)) return await claim(user, { byEmail: false });
  }

  const email = linkableEmail(facts);
  if (email) {
    // Two rows with one email is ambiguous: link neither and make a new
    // row rather than guess whose account this is.
    const matches = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .take(2);
    const [only] = matches;
    if (matches.length === 1 && only && isClaimable(only)) {
      return await claim(only, { byEmail: true });
    }
  }

  const storedEmail = verifiedEmail(facts);
  const newUser = {
    clerkUserId: facts.clerkUserId,
    createdVia: "clerk" as const,
    ...(storedEmail ? { email: storedEmail } : {}),
    ...(name ? { name } : {}),
    ...(app ? { createdApp: app } : {}),
  };
  const userId = await ctx.db.insert("users", newUser);
  const user = await ctx.db.get(userId);
  if (!user) throw new Error("Couldn't create the user.");
  // The one place a brand-new account appears, so the welcome email
  // (story 178) starts here and nowhere else.
  await ctx.scheduler.runAfter(WELCOME_EMAIL_DELAY_MS, internal.welcomeEmail.queueWelcomeEmail, {
    userId,
  });
  return { status: "linked", user, created: true };
}

// Deletes every Convex Auth way into a users row: its accounts (the
// password, with any codes issued for it), its sessions and their refresh
// tokens. A Convex Auth token already issued keeps working until it expires
// (an hour by default), since tokens are checked without a read.
export async function removeConvexAuthSignIns(
  ctx: MutationCtx,
  userId: Id<"users">,
): Promise<void> {
  const accounts = await ctx.db
    .query("authAccounts")
    .withIndex("userIdAndProvider", (q) => q.eq("userId", userId))
    .collect();
  for (const account of accounts) {
    const codes = await ctx.db
      .query("authVerificationCodes")
      .withIndex("accountId", (q) => q.eq("accountId", account._id))
      .collect();
    for (const code of codes) await ctx.db.delete(code._id);
    await ctx.db.delete(account._id);
  }
  const sessions = await ctx.db
    .query("authSessions")
    .withIndex("userId", (q) => q.eq("userId", userId))
    .collect();
  for (const session of sessions) {
    const tokens = await ctx.db
      .query("authRefreshTokens")
      .withIndex("sessionId", (q) => q.eq("sessionId", session._id))
      .collect();
    for (const token of tokens) await ctx.db.delete(token._id);
    await ctx.db.delete(session._id);
  }
}
