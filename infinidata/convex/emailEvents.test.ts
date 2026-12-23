import { convexTest } from "convex-test";
import resendTest from "@convex-dev/resend/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";
import { svixSignature } from "./lib/svixWebhook";
import { EMAIL_EVENT_RETENTION_MS } from "./emailEvents";

// Story 179: Resend's delivery events come in at /resend/webhook, a hard
// bounce or a spam complaint puts the address on the do-not-send list, and
// internal.email.send skips it from then on. fetch is mocked, so this runs
// the Resend component's real queue, webhook handling and callback.

const WEBHOOK_SECRET = "whsec_" + btoa("a-resend-signing-secret-32-bytes");
const DAY = 24 * 60 * 60 * 1000;

let resendIds: string[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("RESEND_FROM_EMAIL", "InfiniFantasy <hello@mail.infinifantasy.com>");
  vi.stubEnv("APP_BASE_URL_INFINILEAGUE", "https://league.example.com");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", WEBHOOK_SECRET);
  resendIds = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const batch = JSON.parse(init.body as string) as unknown[];
      const data = batch.map(() => {
        const id = `re_${resendIds.length + 1}`;
        resendIds.push(id);
        return { id };
      });
      return Response.json({ data });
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
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const sendTo = async (to: string, key: string) => {
    const id = await t.action(internal.email.send, {
      to,
      app: "infinileague",
      message: { template: "welcome", data: { name: null } },
      idempotencyKey: key,
    });
    await settle();
    return id;
  };
  const suppressions = () => t.run((ctx) => ctx.db.query("emailSuppressions").collect());
  const events = () => t.run((ctx) => ctx.db.query("emailEvents").collect());
  return { t, settle, sendTo, suppressions, events };
}

function resendEvent(
  type: string,
  resendId: string,
  to: string | string[],
  extra: Record<string, unknown> = {},
) {
  return {
    type,
    created_at: "2027-09-08T12:00:00.000Z",
    data: {
      created_at: "2027-09-08T11:59:00.000Z",
      email_id: resendId,
      from: "InfiniFantasy <hello@mail.infinifantasy.com>",
      to,
      subject: "Welcome",
      ...extra,
    },
  };
}

const hardBounce = { bounce: { message: "No such user", type: "Permanent", subType: "General" } };
const softBounce = { bounce: { message: "Mailbox full", type: "Transient", subType: "MailboxFull" } };

