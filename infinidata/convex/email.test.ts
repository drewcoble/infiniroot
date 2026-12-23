import { convexTest } from "convex-test";
import resendTest from "@convex-dev/resend/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { resolveAlerts } from "./infinidraft/yahoo/alerts";
import schema from "./schema";
import { modules } from "./test.setup";

// Stories 177 and 178: internal.email.send renders, the Resend component
// queues and delivers, and the welcome email goes out once per new account.
// fetch is mocked, so this runs the component's real batching and retries.

type SentEmail = {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  reply_to?: string[];
};

let sent: SentEmail[];
let responses: Response[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("RESEND_FROM_EMAIL", "InfiniFantasy <hello@mail.infinifantasy.com>");
  vi.stubEnv("RESEND_REPLY_TO", "support@infinifantasy.com");
  vi.stubEnv("APP_BASE_URL", "https://draft.example.com");
  vi.stubEnv("APP_BASE_URL_INFINILEAGUE", "https://league.example.com/");
  vi.stubEnv("APP_BASE_URL_INFINIFAAB", "https://faab.example.com");
  vi.stubEnv("APP_BASE_URL_INFINIYOFFS", "https://yoffs.example.com");
  sent = [];
  // Queued responses for the next calls; after those, every call succeeds.
  responses = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails/batch");
      const next = responses.shift();
      if (next) return next;
      const batch = JSON.parse(init.body as string) as SentEmail[];
      sent.push(...batch);
      return Response.json({ data: batch.map((_, i) => ({ id: `re_${sent.length + i}` })) });
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const t = convexTest(schema, modules);
  resendTest.register(t);
  const insertUser = (fields: Record<string, unknown>) =>
    t.run(async (ctx) => ctx.db.insert("users", fields));
  const welcome = (userId: Id<"users">) =>
    t.mutation(internal.welcomeEmail.queueWelcomeEmail, { userId });
  const deliver = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, insertUser, welcome, deliver };
}

