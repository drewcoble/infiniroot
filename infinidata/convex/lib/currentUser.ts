import type { UserIdentity } from "convex/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { processEnv } from "./env";

// Who is signed in, as OUR users id, under either sign-in provider while
// both run side by side (epic 160, story 166). Every Convex function that
// needs the caller's id goes through here instead of @convex-dev/auth's
// getAuthUserId, which only understands Convex Auth tokens: with a Clerk
// token it returns the Clerk subject ("user_...") as if it were a users id,
// and every lookup on it fails.
//
// - Convex Auth token: the subject is `${usersId}|${sessionId}`, so the id
//   is read straight off it with no database read - exactly what
//   getAuthUserId did, so behavior with Clerk off doesn't change.
// - Clerk token: one indexed read, users.by_clerk_user_id. Returns null
//   until the sign-in has been linked to a users row (ensureCurrentUser in
//   convex/users.ts runs on every app's sign-in and does that), and for a
//   row the Clerk webhook marked deleted.

// Trailing slashes differ between the env value people paste and the `iss`
// claim Clerk puts in its tokens, so both sides are compared without them.
function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

// Whether this identity came from the Clerk instance this deployment trusts
// (CLERK_JWT_ISSUER_DOMAIN, see AUTH.md). Unset means Clerk isn't connected
// here, and convex/auth.config.ts wouldn't have accepted a Clerk token.
export function isClerkIdentity(identity: Pick<UserIdentity, "issuer">): boolean {
  const clerkIssuer = processEnv?.CLERK_JWT_ISSUER_DOMAIN;
  if (!clerkIssuer) return false;
  return stripTrailingSlash(identity.issuer) === stripTrailingSlash(clerkIssuer);
}

// Convex Auth's subject is `${usersId}|${sessionId}` (TOKEN_SUB_CLAIM_DIVIDER
// in @convex-dev/auth) - the same split getAuthUserId does.
function convexAuthUserId(identity: UserIdentity): Id<"users"> {
  const [userId] = identity.subject.split("|");
  return userId as Id<"users">;
}

async function userIdForClerkSubject(
  ctx: QueryCtx | MutationCtx,
  clerkUserId: string,
): Promise<Id<"users"> | null> {
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", clerkUserId))
    .unique();
  if (!user || user.deletedAt !== undefined) return null;
  return user._id;
}

export async function getCurrentUserId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) return null;
  if (isClerkIdentity(identity)) {
    return await userIdForClerkSubject(ctx, identity.subject);
  }
  return convexAuthUserId(identity);
}

export async function requireCurrentUserId(
  ctx: QueryCtx | MutationCtx,
  message = "You must be signed in.",
): Promise<Id<"users">> {
  const userId = await getCurrentUserId(ctx);
  if (!userId) throw new Error(message);
  return userId;
}

// Actions have no ctx.db: a Convex Auth token is still read with no query,
// and a Clerk token is looked up through one internal query (which sees the
// same caller identity as the action).
export async function getCurrentUserIdInAction(
  ctx: ActionCtx,
): Promise<Id<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) return null;
  if (isClerkIdentity(identity)) {
    return await ctx.runQuery(internal.users.currentUserIdForAction, {});
  }
  return convexAuthUserId(identity);
}
