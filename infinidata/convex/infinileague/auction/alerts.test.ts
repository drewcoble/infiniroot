import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import { ALERT_RETENTION_MS } from "../../lib/alerts";
import { MOVE_LATE_AFTER_MS } from "../../lib/moveChecks";
import { HOUR, MINUTE, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;
type Client = Auction["owner"];

// Runs the alert jobs the last mutations scheduled (convex-test's clock
// ticks a little per commit, so give them a second).
async function flush(a: Auction) {
  await a.advance(1000);
}

async function alerts(client: Client) {
  return await client.query(api.infinileague.auction.alerts.listMyAlerts, {});
}

async function summary(client: Client) {
  return await client.query(api.infinileague.auction.alerts.getMyAlertSummary, {});
}

async function kinds(client: Client) {
  return (await alerts(client)).map((alert) => alert.kind);
}

async function setup(opts: Parameters<typeof setupAuction>[0] = {}) {
  const a = await setupAuction(opts);
  await a.addPlayers({ 1: "Puka Nacua", 2: "Rome Odunze", 3: "Jaylen Waddle", 901: "Bench Guy" });
  // Each team's own manager. Team A is also the commissioner's own team.
  const managers = {
    A: await a.manager("A"),
    B: await a.manager("B"),
    C: await a.manager("C"),
  };
  return { a, managers };
}

describe("outbid alerts", () => {
  it("tells the old leader the public price and leader, never the new max", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 40);
    await flush(a);

    const [alert] = await alerts(managers.A);
    expect(alert).toMatchObject({
      kind: "outbid",
      urgent: true,
      link: { tab: "myBids", fpid: 1 },
      leagueName: "Test league",
      read: false,
    });
    expect(alert!.title).toBe("Outbid on Puka Nacua");
    expect(alert!.body).toContain("B now leads Puka Nacua at $6");
    expect(alert!.body).not.toContain("40");
    // The commissioner's own team is A, so the commissioner hears too.
    expect(await kinds(a.owner)).toEqual(["outbid"]);
    // The new leader and an uninvolved team hear nothing.
    expect(await alerts(managers.B)).toEqual([]);
    expect(await alerts(managers.C)).toEqual([]);
  });

  it("the leader raising its own max alerts no one", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 3);
    await a.bid("A", 1, 9);
    await flush(a);
    expect(await alerts(managers.A)).toEqual([]);
    expect(await alerts(managers.B)).toEqual([]);
  });

  it("outbid again on the same player refreshes one unread alert", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 10);
    await flush(a);
    await a.bid("A", 1, 20);
    await a.bid("B", 1, 30);
    await flush(a);

    const list = await alerts(managers.A);
    expect(list).toHaveLength(1);
    expect(list[0]!.body).toContain("at $21");

    // Once read, the next outbid is a new alert.
    await managers.A.mutation(api.infinileague.auction.alerts.markAlertRead, {
      alertId: list[0]!._id,
    });
    await a.bid("A", 1, 35);
    await a.bid("B", 1, 50);
    await flush(a);
    expect((await alerts(managers.A)).map((x) => x.read)).toEqual([false, true]);
  });

  it("a team that took the lead back before the job ran isn't alerted", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await flush(a);
    await a.t.mutation(internal.infinileague.auction.alerts.notifyOutbid, {
      cycleId: a.weeklyCycleId,
      fpid: 1,
      teamId: a.teams.A!,
    });
    expect(await alerts(managers.A)).toEqual([]);
  });

  it("applying a waiver to take a tie alerts the old leader", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 10);
    await a.bid("B", 1, 10);
    await flush(a);
    expect(await alerts(managers.A)).toEqual([]);
    await a.applyWaiver("B", 1);
    await flush(a);
    const [alert] = await alerts(managers.A);
    expect(alert).toMatchObject({ kind: "outbid" });
    expect(alert!.body).toContain("on waiver");
  });

  it("a user who turned outbid alerts off gets none", async () => {
    const { a, managers } = await setup();
    await managers.A.mutation(api.infinileague.auction.alerts.setAlertPref, {
      kind: "outbid",
      on: false,
    });
    expect(
      await managers.A.query(api.infinileague.auction.alerts.getMyAlertPrefs, {}),
    ).toEqual({ off: ["outbid"], isCommissioner: false });
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 10);
    await flush(a);
    expect(await alerts(managers.A)).toEqual([]);
    // Others on the team still get it.
    expect(await kinds(a.owner)).toEqual(["outbid"]);

    await managers.A.mutation(api.infinileague.auction.alerts.setAlertPref, {
      kind: "outbid",
      on: true,
    });
    expect(
      (await managers.A.query(api.infinileague.auction.alerts.getMyAlertPrefs, {}))?.off,
    ).toEqual([]);
  });
});

