import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../../_generated/api";
import { playerMatchFields } from "../../playerNameMatch";
import { HOUR, MINUTE, setupAuction, T0 } from "../../infinileague/auction/auction.testkit";

// Story 201: the transactions poll (drops.ts's detectDropsAllSeasons) reads
// each Yahoo transaction once. A dropped player who didn't match an fpid
// then must still start his drop auction once he matches, while Yahoo
// still lists the transaction - and the unmatched-players alert follows.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type FeedPlayer = {
  key: string;
  name: string;
  position: string;
  team: string;
  data: Record<string, string>;
};
type FeedTxn = { key: string; at: number; players: FeedPlayer[] };

// Yahoo's documented transactions shape (see transactions.test.ts).
function feedJson(txns: FeedTxn[]) {
  const transactions: Record<string, unknown> = { count: txns.length };
  txns.forEach((txn, i) => {
    const players: Record<string, unknown> = { count: txn.players.length };
    txn.players.forEach((p, j) => {
      players[String(j)] = {
        player: [
          [
            { player_key: p.key },
            { name: { full: p.name } },
            { editorial_team_abbr: p.team },
            { display_position: p.position },
          ],
          { transaction_data: [p.data] },
        ],
      };
    });
    transactions[String(i)] = {
      transaction: [
        {
          transaction_key: txn.key,
          type: "add/drop",
          status: "successful",
          timestamp: String(Math.floor(txn.at / 1000)),
        },
        { players },
      ],
    };
  });
  return { fantasy_content: { league: [{ league_key: "461.l.1" }, { transactions }] } };
}

const dropOf = (name: string, key: string): FeedPlayer => ({
  key,
  name,
  position: "RB",
  team: "Dal",
  data: { type: "drop", source_type: "team", source_team_key: "461.l.1.t.1" },
});
const waiverAddOf = (name: string, key: string): FeedPlayer => ({
  key,
  name,
  position: "WR",
  team: "Dal",
  data: {
    type: "add",
    source_type: "waivers",
    destination_type: "team",
    destination_team_key: "461.l.1.t.2",
  },
});

async function setup() {
  const a = await setupAuction({
    weeklyMinutes: null,
    settings: { enabled: true, enabledAt: T0 },
  });
  const ownerId = await a.t.run(async (ctx) => {
    await ctx.db.patch(a.seasonId, { yahooLeagueKey: "461.l.1" });
    let n = 1;
    for (const teamId of Object.values(a.teams)) {
      await ctx.db.patch(teamId, { yahooTeamKey: `461.l.1.t.${n++}` });
    }
    const season = (await ctx.db.get(a.seasonId))!;
    const league = (await ctx.db.get(season.leagueId))!;
    await ctx.db.insert("yahooOAuthTokens", {
      userId: league.ownerId,
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: T0 + 365 * 24 * HOUR,
      updatedAt: T0,
    });
    return league.ownerId;
  });

  // What Yahoo lists right now - tests change it between polls.
  let feed: FeedTxn[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      if (url.includes("/state/nfl")) {
        return json({ season: "2026", season_type: "regular", week: 5 });
      }
      if (url.includes("/transactions;count=50")) {
        return json(feedJson(feed));
      }
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }),
  );

  async function addPlayer(fpid: number, name: string, position: "RB" | "WR") {
    await a.t.run(async (ctx) => {
      await ctx.db.insert("players", {
        fpid,
        name,
        position,
        team: "DAL",
        ...playerMatchFields(name),
        updatedAt: 0,
      });
    });
  }

  async function poll(txns: FeedTxn[]) {
    feed = txns;
    vi.advanceTimersByTime(20 * MINUTE);
    await a.t.action(internal.infinileague.auction.drops.detectDropsAllSeasons, {});
  }

  async function processedDrop(transactionId: string, fpid: number) {
    return await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionProcessedDrops")
        .withIndex("by_season_transaction_fpid", (q) =>
          q.eq("seasonId", a.seasonId).eq("transactionId", transactionId).eq("fpid", fpid),
        )
        .first(),
    );
  }

  async function logged(transactionId: string) {
    return await a.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionProcessedMoves")
        .withIndex("by_season_transaction", (q) =>
          q.eq("seasonId", a.seasonId).eq("transactionId", transactionId),
        )
        .first(),
    );
  }

  // The open unmatched-players alert for the transactions poll, if any.
  async function unmatchedAlert() {
    return await a.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("yahooAlerts")
        .withIndex("by_owner_open", (q) =>
          q.eq("ownerId", ownerId).eq("dismissedAt", undefined).eq("resolvedAt", undefined),
        )
        .collect();
      return (
        rows.find(
          (row) =>
            row.kind === "unmatched_players" &&
            row.seasonId === a.seasonId &&
            row.source === "transactions",
        ) ?? null
      );
    });
  }

  async function claimCount() {
    return await a.t.run(
      async (ctx) =>
        (
          await ctx.db
            .query("faAuctionPlatformClaims")
            .withIndex("by_season_dismissed", (q) => q.eq("seasonId", a.seasonId))
            .collect()
        ).length,
    );
  }

  return {
    ...a,
    addPlayer,
    poll,
    processedDrop,
    logged,
    unmatchedAlert,
    claimCount,
  };
}