describe("welcome email", () => {
  it.each([
    ["infinidraft", "https://draft.example.com"],
    ["infinileague", "https://league.example.com"],
    ["infinifaab", "https://faab.example.com"],
    ["infiniyoffs", "https://yoffs.example.com"],
  ] as const)("names %s and links back to it", async (app, url) => {
    const { insertUser, welcome, deliver } = setup();
    const userId = await insertUser({ email: "drew@example.com", name: "Drew Coble", createdApp: app });
    await welcome(userId);
    await deliver();

    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email).toMatchObject({
      from: "InfiniFantasy <hello@mail.infinifantasy.com>",
      to: ["drew@example.com"],
      subject: `Welcome to ${app}`,
      reply_to: ["support@infinifantasy.com"],
    });
    expect(email!.html).toContain(`href="${url}"`);
    expect(email!.html).toContain("Hi <!-- -->Drew");
    expect(email!.text).toContain(`Open ${app}`);
    expect(email!.text).toContain("Just reply to this email");
    expect(email!.text).toContain("works in infinidraft, infinileague and infiniyoffs,");
  });

  it("uses the landing site when the account isn't tied to an app yet", async () => {
    const { insertUser, welcome, deliver } = setup();
    const userId = await insertUser({ email: "drew@example.com" });
    await welcome(userId);
    await deliver();

    expect(sent[0]!.subject).toBe("Welcome to infinifantasy");
    expect(sent[0]!.html).toContain('href="https://www.infinifantasy.com"');
    expect(sent[0]!.html).toContain("Hi <!-- -->there");
  });

  it("drops the reply line when no reply-to is set", async () => {
    vi.stubEnv("RESEND_REPLY_TO", "");
    const { insertUser, welcome, deliver } = setup();
    await welcome(await insertUser({ email: "drew@example.com", createdApp: "infinileague" }));
    await deliver();

    expect(sent[0]!.reply_to ?? []).toEqual([]);
    expect(sent[0]!.text).not.toContain("reply");
  });

  it("sends once however many times it's queued", async () => {
    const { insertUser, welcome, deliver } = setup();
    const userId = await insertUser({ email: "drew@example.com", createdApp: "infinileague" });
    await welcome(userId);
    await welcome(userId);
    await deliver();
    await welcome(userId);
    await deliver();

    expect(sent).toHaveLength(1);
  });

  it("skips accounts with no email or that were deleted", async () => {
    const { insertUser, welcome, deliver } = setup();
    await welcome(await insertUser({}));
    await welcome(await insertUser({ email: "gone@example.com", deletedAt: 1 }));
    await deliver();

    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("internal.email.send", () => {
  const welcomeTo = (to: string) => ({
    to,
    app: "infinileague" as const,
    message: { template: "welcome" as const, data: { name: null } },
    idempotencyKey: `test:${to}`,
  });

  it.each([429, 500])("retries after a Resend %i", async (status) => {
    const { t, deliver } = setup();
    responses.push(new Response("try again", { status }));
    await t.action(internal.email.send, welcomeTo("drew@example.com"));
    await deliver();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(1);
  });

  it("never sends to a suppressed address", async () => {
    const { t, deliver } = setup();
    await t.run(async (ctx) =>
      ctx.db.insert("emailSuppressions", { email: "bounced@example.com", reason: "bounced", createdAt: 0 }),
    );
    const emailId = await t.action(internal.email.send, welcomeTo(" Bounced@Example.com "));
    await deliver();

    expect(emailId).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails loudly without an API key on a cloud deployment", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("CONVEX_CLOUD_URL", "https://patient-vulture-800.convex.cloud");
    const { t } = setup();
    await expect(t.action(internal.email.send, welcomeTo("drew@example.com"))).rejects.toThrow(
      "RESEND_API_KEY is not set",
    );
  });

  it("only logs without an API key on a local backend", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const { t, deliver } = setup();
    expect(await t.action(internal.email.send, welcomeTo("drew@example.com"))).toBeNull();
    await deliver();

    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Yahoo reconnect alert", () => {
  // Story 513: the dead-token email goes through internal.email.send, so it
  // gets the do-not-send check. fetch only answers Resend's batch endpoint,
  // so a send through the old convex/lib/email.ts sender would fail here.
  const tokenFailed = (t: ReturnType<typeof setup>["t"], userId: Id<"users">) =>
    t.action(internal.infinidraft.yahoo.alerts.notifyTokenFailure, { userId });

  it("emails the commissioner the reconnect link", async () => {
    const { t, insertUser, deliver } = setup();
    const userId = await insertUser({ email: "commish@example.com" });
    await tokenFailed(t, userId);
    await deliver();

    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email).toMatchObject({
      from: "InfiniFantasy <hello@mail.infinifantasy.com>",
      to: ["commish@example.com"],
      subject: "Reconnect Yahoo to keep InfiniFaab running",
    });
    expect(email!.html).toContain('href="https://faab.example.com/?yahooReconnect=1"');
    expect(email!.text).toContain(
      "Your Yahoo connection stopped working, so InfiniFaab can't read your league until you reconnect.",
    );
    expect(email!.text).toContain("Reconnect Yahoo");
  });

  it("sends once per failure, and again after a reconnect and a new failure", async () => {
    const { t, insertUser, deliver } = setup();
    const userId = await insertUser({ email: "commish@example.com" });
    await tokenFailed(t, userId);
    await tokenFailed(t, userId);
    await deliver();
    expect(sent).toHaveLength(1);

    await t.run(async (ctx) => resolveAlerts(ctx, userId, { kind: "token_failed" }));
    await tokenFailed(t, userId);
    await deliver();
    expect(sent).toHaveLength(2);
  });

  it("skips an address on the do-not-send list and logs why, but still raises the alert", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { t, insertUser, deliver } = setup();
    await t.run(async (ctx) =>
      ctx.db.insert("emailSuppressions", { email: "commish@example.com", reason: "complained", createdAt: 0 }),
    );
    const userId = await insertUser({ email: "Commish@Example.com" });
    await tokenFailed(t, userId);
    await deliver();

    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Not sending yahooReconnect (yahooReconnect:"));
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("is on the do-not-send list because its owner marked our mail as spam."),
    );
    const alerts = await t.run(async (ctx) => ctx.db.query("yahooAlerts").collect());
    expect(alerts.map((row) => row.kind)).toEqual(["token_failed"]);
    log.mockRestore();
  });

  it("goes out without the button when the app's base URL isn't set", async () => {
    vi.stubEnv("APP_BASE_URL_INFINIFAAB", "");
    const { t, insertUser, deliver } = setup();
    await tokenFailed(t, await insertUser({ email: "commish@example.com" }));
    await deliver();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.html).not.toContain("yahooReconnect=1");
    expect(sent[0]!.text).not.toContain("Reconnect Yahoo");
  });

  it("sends nothing when the commissioner has no email", async () => {
    const { t, insertUser, deliver } = setup();
    await tokenFailed(t, await insertUser({}));
    await deliver();

    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("linkClerkUser", () => {
  const clerkUser = (clerkUserId: string, extra: { externalId?: string; email?: string } = {}) => ({
    type: "user.created" as const,
    user: {
      clerkUserId,
      externalId: extra.externalId ?? null,
      email: extra.email ?? `${clerkUserId}@example.com`,
      emailVerified: true,
      name: null,
    },
  });

  it("welcomes a brand-new account once, even when the webhook repeats", async () => {
    const { t, deliver } = setup();
    await t.mutation(internal.clerkUsers.applyClerkUserEvent, { event: clerkUser("user_new") });
    await t.mutation(internal.clerkUsers.applyClerkUserEvent, { event: clerkUser("user_new") });
    await deliver();

    expect(sent.map((e) => e.to)).toEqual([["user_new@example.com"]]);
  });

  it("doesn't welcome an existing account it links", async () => {
    const { t, insertUser, deliver } = setup();
    const importedId = await insertUser({ email: "imported@example.com" });
    await insertUser({ email: "existing@example.com" });
    await t.mutation(internal.clerkUsers.applyClerkUserEvent, {
      event: clerkUser("user_imported", { externalId: importedId, email: "imported@example.com" }),
    });
    await t.mutation(internal.clerkUsers.applyClerkUserEvent, {
      event: clerkUser("user_google", { email: "existing@example.com" }),
    });
    await deliver();

    expect(fetch).not.toHaveBeenCalled();
  });
});