describe("invalid bid alerts", () => {
  async function flaggedBid() {
    const ctx = await setup();
    const { a } = ctx;
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("B", 1, 3);
    await a.bid("A", 1, 10);
    // 901 traded away on the platform: no drop left for the leading bid.
    await a.fillRoster("A", [903]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    await flush(a);
    return ctx;
  }

  it("tells the bidding team right away, in the user's words", async () => {
    const { managers } = await flaggedBid();
    const invalid = (await alerts(managers.A)).filter((x) => x.kind === "invalidBid");
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).toMatchObject({
      title: "Your bid on Puka Nacua is invalid",
      urgent: true,
      link: { tab: "myBids", fpid: 1 },
    });
    // The weekly run closes Monday Oct 5 at 1 PM ET; a failed win would
    // move to the next day's run.
    expect(invalid[0]!.body).toBe(
      "This bid is invalid because your team doesn't have a drop for it. " +
        "If it isn't fixed before the window closes, the move will fail and " +
        "Puka Nacua will go into the bid cycle for Tuesday. " +
        "Add a player to your drop list or open a roster spot to fix it.",
    );
  });

  it("goes only to the bidding team: other teams and their managers never see it", async () => {
    const { managers } = await flaggedBid();
    // B was outbid, so B hears that, and nothing about A's drops.
    expect(await kinds(managers.B)).toEqual(["outbid"]);
    expect(await alerts(managers.C)).toEqual([]);
  });

  it("a flag cleared before the job runs alerts no one", async () => {
    const { a, managers } = await setup();
    await a.fillRoster("A", [901, 902]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903, 902]);
    await a.setDropList("A", [902]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    await flush(a);
    expect((await alerts(managers.A)).filter((x) => x.kind === "invalidBid")).toEqual([]);
  });

  it("reminds again shortly before close if it still isn't fixed", async () => {
    const { a, managers } = await flaggedBid();
    // The 24-hour run's closing-soon job comes an hour before close.
    await a.advance(23 * HOUR);
    const list = await alerts(managers.A);
    expect(list.map((x) => x.title)).toEqual(
      expect.arrayContaining([
        "Still invalid: your bid on Puka Nacua",
        "Your bid on Puka Nacua is invalid",
        "The weekly run closes in about an hour",
      ]),
    );
  });
});

