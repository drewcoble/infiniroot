import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { modules } from "./test.setup";
import { svixSignature, verifySvixWebhook } from "./lib/svixWebhook";

// Story 166: Clerk sign-ins resolve to OUR users ids, linked once on
// sign-in (ensureCurrentUser) or by the Clerk webhook.

const CLERK_ISSUER = "https://example-dev.clerk.accounts.dev";
const WEBHOOK_SECRET = "whsec_" + btoa("a-test-signing-secret-of-32-bytes");

beforeEach(() => {
  vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", CLERK_ISSUER);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type ClerkClaims = {
  email?: string;
  emailVerified?: boolean;
  name?: string;
  externalId?: string;
};

function clerkIdentity(clerkUserId: string, claims: ClerkClaims = {}) {
  return {
    issuer: CLERK_ISSUER,
    subject: clerkUserId,
    ...(claims.email !== undefined ? { email: claims.email } : {}),
    ...(claims.emailVerified !== undefined ? { emailVerified: claims.emailVerified } : {}),
    ...(claims.name !== undefined ? { name: claims.name } : {}),
    ...(claims.externalId !== undefined ? { external_id: claims.externalId } : {}),
  };
}

async function setup() {
  const t = convexTest(schema, modules);
  const insertUser = (fields: Record<string, unknown> = {}) =>
    t.run(async (ctx) => ctx.db.insert("users", fields));
  const getUser = (id: Id<"users">) => t.run(async (ctx) => ctx.db.get(id));
  const allUsers = () => t.run(async (ctx) => ctx.db.query("users").collect());
  const asClerk = (clerkUserId: string, claims?: ClerkClaims) =>
    t.withIdentity(clerkIdentity(clerkUserId, claims));
  // Any query that resolves the caller through getCurrentUserId.
  const whoAmI = (as: ReturnType<typeof t.withIdentity>) =>
    as.query(internal.users.currentUserIdForAction, {});
  // A Convex Auth password account with a session, a refresh token and a
  // pending code, as auth:signIn's signUp flow would leave it.
  const givePassword = (userId: Id<"users">, email: string) =>
    t.run(async (ctx) => {
      const accountId = await ctx.db.insert("authAccounts", {
        userId,
        provider: "password",
        providerAccountId: email,
        secret: "hashed",
      });
      await ctx.db.insert("authVerificationCodes", {
        accountId,
        provider: "password",
        code: "code",
        expirationTime: Date.now() + 60_000,
      });
      for (let i = 0; i < 2; i++) {
        const sessionId = await ctx.db.insert("authSessions", {
          userId,
          expirationTime: Date.now() + 60_000,
        });
        await ctx.db.insert("authRefreshTokens", {
          sessionId,
          expirationTime: Date.now() + 60_000,
        });
      }
    });
  const convexAuthRows = () =>
    t.run(async (ctx) => ({
      accounts: await ctx.db.query("authAccounts").collect(),
      codes: await ctx.db.query("authVerificationCodes").collect(),
      sessions: await ctx.db.query("authSessions").collect(),
      tokens: await ctx.db.query("authRefreshTokens").collect(),
    }));
  return { t, insertUser, getUser, allUsers, asClerk, whoAmI, givePassword, convexAuthRows };
}

describe("getCurrentUserId", () => {
  it("reads a Convex Auth token's users id off its subject, Clerk set up or not", async () => {
    const s = await setup();
    const userId = await s.insertUser({ email: "a@example.com" });
    const convexAuth = s.t.withIdentity({ subject: `${userId}|session` });
    expect(await s.whoAmI(convexAuth)).toBe(userId);

    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", "");
    expect(await s.whoAmI(convexAuth)).toBe(userId);
  });

  it("is null for a signed-out caller", async () => {
    const s = await setup();
    expect(await s.t.query(internal.users.currentUserIdForAction, {})).toBeNull();
  });

  it("is null for a Clerk sign-in until it's linked, then our users id", async () => {
    const s = await setup();
    const as = s.asClerk("user_new", { email: "new@example.com", emailVerified: true });
    expect(await s.whoAmI(as)).toBeNull();

    const profile = await as.mutation(api.users.ensureCurrentUser, { app: "infinifaab" });
    const linkedId = await s.whoAmI(as);
    expect(linkedId).not.toBeNull();
    expect(profile?.userId).toBe(linkedId);
  });

  it("matches the issuer with or without a trailing slash", async () => {
    const s = await setup();
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", `${CLERK_ISSUER}/`);
    const userId = await s.insertUser({ clerkUserId: "user_slash" });
    expect(await s.whoAmI(s.asClerk("user_slash"))).toBe(userId);
  });

  it("is null for an account the webhook marked deleted", async () => {
    const s = await setup();
    await s.insertUser({ clerkUserId: "user_gone", deletedAt: 1 });
    expect(await s.whoAmI(s.asClerk("user_gone"))).toBeNull();
  });

  it("lets data queries run under Clerk once linked (leagues list)", async () => {
    const s = await setup();
    const as = s.asClerk("user_data", { email: "data@example.com", emailVerified: true });
    // Before the first ensureCurrentUser the apps hold their screens back
    // (shared/auth/useEnsureCurrentUser.ts), because this is what they'd get.
    await expect(as.query(api.leagues.listSeasons, {})).rejects.toThrow("You must be signed in.");
    await as.mutation(api.users.ensureCurrentUser, {});
    await expect(as.query(api.leagues.listSeasons, {})).resolves.toBeDefined();
  });
});

describe("ensureCurrentUser linking a Clerk sign-in", () => {
  it("creates one new row, recording the new account and the app", async () => {
    const s = await setup();
    const as = s.asClerk("user_fresh", {
      email: "Fresh@Example.com",
      emailVerified: true,
      name: "Fresh Person",
    });
    await as.mutation(api.users.ensureCurrentUser, { app: "infinileague" });
    await as.mutation(api.users.ensureCurrentUser, { app: "infinidraft" });

    const users = await s.allUsers();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      clerkUserId: "user_fresh",
      email: "fresh@example.com",
      name: "Fresh Person",
      createdVia: "clerk",
      createdApp: "infinileague",
    });
  });

  it("stores the display name typed on the shared sign-in for a new account (story 168)", async () => {
    const s = await setup();
    const as = s.asClerk("user_named", { email: "named@example.com", emailVerified: true });
    const profile = await as.mutation(api.users.ensureCurrentUser, {
      app: "infiniyoffs",
      displayName: "  Commish Kim  ",
    });

    const users = await s.allUsers();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ name: "Commish Kim", createdVia: "clerk" });
    // Commissioners see this name in Yoffs.
    expect(profile?.name).toBe("Commish Kim");
  });

  it("caps the display name at 40 characters", async () => {
    const s = await setup();
    const as = s.asClerk("user_long", { email: "long@example.com", emailVerified: true });
    await as.mutation(api.users.ensureCurrentUser, { displayName: "x".repeat(60) });
    const [user] = await s.allUsers();
    expect(user?.name).toBe("x".repeat(40));
  });

  it("never renames an account through displayName", async () => {
    const s = await setup();
    // Clerk already had a name for them.
    const named = s.asClerk("user_has_name", {
      email: "hasname@example.com",
      emailVerified: true,
      name: "Clerk Name",
    });
    await named.mutation(api.users.ensureCurrentUser, { displayName: "Other" });
    // An existing (Convex Auth) person linked by email.
    const existing = await s.insertUser({ email: "existing@example.com" });
    const linked = s.asClerk("user_existing", { email: "existing@example.com", emailVerified: true });
    await linked.mutation(api.users.ensureCurrentUser, { displayName: "Someone Else" });

    const users = await s.allUsers();
    expect(users.find((u) => u.clerkUserId === "user_has_name")?.name).toBe("Clerk Name");
    expect((await s.getUser(existing))?.name).toBeUndefined();
  });

  it("links by Clerk externalId (an imported account)", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "old@example.com" });
    const as = s.asClerk("user_imported", {
      email: "different@example.com",
      emailVerified: true,
      externalId: existing,
    });
    await as.mutation(api.users.ensureCurrentUser, {});
    expect(await s.whoAmI(as)).toBe(existing);
    const user = await s.getUser(existing);
    expect(user?.clerkUserId).toBe("user_imported");
    expect(user?.createdVia).toBeUndefined();
  });

  it("links by verified email, whatever its case, keeping the existing profile and role", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "drew@example.com", name: "Drew" });
    await s.t.run(async (ctx) =>
      ctx.db.insert("userProfiles", {
        userId: existing,
        tokenIdentifier: "convex-auth|old",
        name: "Drew",
        email: "drew@example.com",
        role: "super-admin",
        createdAt: 1,
      }),
    );
    const as = s.asClerk("user_drew", { email: "DREW@example.com", emailVerified: true });
    const profile = await as.mutation(api.users.ensureCurrentUser, {});

    expect(await s.whoAmI(as)).toBe(existing);
    expect(profile).toMatchObject({ userId: existing, role: "super-admin" });
    expect(await s.allUsers()).toHaveLength(1);
    const profiles = await s.t.run(async (ctx) => ctx.db.query("userProfiles").collect());
    expect(profiles).toHaveLength(1);
  });

  it("removes the password and sessions of an account it claims by email", async () => {
    const s = await setup();
    // Someone signs up with Convex Auth's password flow using another
    // person's email (it's never checked) before that person joins.
    const claimed = await s.insertUser({ email: "victim@example.com" });
    await s.givePassword(claimed, "victim@example.com");
    const bystander = await s.insertUser({ email: "other@example.com" });
    await s.givePassword(bystander, "other@example.com");

    const as = s.asClerk("user_victim", { email: "victim@example.com", emailVerified: true });
    await as.mutation(api.users.ensureCurrentUser, {});

    expect(await s.whoAmI(as)).toBe(claimed);
    const rows = await s.convexAuthRows();
    expect(rows.accounts.map((a) => a.userId)).toEqual([bystander]);
    expect(rows.codes).toHaveLength(1);
    expect(rows.sessions.map((x) => x.userId)).toEqual([bystander, bystander]);
    expect(rows.tokens).toHaveLength(2);
    expect(rows.tokens.every((x) => rows.sessions.some((y) => y._id === x.sessionId))).toBe(true);
  });

  it("keeps the password of an account it links by externalId", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "kept@example.com" });
    await s.givePassword(existing, "kept@example.com");
    const as = s.asClerk("user_kept", {
      email: "kept@example.com",
      emailVerified: true,
      externalId: existing,
    });
    await as.mutation(api.users.ensureCurrentUser, {});
    expect(await s.whoAmI(as)).toBe(existing);
    const rows = await s.convexAuthRows();
    expect(rows.accounts).toHaveLength(1);
    expect(rows.sessions).toHaveLength(2);
  });

  it("never links by an unverified email, and doesn't store it", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "victim@example.com" });
    const as = s.asClerk("user_attacker", { email: "victim@example.com", emailVerified: false });
    await as.mutation(api.users.ensureCurrentUser, {});

    const linked = await s.whoAmI(as);
    expect(linked).not.toBe(existing);
    const user = await s.getUser(linked!);
    expect(user?.email).toBeUndefined();
    expect((await s.getUser(existing))?.clerkUserId).toBeUndefined();
  });

  it("never links an Apple private relay address by email", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "abc123@privaterelay.appleid.com" });
    const as = s.asClerk("user_apple", {
      email: "abc123@privaterelay.appleid.com",
      emailVerified: true,
    });
    await as.mutation(api.users.ensureCurrentUser, {});
    expect(await s.whoAmI(as)).not.toBe(existing);
  });

  it("makes a new row when two rows share the email", async () => {
    const s = await setup();
    const a = await s.insertUser({ email: "twin@example.com" });
    const b = await s.insertUser({ email: "twin@example.com" });
    const as = s.asClerk("user_twin", { email: "twin@example.com", emailVerified: true });
    await as.mutation(api.users.ensureCurrentUser, {});
    const linked = await s.whoAmI(as);
    expect([a, b]).not.toContain(linked);
  });

  it("never takes a row or profile already linked to another Clerk account", async () => {
    const s = await setup();
    const other = await s.insertUser({ email: "shared@example.com", clerkUserId: "user_first" });
    await s.t.run(async (ctx) =>
      ctx.db.insert("userProfiles", {
        userId: other,
        tokenIdentifier: `${CLERK_ISSUER}|user_first`,
        name: "First",
        email: "shared@example.com",
        role: "super-admin",
        createdAt: 1,
      }),
    );

    // externalId pointing at the other account's row doesn't take it either.
    const as = s.asClerk("user_second", {
      email: "shared@example.com",
      emailVerified: true,
      externalId: other,
    });
    const profile = await as.mutation(api.users.ensureCurrentUser, {});

    const linked = await s.whoAmI(as);
    expect(linked).not.toBe(other);
    expect(profile).toMatchObject({ userId: linked, role: "user" });
    expect((await s.getUser(other))?.clerkUserId).toBe("user_first");
    const otherProfile = await s.t.run(async (ctx) =>
      ctx.db
        .query("userProfiles")
        .withIndex("by_user_id", (q) => q.eq("userId", other))
        .unique(),
    );
    expect(otherProfile?.role).toBe("super-admin");
  });

  it("refuses to link from a token without the email claims", async () => {
    const s = await setup();
    await expect(
      s.asClerk("user_bare").mutation(api.users.ensureCurrentUser, {}),
    ).rejects.toThrow("email_verified");
    expect(await s.allUsers()).toHaveLength(0);
    // A template that sends the claim as text ("true") is refused too.
    await expect(
      s.t
        .withIdentity({ ...clerkIdentity("user_text"), emailVerified: "true" as unknown as boolean })
        .mutation(api.users.ensureCurrentUser, {}),
    ).rejects.toThrow("email_verified");
    expect(await s.allUsers()).toHaveLength(0);
  });

  it("refuses an account the webhook marked deleted", async () => {
    const s = await setup();
    await s.insertUser({ clerkUserId: "user_deleted", deletedAt: 1 });
    await expect(
      s.asClerk("user_deleted", { emailVerified: true }).mutation(api.users.ensureCurrentUser, {}),
    ).rejects.toThrow("This account was deleted.");
  });

  it("leaves Convex Auth sign-ins as they were", async () => {
    const s = await setup();
    const userId = await s.insertUser({ email: "pw@example.com", name: "Pw" });
    const as = s.t.withIdentity({ subject: `${userId}|session` });
    const profile = await as.mutation(api.users.ensureCurrentUser, { allowlistedEmails: [] });
    expect(profile).toMatchObject({ userId, email: "pw@example.com", name: "Pw", role: "user" });
    expect((await s.getUser(userId))?.clerkUserId).toBeUndefined();
  });
});

