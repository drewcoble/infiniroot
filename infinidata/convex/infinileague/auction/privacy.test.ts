// Story 102: no query the Players, Bids or Results tabs call sends another
// team's max bid or drop list to the browser - not to another manager, not
// to the commissioner, and not after the run closes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import { HOUR, setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

type Auction = Awaited<ReturnType<typeof setupAuction>>;
type Viewer = Awaited<ReturnType<Auction["member"]>> | Auction["owner"];

// Every query InfiniFaab's bidding tabs call, as this viewer.
async function everyQuery(a: Auction, viewer: Viewer): Promise<string> {
  const seasonId = a.seasonId;
  const out: unknown[] = [
    await viewer.query(api.infinileague.auction.bids.getAuctionBoardState, { seasonId }),
    await viewer.query(api.infinileague.auction.bids.getBidsBoard, { seasonId }),
    await viewer.query(api.infinileague.auction.bids.getMyBids, { seasonId }),
    await viewer.query(api.infinileague.auction.bids.getAuctionDashboard, { seasonId }),
    await viewer.query(api.infinileague.auction.cycles.listResults, { seasonId }),
    await viewer.query(api.infinileague.auction.cycles.listRunReports, { seasonId }),
    await viewer.query(api.infinileague.auction.dropList.getMyDropList, { seasonId }),
    await viewer.query(api.infinileague.auction.participant.getMyParticipation, { seasonId }),
  ];
  return JSON.stringify(out);
}

// Exact number tokens, not digits inside a timestamp or an id.
function mentions(json: string, value: number): boolean {
  return new RegExp(`(?<![\\w.])${value}(?![\\w.])`).test(json);
}

// A (the commissioner's own team) leads player 1 at a $77 max over B's $50
// (price $51); B alone bids $63 on player 2 (price $1). Each team lists two
// drops; at close only the first one of each is used.
const A_MAX = 77;
const B_LOST_MAX = 50;
const B_WON_MAX = 63;
const A_USED = 9101;
const A_UNUSED = 9102;
const B_USED = 9201;
const B_UNUSED = 9202;

async function twoTeamsBidding() {
  const a = await setupAuction();
  await a.fillRoster("A", [A_USED, A_UNUSED]);
  await a.fillRoster("B", [B_USED, B_UNUSED]);
  await a.setDropList("A", [A_USED, A_UNUSED]);
  await a.setDropList("B", [B_USED, B_UNUSED]);
  await a.bid("A", 1, A_MAX);
  await a.bid("B", 1, B_LOST_MAX);
  await a.bid("B", 2, B_WON_MAX);
  expect(await a.board(1)).toMatchObject({ leader: "A", price: B_LOST_MAX + 1 });
  return a;
}