describe("Yahoo drops whose player didn't match (story 201)", () => {
  it("starts the drop once the player matches, and clears the alert", async () => {
    const a = await setup();
    await a.addPlayer(20, "Added Guy", "WR");
    const txn: FeedTxn = {
      key: "461.l.1.tr.1",
      at: Date.now() + 5 * MINUTE,
      players: [waiverAddOf("Added Guy", "461.p.20"), dropOf("Mystery Guy", "461.p.30")],
    };

    await a.poll([txn]);
    // Read once: the add went to the move check, the drop waits for a match.
    expect(await a.logged("yahoo:461.l.1.tr.1")).toMatchObject({ unmatchedPlayers: true });
    expect(await a.claimCount()).toBe(1);
    expect(await a.processedDrop("yahoo:461.l.1.tr.1", 30)).toBeNull();
    expect((await a.unmatchedAlert())?.players).toEqual(["Mystery Guy (RB, Dal)"]);

    // Still unmatched: retried again, nothing changes.
    await a.poll([txn]);
    expect(await a.logged("yahoo:461.l.1.tr.1")).toMatchObject({ unmatchedPlayers: true });
    expect(await a.unmatchedAlert()).not.toBeNull();

    // The players table catches up: the next poll starts his drop.
    await a.addPlayer(30, "Mystery Guy", "RB");
    await a.poll([txn]);
    expect(await a.processedDrop("yahoo:461.l.1.tr.1", 30)).not.toBeNull();
    expect((await a.logged("yahoo:461.l.1.tr.1"))?.unmatchedPlayers).toBeUndefined();
    expect(await a.unmatchedAlert()).toBeNull();
    // The move check read the transaction only once.
    expect(await a.claimCount()).toBe(1);
  });

  it("gives up once Yahoo no longer lists the transaction", async () => {
    const a = await setup();
    const old: FeedTxn = {
      key: "461.l.1.tr.1",
      at: Date.now() + 5 * MINUTE,
      players: [dropOf("Mystery Guy", "461.p.30")],
    };
    await a.poll([old]);
    expect(await a.unmatchedAlert()).not.toBeNull();

    // It scrolled out of Yahoo's 50 newest: the flag and the alert clear,
    // and a later match doesn't bring the old drop back.
    await a.poll([]);
    expect((await a.logged("yahoo:461.l.1.tr.1"))?.unmatchedPlayers).toBeUndefined();
    expect(await a.unmatchedAlert()).toBeNull();
    await a.addPlayer(30, "Mystery Guy", "RB");
    await a.poll([]);
    expect(await a.processedDrop("yahoo:461.l.1.tr.1", 30)).toBeNull();
  });

  it("clears the alert on a poll with no new transactions", async () => {
    const a = await setup();
    const txn: FeedTxn = {
      key: "461.l.1.tr.1",
      at: Date.now() + 5 * MINUTE,
      players: [waiverAddOf("Late Add", "461.p.40")],
    };
    await a.poll([txn]);
    expect((await a.unmatchedAlert())?.players).toEqual(["Late Add (WR, Dal)"]);

    await a.addPlayer(40, "Late Add", "WR");
    await a.poll([txn]);
    expect(await a.unmatchedAlert()).toBeNull();
    expect((await a.logged("yahoo:461.l.1.tr.1"))?.unmatchedPlayers).toBeUndefined();
  });

  it("logs a fully matched transaction without a retry flag", async () => {
    const a = await setup();
    await a.addPlayer(30, "Known Guy", "RB");
    const txn: FeedTxn = {
      key: "461.l.1.tr.1",
      at: Date.now() + 5 * MINUTE,
      players: [dropOf("Known Guy", "461.p.30")],
    };
    await a.poll([txn]);
    expect(await a.processedDrop("yahoo:461.l.1.tr.1", 30)).not.toBeNull();
    const row = await a.logged("yahoo:461.l.1.tr.1");
    expect(row).not.toBeNull();
    expect(row?.unmatchedPlayers).toBeUndefined();
    expect(await a.unmatchedAlert()).toBeNull();
  });
});