describe("clearing the invalid-bid alert (story 242)", () => {
  async function flagged(maxBid = 10) {
    const ctx = await setup(maxBid === 0 ? { settings: { startingBid: 0 } } : {});
    const { a } = ctx;
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, maxBid);
    // 901 traded away on the platform: no drop left for the leading bid.
    await a.fillRoster("A", [903]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    await flush(a);
    return ctx;
  }

  async function invalidAlerts(client: Client) {
    return (await alerts(client)).filter((x) => x.kind === "invalidBid");
  }

  it("a fixed bid's alert is marked read and says it's fixed", async () => {
    const { a, managers } = await flagged();
    expect((await summary(managers.A))?.urgent.map((x) => x.kind)).toEqual(["invalidBid"]);

    await a.setDropList("A", [903]);
    expect(await a.shortDrop("A", 1)).toBe(false);
    await flush(a);

    const [alert] = await invalidAlerts(managers.A);
    expect(alert).toMatchObject({
      read: true,
      title: "Fixed: your bid on Puka Nacua",
      body: "Your team has a drop for your bid on Puka Nacua now, so the bid is valid again.",
    });
    // Off the banner and out of the unread count, for every manager of A.
    expect(await summary(managers.A)).toMatchObject({ unreadCount: 0, urgent: [] });
    expect(await summary(a.owner)).toMatchObject({ unreadCount: 0, urgent: [] });
    // Other teams never had it and still don't.
    expect(await alerts(managers.B)).toEqual([]);
    expect(await alerts(managers.C)).toEqual([]);
    // No reminder at close for a fixed bid.
    await a.advance(23 * HOUR);
    expect((await invalidAlerts(managers.A)).map((x) => x.title)).toEqual([
      "Fixed: your bid on Puka Nacua",
    ]);
  });

  it("a fixed reminder is cleared too", async () => {
    const { a, managers } = await flagged();
    await a.advance(23 * HOUR);
    expect(await invalidAlerts(managers.A)).toHaveLength(2);
    await a.setDropList("A", [903]);
    await flush(a);
    const list = await invalidAlerts(managers.A);
    expect(list.map((x) => [x.title, x.read])).toEqual([
      ["Fixed: your bid on Puka Nacua", true],
      ["Fixed: your bid on Puka Nacua", true],
    ]);
  });

  it("a bid that loses the lead says it no longer needs a drop, without the new max", async () => {
    const { a, managers } = await flagged();
    await a.bid("B", 1, 40);
    expect(await a.shortDrop("A", 1)).toBe(false);
    await flush(a);
    const [alert] = await invalidAlerts(managers.A);
    expect(alert).toMatchObject({
      read: true,
      title: "No longer invalid: your bid on Puka Nacua",
    });
    expect(alert!.body).not.toContain("40");
    // The outbid alert still tells them they lost the lead.
    expect((await summary(managers.A))?.urgent.map((x) => x.kind)).toEqual(["outbid"]);
  });

  it("a canceled $0 bid's alert reads as cleared", async () => {
    const { a, managers } = await flagged(0);
    expect(await invalidAlerts(managers.A)).toHaveLength(1);
    await a.cancel("A", 1);
    await flush(a);
    const [alert] = await invalidAlerts(managers.A);
    expect(alert).toMatchObject({
      read: true,
      title: "No longer invalid: your bid on Puka Nacua",
      body: "Your bid on Puka Nacua isn't open anymore, so it doesn't need a drop.",
    });
  });

  it("a bid flagged again after a fix gets a new unread alert", async () => {
    const { a, managers } = await flagged();
    await a.setDropList("A", [903]);
    await flush(a);
    // 903 is gone too: flagged again.
    await a.fillRoster("A", [904]);
    expect(await a.shortDrop("A", 1)).toBe(true);
    await flush(a);
    const list = await invalidAlerts(managers.A);
    expect(list.map((x) => [x.title, x.read])).toEqual([
      ["Your bid on Puka Nacua is invalid", false],
      ["Fixed: your bid on Puka Nacua", true],
    ]);
  });

  it("an alert already read keeps its read time and still says it's fixed", async () => {
    const { a, managers } = await flagged();
    const [before] = await invalidAlerts(managers.A);
    await managers.A.mutation(api.infinileague.auction.alerts.markAlertRead, {
      alertId: before!._id,
    });
    await a.setDropList("A", [903]);
    await flush(a);
    const [after] = await invalidAlerts(managers.A);
    expect(after).toMatchObject({ read: true, title: "Fixed: your bid on Puka Nacua" });
  });
});

describe("closing soon", () => {
  it("an hour before close, every team with a bid in the run, once", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 10);
    await a.bid("A", 2, 3);
    await a.advance(22 * HOUR);
    expect((await alerts(managers.A)).filter((x) => x.kind === "closingSoon")).toEqual([]);

    await a.advance(HOUR);
    const [soon] = (await alerts(managers.A)).filter((x) => x.kind === "closingSoon");
    expect(soon).toMatchObject({ urgent: false, link: { tab: "myBids" } });
    expect(soon!.body).toContain("You have 2 bids in the weekly run");
    expect((await alerts(managers.B)).filter((x) => x.kind === "closingSoon")).toHaveLength(1);
    expect(await alerts(managers.C)).toEqual([]);

    // Running the job again doesn't repeat it.
    await a.t.mutation(internal.infinileague.auction.alerts.notifyClosingSoon, {
      cycleId: a.weeklyCycleId,
    });
    expect((await alerts(managers.A)).filter((x) => x.kind === "closingSoon")).toHaveLength(1);
  });

  it("a job that runs early does nothing", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.advance(22 * HOUR);
    await a.t.mutation(internal.infinileague.auction.alerts.notifyClosingSoon, {
      cycleId: a.weeklyCycleId,
    });
    expect(await alerts(managers.A)).toEqual([]);
  });
});