async function signed(body: string, { secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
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

async function post(s: ReturnType<typeof setup>, event: unknown) {
  const res = await s.t.fetch("/resend/webhook", await signed(JSON.stringify(event)));
  await s.settle();
  return res;
}

describe("Resend webhook", () => {
  it("puts a hard-bouncing address on the do-not-send list, and the next send skips it", async () => {
    const s = setup();
    await s.sendTo("Drew@Example.com", "first");
    expect(fetch).toHaveBeenCalledTimes(1);
    const log = vi.spyOn(console, "log");

    const res = await post(s, resendEvent("email.bounced", resendIds[0]!, ["drew@example.com"], hardBounce));
    expect(res.status).toBe(200);

    expect(await s.suppressions()).toEqual([
      expect.objectContaining({ email: "drew@example.com", reason: "bounced" }),
    ]);
    expect(await s.events()).toEqual([
      expect.objectContaining({
        email: "drew@example.com",
        type: "bounced",
        bounce: { type: "Permanent", subType: "General" },
        resendId: resendIds[0],
      }),
    ]);

    expect(await s.sendTo("drew@example.com", "second")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "Not sending welcome (second): the address is on the do-not-send list because it hard-bounced before.",
    );
  });

  it("puts a complaining address on the list", async () => {
    const s = setup();
    await s.sendTo("pat@example.com", "first");
    await post(s, resendEvent("email.complained", resendIds[0]!, ["pat@example.com"]));

    expect(await s.suppressions()).toEqual([
      expect.objectContaining({ email: "pat@example.com", reason: "complained" }),
    ]);
    expect(await s.events()).toEqual([expect.objectContaining({ type: "complained" })]);
    expect(await s.sendTo("pat@example.com", "second")).toBeNull();
  });

  it("records a soft bounce and a delivery without stopping mail", async () => {
    const s = setup();
    await s.sendTo("pat@example.com", "first");
    await post(s, resendEvent("email.delivered", resendIds[0]!, ["pat@example.com"]));
    await post(s, resendEvent("email.bounced", resendIds[0]!, ["pat@example.com"], softBounce));

    expect((await s.events()).map((e) => e.type)).toEqual(["delivered", "bounced"]);
    expect(await s.suppressions()).toEqual([]);
    expect(await s.sendTo("pat@example.com", "second")).not.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("writes one list row however many times an address bounces, and keeps a hand-added reason", async () => {
    const s = setup();
    await s.t.run((ctx) =>
      ctx.db.insert("emailSuppressions", { email: "kim@example.com", reason: "manual", createdAt: 0 }),
    );
    await s.sendTo("drew@example.com", "a");
    await s.sendTo("drew@example.com", "b");
    await post(s, resendEvent("email.bounced", resendIds[0]!, ["drew@example.com"], hardBounce));
    await post(s, resendEvent("email.bounced", resendIds[1]!, ["drew@example.com"], hardBounce));

    const rows = await s.suppressions();
    expect(rows.map((r) => [r.email, r.reason])).toEqual([
      ["kim@example.com", "manual"],
      ["drew@example.com", "bounced"],
    ]);
    expect(await s.events()).toHaveLength(2);
  });

  it("ignores event types we don't keep, and email the component didn't send", async () => {
    const s = setup();
    await s.sendTo("pat@example.com", "first");
    await post(s, resendEvent("email.sent", resendIds[0]!, ["pat@example.com"]));
    await post(s, resendEvent("email.opened", resendIds[0]!, ["pat@example.com"], {
      open: { ipAddress: "1.2.3.4", timestamp: "2027-09-08T12:00:00.000Z", userAgent: "x" },
    }));
    const unknown = await post(s, resendEvent("email.bounced", "re_someone_else", ["other@example.com"], hardBounce));
    const junk = await post(s, { type: "contact.created", data: {} });

    expect(unknown.status).toBe(200);
    expect(junk.status).toBe(200);
    expect(await s.events()).toEqual([]);
    expect(await s.suppressions()).toEqual([]);
  });

  it("rejects a bad signature, a missing one, and an old timestamp", async () => {
    const s = setup();
    await s.sendTo("drew@example.com", "first");
    const body = JSON.stringify(resendEvent("email.bounced", resendIds[0]!, ["drew@example.com"], hardBounce));

    const wrongSecret = await signed(body, { secret: "whsec_" + btoa("someone-elses-secret") });
    expect((await s.t.fetch("/resend/webhook", wrongSecret)).status).toBe(400);

    const unsigned = { method: "POST", headers: { "content-type": "application/json" }, body };
    expect((await s.t.fetch("/resend/webhook", unsigned)).status).toBe(400);

    const stale = await signed(body, { timestamp: Math.floor(Date.now() / 1000) - 60 * 60 });
    expect((await s.t.fetch("/resend/webhook", stale)).status).toBe(400);

    const tampered = await signed(body);
    tampered.body = body.replace("drew@example.com", "kim@example.com");
    expect((await s.t.fetch("/resend/webhook", tampered)).status).toBe(400);

    await s.settle();
    expect(await s.events()).toEqual([]);
    expect(await s.suppressions()).toEqual([]);
  });

  it("answers 503 until the signing secret is set", async () => {
    const s = setup();
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    const res = await s.t.fetch(
      "/resend/webhook",
      await signed(JSON.stringify(resendEvent("email.delivered", "re_1", ["drew@example.com"]))),
    );
    expect(res.status).toBe(503);
  });
});

describe("email event cleanup", () => {
  it("deletes events past 90 days 100 at a time and keeps newer ones", async () => {
    const { t, settle, events } = setup();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let i = 0; i < 230; i++) {
        await ctx.db.insert("emailEvents", {
          email: `old${i}@example.com`,
          type: "delivered",
          resendId: `re_old_${i}`,
          createdAt: now - EMAIL_EVENT_RETENTION_MS - DAY,
        });
      }
      await ctx.db.insert("emailEvents", {
        email: "new@example.com",
        type: "delivered",
        resendId: "re_new",
        createdAt: now - EMAIL_EVENT_RETENTION_MS + DAY,
      });
    });

    const first = await t.mutation(internal.emailEvents.purgeOldEmailEvents, {});
    expect(first.deleted).toBe(100);
    await settle();

    expect((await events()).map((e) => e.resendId)).toEqual(["re_new"]);
  });

  it("leaves the do-not-send list alone", async () => {
    const { t, suppressions } = setup();
    await t.run((ctx) =>
      ctx.db.insert("emailSuppressions", { email: "drew@example.com", reason: "bounced", createdAt: 0 }),
    );
    await t.mutation(internal.emailEvents.purgeOldEmailEvents, {});
    expect(await suppressions()).toHaveLength(1);
  });
});