// --- Clerk webhook (/clerk/webhook) ---------------------------------------

function clerkUser(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    object: "user",
    external_id: null,
    first_name: "Pat",
    last_name: "Lee",
    username: null,
    primary_email_address_id: "idn_1",
    email_addresses: [
      {
        id: "idn_1",
        email_address: "Pat@Example.com",
        verification: { status: "verified" },
      },
    ],
    ...overrides,
  };
}

async function signedRequest(body: string, { secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const id = "msg_test";
  const signature = await svixSignature(secret, id, String(timestamp), body);
  return {
    method: "POST",
    headers: {
      "svix-id": id,
      "svix-timestamp": String(timestamp),
      "svix-signature": `v1,${signature}`,
      "content-type": "application/json",
    },
    body,
  };
}

describe("Clerk webhook", () => {
  beforeEach(() => {
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", WEBHOOK_SECRET);
  });

  async function send(t: ReturnType<typeof convexTest>, event: unknown) {
    return await t.fetch("/clerk/webhook", await signedRequest(JSON.stringify(event)));
  }

  it("answers 503 until the signing secret is set", async () => {
    const s = await setup();
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", "");
    const res = await send(s.t, { type: "user.created", data: clerkUser("user_x") });
    expect(res.status).toBe(503);
    expect(await s.allUsers()).toHaveLength(0);
  });

  it("rejects a bad signature, a missing one, and an old timestamp", async () => {
    const s = await setup();
    const body = JSON.stringify({ type: "user.created", data: clerkUser("user_x") });

    const wrongSecret = await signedRequest(body, { secret: "whsec_" + btoa("someone-elses-secret") });
    expect((await s.t.fetch("/clerk/webhook", wrongSecret)).status).toBe(400);

    const tampered = await signedRequest(body);
    expect(
      (await s.t.fetch("/clerk/webhook", { ...tampered, body: body.replace("user_x", "user_y") }))
        .status,
    ).toBe(400);

    const unsigned = await s.t.fetch("/clerk/webhook", { method: "POST", body });
    expect(unsigned.status).toBe(400);

    const stale = await signedRequest(body, { timestamp: Math.floor(Date.now() / 1000) - 10 * 60 });
    expect((await s.t.fetch("/clerk/webhook", stale)).status).toBe(400);

    expect(await s.allUsers()).toHaveLength(0);
  });

  it("user.created makes the row once, and the first sign-in links to it and adds the app", async () => {
    const s = await setup();
    const event = { type: "user.created", data: clerkUser("user_hook") };
    expect((await send(s.t, event)).status).toBe(200);
    expect((await send(s.t, event)).status).toBe(200); // delivered twice

    let users = await s.allUsers();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      clerkUserId: "user_hook",
      email: "pat@example.com",
      name: "Pat Lee",
      createdVia: "clerk",
    });
    expect(users[0]!.createdApp).toBeUndefined();

    const as = s.asClerk("user_hook", { email: "pat@example.com", emailVerified: true });
    await as.mutation(api.users.ensureCurrentUser, { app: "infiniyoffs" });
    users = await s.allUsers();
    expect(users).toHaveLength(1);
    expect(users[0]!.createdApp).toBe("infiniyoffs");
  });

  it("user.created links an existing account by verified email", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "pat@example.com" });
    await s.givePassword(existing, "pat@example.com");
    await send(s.t, { type: "user.created", data: clerkUser("user_link") });
    expect((await s.getUser(existing))?.clerkUserId).toBe("user_link");
    expect(await s.allUsers()).toHaveLength(1);
    const rows = await s.convexAuthRows();
    expect(rows.accounts).toHaveLength(0);
    expect(rows.sessions).toHaveLength(0);
  });

  it("user.created doesn't link by an unverified email", async () => {
    const s = await setup();
    const existing = await s.insertUser({ email: "pat@example.com" });
    const data = clerkUser("user_unverified", {
      email_addresses: [
        { id: "idn_1", email_address: "pat@example.com", verification: { status: "unverified" } },
      ],
    });
    await send(s.t, { type: "user.created", data });
    expect((await s.getUser(existing))?.clerkUserId).toBeUndefined();
    expect(await s.allUsers()).toHaveLength(2);
  });

  it("user.updated carries an email and name change to the user and profile", async () => {
    const s = await setup();
    const userId = await s.insertUser({
      clerkUserId: "user_move",
      email: "old@example.com",
      name: "Old Name",
    });
    await s.t.run(async (ctx) =>
      ctx.db.insert("userProfiles", {
        userId,
        tokenIdentifier: `${CLERK_ISSUER}|user_move`,
        name: "Old Name",
        email: "old@example.com",
        role: "user",
        createdAt: 1,
      }),
    );
    const data = clerkUser("user_move", {
      first_name: "New",
      last_name: "Name",
      email_addresses: [
        { id: "idn_1", email_address: "New@Example.com", verification: { status: "verified" } },
      ],
    });
    await send(s.t, { type: "user.updated", data });

    expect(await s.getUser(userId)).toMatchObject({ email: "new@example.com", name: "New Name" });
    const profile = await s.t.run(async (ctx) =>
      ctx.db
        .query("userProfiles")
        .withIndex("by_user_id", (q) => q.eq("userId", userId))
        .unique(),
    );
    expect(profile).toMatchObject({ email: "new@example.com", name: "New Name" });
  });

  it("user.updated ignores an unverified new email", async () => {
    const s = await setup();
    const userId = await s.insertUser({ clerkUserId: "user_keep", email: "keep@example.com" });
    const data = clerkUser("user_keep", {
      email_addresses: [
        { id: "idn_1", email_address: "other@example.com", verification: { status: "unverified" } },
      ],
    });
    await send(s.t, { type: "user.updated", data });
    expect((await s.getUser(userId))?.email).toBe("keep@example.com");
  });

  it("user.deleted marks the user deleted and keeps their league", async () => {
    const s = await setup();
    const userId = await s.insertUser({ clerkUserId: "user_bye" });
    const leagueId = await s.t.run(async (ctx) =>
      ctx.db.insert("leagues", { ownerId: userId, name: "Kept", createdAt: 1 }),
    );

    await send(s.t, { type: "user.deleted", data: { id: "user_bye", object: "user", deleted: true } });
    await send(s.t, { type: "user.deleted", data: { id: "user_bye", object: "user", deleted: true } });

    const user = await s.getUser(userId);
    expect(user?.deletedAt).toEqual(expect.any(Number));
    expect(await s.whoAmI(s.asClerk("user_bye"))).toBeNull();
    expect(await s.t.run(async (ctx) => ctx.db.get(leagueId))).not.toBeNull();
  });

  it("answers 200 and changes nothing for events it doesn't handle", async () => {
    const s = await setup();
    const res = await send(s.t, { type: "session.created", data: { id: "sess_1" } });
    expect(res.status).toBe(200);
    expect(await s.allUsers()).toHaveLength(0);
  });
});

describe("verifySvixWebhook", () => {
  it("matches Svix's own documented example", async () => {
    // From Svix's verification docs/test suite.
    const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const id = "msg_p5jXN8AQM9LWM0D4loKWxJek";
    const timestamp = "1614265330";
    const body = '{"test": 2432232314}';
    expect(await svixSignature(secret, id, timestamp, body)).toBe(
      "g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    );
  });

  it("accepts any matching v1 entry while a secret is rotating", async () => {
    const body = "{}";
    const timestamp = "1700000000";
    const good = await svixSignature(WEBHOOK_SECRET, "msg_1", timestamp, body);
    await expect(
      verifySvixWebhook(
        WEBHOOK_SECRET,
        { id: "msg_1", timestamp, signature: `v1,bm90LWl0 v1,${good}` },
        body,
        1700000000 * 1000,
      ),
    ).resolves.toBeUndefined();
  });
});