describe("results and the commissioner's run report", () => {
  it("each team that bid gets won, lost and the commissioner the report", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 10);
    await a.bid("A", 2, 3);
    await a.closeNow(a.weeklyCycleId);
    await flush(a);

    const [resultsA] = (await alerts(managers.A)).filter((x) => x.kind === "results");
    expect(resultsA).toMatchObject({
      title: "Results are in for the weekly run",
      link: { tab: "results" },
      urgent: false,
    });
    expect(resultsA!.body).toContain("Lost Puka Nacua to B at $6.");
    expect(resultsA!.body).toContain("Won Rome Odunze for $1, into an open roster spot.");
    // A's results never show B's max.
    expect(resultsA!.body).not.toContain("$10");

    const [resultsB] = (await alerts(managers.B)).filter((x) => x.kind === "results");
    expect(resultsB!.body).toContain("Won Puka Nacua for $6");
    expect(resultsB!.body).not.toContain("Rome Odunze");
    expect(await alerts(managers.C)).toEqual([]);

    // The commissioner: their own team's results and the run report.
    const ownerKinds = await kinds(a.owner);
    expect(ownerKinds).toEqual(expect.arrayContaining(["results", "runReport"]));
    const report = (await alerts(a.owner)).find((x) => x.kind === "runReport");
    expect(report).toMatchObject({ title: "The weekly run report is ready" });
    expect(report!.body).toContain("2 wins to apply.");
    // Team managers never get the commissioner's alerts.
    expect((await kinds(managers.B)).includes("runReport")).toBe(false);
  });

  it("a win that failed for lack of a drop: the reason to the team, generic to others", async () => {
    const { a, managers } = await setup();
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("B", 1, 6);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    await a.closeNow(a.weeklyCycleId);
    await flush(a);

    const [resultsA] = (await alerts(managers.A)).filter((x) => x.kind === "results");
    expect(resultsA!.body).toContain(
      "Your win on Puka Nacua failed: no drop was left. Puka Nacua moves to the Tuesday run.",
    );
    const [resultsB] = (await alerts(managers.B)).filter((x) => x.kind === "results");
    expect(resultsB!.body).toContain("No one won Puka Nacua. Puka Nacua moves to the Tuesday run.");
    expect(resultsB!.body).not.toContain("drop");

    const report = (await alerts(a.owner)).find((x) => x.kind === "runReport");
    expect(report!.body).toContain("0 wins to apply, 1 failed.");
    // Not a Yahoo league: no waiver dates to extend.
    expect((await kinds(a.owner)).includes("waiverExtension")).toBe(false);
  });

  it("on Yahoo, the commissioner is told to extend failed wins' waiver dates", async () => {
    const { a } = await setup();
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    });
    await a.fillRoster("A", [901]);
    await a.setDropList("A", [901]);
    await a.bid("A", 1, 10);
    await a.fillRoster("A", [903]);
    await a.closeNow(a.weeklyCycleId);
    await flush(a);

    const extend = (await alerts(a.owner)).find((x) => x.kind === "waiverExtension");
    expect(extend).toMatchObject({ title: "Extend waiver dates on Yahoo" });
    // Yahoo's weekly run: Tuesday 11:59 PM Pacific, shown in league time.
    expect(extend!.body).toBe(
      "Puka Nacua has a failed win and moves to the Tuesday run. Extend the player's " +
        "waiver date on Yahoo before Yahoo's weekly waiver run (Wednesday 2:59 AM EDT).",
    );
  });

  it("a run nobody bid in sends nothing", async () => {
    const { a, managers } = await setup();
    await a.closeNow(a.weeklyCycleId);
    await flush(a);
    expect(await alerts(a.owner)).toEqual([]);
    expect(await alerts(managers.A)).toEqual([]);
  });
});