describe("privacy (story 102): max bids and drop lists", () => {
  it("while the run is open, no one sees another team's max or list", async () => {
    const a = await twoTeamsBidding();

    const asC = await everyQuery(a, await a.member("C"));
    for (const value of [A_MAX, B_LOST_MAX, B_WON_MAX, A_USED, A_UNUSED, B_USED, B_UNUSED]) {
      expect(mentions(asC, value), `C sees ${value}`).toBe(false);
    }

    const asCommissioner = await everyQuery(a, a.owner);
    for (const value of [B_LOST_MAX, B_WON_MAX, B_USED, B_UNUSED]) {
      expect(mentions(asCommissioner, value), `commissioner sees ${value}`).toBe(false);
    }
    // Their own team's are there.
    expect(mentions(asCommissioner, A_MAX)).toBe(true);

    const asB = await everyQuery(a, await a.member("B"));
    for (const value of [A_MAX, A_USED, A_UNUSED]) {
      expect(mentions(asB, value), `B sees ${value}`).toBe(false);
    }
  });

  it("after close, only the price and the drop each win used are public", async () => {
    const a = await twoTeamsBidding();
    await a.advance(25 * HOUR);
    expect((await a.cycle(a.weeklyCycleId)).status).toBe("closed");

    const asC = await everyQuery(a, await a.member("C"));
    for (const value of [A_MAX, B_LOST_MAX, B_WON_MAX, A_UNUSED, B_UNUSED]) {
      expect(mentions(asC, value), `C sees ${value}`).toBe(false);
    }
    // The moves themselves are public once the run closes.
    expect(mentions(asC, A_USED)).toBe(true);
    expect(mentions(asC, B_USED)).toBe(true);

    const asCommissioner = await everyQuery(a, a.owner);
    for (const value of [B_LOST_MAX, B_WON_MAX, B_UNUSED]) {
      expect(mentions(asCommissioner, value), `commissioner sees ${value}`).toBe(false);
    }

    const asB = await everyQuery(a, await a.member("B"));
    for (const value of [A_MAX, A_UNUSED]) {
      expect(mentions(asB, value), `B sees ${value}`).toBe(false);
    }
  });

  it("results carry each viewer's own max and outcome, and nobody else's", async () => {
    const a = await twoTeamsBidding();
    await a.advance(25 * HOUR);

    async function mine(viewer: Viewer) {
      const rows = await viewer.query(api.infinileague.auction.cycles.listResults, {
        seasonId: a.seasonId,
      });
      return Object.fromEntries(rows.map((row) => [row.fpid, row.mine]));
    }

    expect(await mine(await a.member("B"))).toEqual({
      1: { teamName: "B", maxBid: B_LOST_MAX, outcome: "lost" },
      2: { teamName: "B", maxBid: B_WON_MAX, outcome: "won" },
    });
    // The commissioner sees only their own team's bid, not B's.
    expect(await mine(a.owner)).toEqual({
      1: { teamName: "A", maxBid: A_MAX, outcome: "won" },
      2: null,
    });
    expect(await mine(await a.member("C"))).toEqual({ 1: null, 2: null });

    const rows = await a.owner.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
    const byFpid = Object.fromEntries(rows.map((row) => [row.fpid, row]));
    expect(byFpid[1]).toMatchObject({ cycleType: "weekly", bidCount: 2, price: B_LOST_MAX + 1 });
    expect(byFpid[2]).toMatchObject({ cycleType: "weekly", bidCount: 1, winnerTeamName: "B" });
  });

  it("a win that failed reads as failed for that team", async () => {
    const a = await setupAuction();
    await a.fillRoster("A", [A_USED]);
    await a.setDropList("A", [A_USED]);
    await a.bid("A", 1, 10);
    // The only listed player leaves A's roster before close.
    await a.fillRoster("A", [A_UNUSED]);
    await a.advance(25 * HOUR);

    const rows = await a.owner.query(api.infinileague.auction.cycles.listResults, {
      seasonId: a.seasonId,
    });
    expect(rows.find((row) => row.fpid === 1)?.mine).toEqual({
      teamName: "A",
      maxBid: 10,
      outcome: "failed",
    });
  });
});

describe("getMyDropList's FAAB figures (story 102)", () => {
  it("shows remaining FAAB, the maxes you're winning and the flagged part", async () => {
    const a = await setupAuction({ teams: { A: { waiverPosition: 1, faabUsed: 20 }, B: {} } });
    await a.fillRoster("A", [9101, 9102, 9104]);
    await a.setDropList("A", [9101, 9102, 9104]);
    await a.bid("A", 1, 30);
    await a.bid("A", 2, 12);
    // A bid A is losing doesn't count.
    await a.bid("B", 3, 9);
    await a.bid("A", 3, 5);
    // Two listed players leave the roster: two winning bids, one drop, so
    // the later bid is flagged.
    await a.fillRoster("A", [9101, 9103, 9105]);
    expect(await a.shortDrop("A", 2)).toBe(true);

    const list = await a.myDropList("A");
    expect(list).toMatchObject({ faabRemaining: 80, winningMaxTotal: 42, flaggedMaxTotal: 12 });
    expect(Object.fromEntries(list.bids.map((bid) => [bid.fpid, bid.maxBid]))).toEqual({
      1: 30,
      2: 12,
      3: 5,
    });
  });
});
