import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { internal } from "../../_generated/api";
import { GENERIC_LEAGUE_SETTINGS } from "../../genericLeague";
import { describeUnmatchedPlayers, extractRosterPlayers } from "./league";
import { findNodesByKey } from "./client";
import { transactionsResponse } from "./yahoo.fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { email: "commish@example.com" });
    const leagueId = await ctx.db.insert("leagues", { ownerId, name: "L", createdAt: 0 });
    return { ownerId, leagueId };
  });
  return { t, ...ids };
}

const openAlerts = (t: Awaited<ReturnType<typeof setup>>["t"]) =>
  t.run(async (ctx) => (await ctx.db.query("yahooAlerts").collect()).filter((a) => !a.resolvedAt));

describe("resolveFpidsByName + describeUnmatchedPlayers", () => {
  it("returns each match's input index so the misses can be named", async () => {
    const { t } = await setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("players", { fpid: 1, name: "Josh Allen", position: "QB", team: "BUF", updatedAt: 0 });
    });
    const players = [
      { name: "Josh Allen", position: "QB", teamAbbr: "Buf" },
      { name: "Nobody Known", position: "WR", teamAbbr: "Dal" },
      { name: "Some Defense", position: "DEF" },
    ];
    const resolved = await t.query(internal.infinidraft.yahoo.league.resolveFpidsByName, { players });
    expect(resolved).toEqual([{ fpid: 1, position: "QB", index: 0 }]);
    expect(describeUnmatchedPlayers(players, resolved)).toEqual([
      "Nobody Known (WR, Dal)",
      "Some Defense (DEF)",
    ]);
  });
});

describe("reportUnmatchedPlayers", () => {
  it("opens one alert per season+source, refreshes it, and closes it when everything matches", async () => {
    const { t, ownerId, leagueId } = await setup();
    const seasonId = await t.run(async (ctx) =>
      ctx.db.insert("seasons", {
        leagueId,
        year: "2026",
        teamCount: 12,
        salaryCap: GENERIC_LEAGUE_SETTINGS.salaryCap,
        scoring: GENERIC_LEAGUE_SETTINGS.scoring,
        rosterSlots: GENERIC_LEAGUE_SETTINGS.rosterSlots,
        flexPositions: GENERIC_LEAGUE_SETTINGS.flexPositions,
        superflexPositions: GENERIC_LEAGUE_SETTINGS.superflexPositions,
        createdAt: 0,
      }),
    );
    const report = (players: string[], source = "waivers") =>
      t.mutation(internal.infinidraft.yahoo.alerts.reportUnmatchedPlayers, {
        ownerId,
        seasonId,
        source,
        players,
      });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await report(["A (WR, Dal)", "B (RB, Buf)", "A (WR, Dal)"]);
    await report(["A (WR, Dal)"]);
    let open = await openAlerts(t);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "unmatched_players", source: "waivers", players: ["A (WR, Dal)"] });

    await report(["C (TE, Kc)"], "roster");
    expect(await openAlerts(t)).toHaveLength(2);

    await report([]);
    open = await openAlerts(t);
    expect(open.map((a) => a.source)).toEqual(["roster"]);
  });
});

describe("token failure", () => {
  // The email itself (sent through internal.email.send, story 513) is
  // covered in convex/email.test.ts; here it's just queued once.
  it("opens a reconnect alert, queues one email, and a reconnect resolves it", async () => {
    const { t, ownerId } = await setup();
    vi.stubEnv("APP_BASE_URL_INFINIFAAB", "https://faab.example.com/");

    await t.action(internal.infinidraft.yahoo.alerts.notifyTokenFailure, { userId: ownerId });
    await t.action(internal.infinidraft.yahoo.alerts.notifyTokenFailure, { userId: ownerId });

    const open = await openAlerts(t);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "token_failed", link: "https://faab.example.com/?yahooReconnect=1" });
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]!.args[0]).toMatchObject({
      to: "commish@example.com",
      app: "infinifaab",
      message: { template: "yahooReconnect", data: { link: "https://faab.example.com/?yahooReconnect=1" } },
      idempotencyKey: `yahooReconnect:${open[0]!._id}`,
    });

    await t.mutation(internal.infinidraft.yahoo.oauth.saveTokens, {
      userId: ownerId,
      accessToken: "a",
      refreshToken: "r",
      expiresAt: Date.now() + 3600_000,
    });
    expect(await openAlerts(t)).toHaveLength(0);
  });

  it("still records the alert when the email can't be sent", async () => {
    const { t, ownerId } = await setup();
    vi.stubEnv("RESEND_API_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await t.action(internal.infinidraft.yahoo.alerts.notifyTokenFailure, { userId: ownerId });
    expect(await openAlerts(t)).toHaveLength(1);
  });
});

describe("transactions fixture shape", () => {
  it("finds the dropped player in the documented add/drop shape", () => {
    const players = extractRosterPlayers(findNodesByKey(transactionsResponse, "player"));
    expect(players.map((p) => p.name)).toEqual(["Dropped Guy", "Added Guy"]);
  });
});