describe("moves not done on Yahoo", () => {
  it("tells the commissioner once when a win's move turns late", async () => {
    const a = await setupAuction({ weeklyMinutes: 60, settings: { enabled: true } });
    await a.addPlayers({ 1: "Puka Nacua" });
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
      let n = 1;
      for (const teamId of Object.values(a.teams)) {
        await ctx.db.patch(teamId, { yahooTeamKey: `461.l.1.t.${n++}` });
      }
    });
    await a.bid("A", 1, 20);
    await a.advance(HOUR);
    const poll = async () =>
      await a.t.mutation(internal.infinileague.auction.moveChecks.processPlatformMoves, {
        seasonId: a.seasonId,
        provider: "yahoo",
        transactions: [],
      });
    vi.advanceTimersByTime(MOVE_LATE_AFTER_MS + MINUTE);
    await poll();
    await flush(a);
    await poll();
    await flush(a);

    const late = (await alerts(a.owner)).filter((x) => x.kind === "movesNotDone");
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ title: "Move not done on Yahoo: Puka Nacua" });
    expect(late[0]!.body).toBe(
      "A's win on Puka Nacua for $1 isn't done on Yahoo yet: add Puka Nacua for A on Yahoo.",
    );
  });
});

describe("the bell", () => {
  it("counts unread alerts, shows urgent ones for the banner, and marks read", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("A", 2, 5);
    await a.bid("B", 1, 10);
    await a.bid("B", 2, 10);
    await flush(a);
    await a.closeNow(a.weeklyCycleId);
    await flush(a);

    const before = await summary(managers.A);
    expect(before).toMatchObject({ unreadCount: 3, more: false });
    expect(before!.urgent.map((x) => x.kind)).toEqual(["outbid", "outbid"]);

    const [first] = before!.urgent;
    await managers.A.mutation(api.infinileague.auction.alerts.markAlertRead, {
      alertId: first!._id,
    });
    expect((await summary(managers.A))!.unreadCount).toBe(2);

    // Another user can't mark it.
    await expect(
      managers.B.mutation(api.infinileague.auction.alerts.markAlertRead, { alertId: first!._id }),
    ).rejects.toThrow("Alert not found.");

    expect(
      await managers.A.mutation(api.infinileague.auction.alerts.markAllAlertsRead, {}),
    ).toEqual({ more: false });
    expect(await summary(managers.A)).toMatchObject({ unreadCount: 0, urgent: [] });
  });

  it("signed out: no summary, no list", async () => {
    const { a } = await setup();
    expect(await a.t.query(api.infinileague.auction.alerts.getMyAlertSummary, {})).toBeNull();
    expect(await a.t.query(api.infinileague.auction.alerts.listMyAlerts, {})).toEqual([]);
  });

  it("commissioners see the commissioner kinds in their settings", async () => {
    const { a } = await setup();
    expect(await a.owner.query(api.infinileague.auction.alerts.getMyAlertPrefs, {})).toEqual({
      off: [],
      isCommissioner: true,
    });
  });
});

describe("retention", () => {
  it("deletes alerts older than the retention window", async () => {
    const { a, managers } = await setup();
    await a.bid("A", 1, 5);
    await a.bid("B", 1, 10);
    await flush(a);
    expect(await alerts(managers.A)).toHaveLength(1);

    vi.advanceTimersByTime(ALERT_RETENTION_MS - HOUR);
    expect(
      await a.t.mutation(internal.infinileague.auction.alerts.purgeOldAlerts, {}),
    ).toEqual({ deleted: 0 });
    vi.advanceTimersByTime(2 * HOUR);
    // A's manager's and the commissioner's (A is the commissioner's team).
    expect(
      await a.t.mutation(internal.infinileague.auction.alerts.purgeOldAlerts, {}),
    ).toEqual({ deleted: 2 });
    expect(await alerts(managers.A)).toEqual([]);
  });
});
