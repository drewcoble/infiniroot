import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import { HOUR, setupAuction, type AuctionSetup } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

async function setupTrades(opts: AuctionSetup = {}) {
  const a = await setupAuction({
    ...opts,
    settings: opts.settings === null ? null : { faabTradesAllowed: true, ...opts.settings },
  });

  async function trade(from: string, to: string, amount: number, note = "Traded for a pick") {
    return await a.owner.mutation(api.infinileague.auction.faabTrades.recordFaabTrade, {
      seasonId: a.seasonId,
      fromTeamId: a.teams[from]!,
      toTeamId: a.teams[to]!,
      amount,
      note,
    });
  }

  async function faabLedger(team: string) {
    return (await a.owner.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
      teamId: a.teams[team]!,
    }))!;
  }

  async function dashboard(team: string) {
    const rows = await a.owner.query(api.infinileague.auction.bids.getAuctionDashboard, {
      seasonId: a.seasonId,
    });
    return rows.find((row) => row.teamId === a.teams[team])!.faabRemaining;
  }

  async function trades(since?: number) {
    return await a.owner.query(api.infinileague.auction.faabTrades.listFaabTrades, {
      seasonId: a.seasonId,
      ...(since !== undefined ? { since } : {}),
    });
  }

  async function setMode(faabMode: "infinifaab" | "mirrored") {
    await a.owner.mutation(api.infinileague.auction.settings.setFaabMode, {
      seasonId: a.seasonId,
      faabMode,
    });
  }

  return { ...a, trade, faabLedger, dashboard, trades, setMode };
}

describe("recordFaabTrade", () => {
  it("moves the amount from one team to the other in one entry both teams see", async () => {
    const a = await setupTrades();
    await a.trade("A", "B", 30, "A's 2nd round pick deal");

    expect((await a.faabLedger("A")).remaining).toBe(70);
    expect((await a.faabLedger("B")).remaining).toBe(130);
    expect(await a.dashboard("A")).toBe(70);
    expect(await a.dashboard("B")).toBe(130);

    expect((await a.faabLedger("A")).entries[0]).toMatchObject({
      kind: "trade",
      amount: -30,
      note: "A's 2nd round pick deal",
      counterpartyTeamName: "B",
    });
    expect((await a.faabLedger("B")).entries[0]).toMatchObject({
      kind: "trade",
      amount: 30,
      note: "A's 2nd round pick deal",
      counterpartyTeamName: "A",
    });

    const rows = await a.trades();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      fromTeamName: "A",
      toTeamName: "B",
      amount: 30,
      note: "A's 2nd round pick deal",
    });

    // Both sides point at the one trade.
    const sides = [...(await a.ledger("A")), ...(await a.ledger("B"))];
    expect(sides).toHaveLength(2);
    expect(new Set(sides.map((side) => side.tradeId))).toEqual(new Set([rows[0]!.id]));
  });

  it("feeds placeBid's cap: the receiving team can bid the dollars it got", async () => {
    const a = await setupTrades();
    await a.trade("A", "B", 25);
    await expect(a.bid("B", 1, 126)).rejects.toThrow("more than your $125 remaining");
    await a.bid("B", 1, 125);
    await expect(a.bid("A", 2, 76)).rejects.toThrow("more than your $75 remaining");
  });

  it("can't leave the giving team below the dollars held by bids it's winning", async () => {
    const a = await setupTrades();
    await a.bid("A", 1, 60);
    await a.bid("B", 2, 10);

    const refusal = a.trade("A", "C", 50);
    await expect(refusal).rejects.toThrow("held by bids it's winning");
    // The refusal never names the held amount (A's max).
    await expect(refusal).rejects.not.toThrow("60");
    expect((await a.faabLedger("A")).remaining).toBe(100);
    expect((await a.faabLedger("C")).remaining).toBe(100);
    expect(await a.trades()).toEqual([]);

    await a.trade("A", "C", 40);
    expect((await a.faabLedger("A")).remaining).toBe(60);
  });

  it("counts every open run, not just the weekly one", async () => {
    const a = await setupTrades();
    const dailyId = await a.openDailyCycle([5], 60);
    expect(dailyId).toBeTruthy();
    await a.bid("A", 1, 30);
    await a.bid("A", 5, 30);
    await expect(a.trade("A", "B", 41)).rejects.toThrow("held by bids it's winning");
    await a.trade("A", "B", 40);
  });

  it("holds nothing for a bid that isn't winning", async () => {
    const a = await setupTrades();
    await a.bid("A", 1, 30);
    await a.bid("B", 1, 50);
    await a.trade("A", "C", 100);
    expect((await a.faabLedger("A")).remaining).toBe(0);
  });

  it("frees the held dollars once the run closes, leaving the price paid", async () => {
    const a = await setupTrades({ weeklyMinutes: 60 });
    await a.bid("A", 1, 60);
    await a.bid("B", 1, 20);
    await expect(a.trade("A", "C", 50)).rejects.toThrow("held by bids it's winning");
    await a.advance(HOUR);
    // A won at $21 - $79 left, nothing held.
    expect((await a.faabLedger("A")).remaining).toBe(79);
    await a.trade("A", "C", 79);
    expect((await a.faabLedger("A")).remaining).toBe(0);
  });

  it("can't take the giving team below $0", async () => {
    const a = await setupTrades({ teams: { A: { faabUsed: 90 }, B: {} } });
    await expect(a.trade("A", "B", 11)).rejects.toThrow("has $10 left");
    await a.trade("A", "B", 10);
    expect((await a.faabLedger("A")).remaining).toBe(0);
    expect((await a.faabLedger("B")).remaining).toBe(110);
  });

  it("refuses $0, fractions, a missing note and the same team twice", async () => {
    const a = await setupTrades();
    await expect(a.trade("A", "B", 0)).rejects.toThrow("at least $1");
    await expect(a.trade("A", "B", -5)).rejects.toThrow("at least $1");
    await expect(a.trade("A", "B", 2.5)).rejects.toThrow("whole dollar");
    await expect(a.trade("A", "B", 5, "   ")).rejects.toThrow("Add a note");
    await expect(a.trade("A", "B", 5, "x".repeat(201))).rejects.toThrow("200 characters");
    await expect(a.trade("A", "A", 5)).rejects.toThrow("two different teams");
    expect(await a.trades()).toEqual([]);
  });

  it("is refused while the league's setting is off (the default)", async () => {
    const a = await setupTrades({ settings: { faabTradesAllowed: false } });
    await expect(a.trade("A", "B", 5)).rejects.toThrow("turned off");

    const none = await setupTrades({ settings: null });
    await expect(none.trade("A", "B", 5)).rejects.toThrow("turned off");
  });

  it("is refused when the league mirrors FAAB on the platform", async () => {
    const a = await setupTrades({ teams: { A: { platformSpent: 10 }, B: {} } });
    await a.setMode("mirrored");
    await expect(a.trade("A", "B", 5)).rejects.toThrow("record the trade there");
    expect((await a.faabLedger("A")).remaining).toBe(90);
  });

  it("stops counting a trade if the league later mirrors FAAB, like other InfiniFaab-only entries", async () => {
    const a = await setupTrades({ teams: { A: { platformSpent: 10 }, B: {} } });
    await a.trade("A", "B", 20);
    expect((await a.faabLedger("A")).remaining).toBe(80);
    await a.setMode("mirrored");
    expect((await a.faabLedger("A")).remaining).toBe(90);
    expect((await a.faabLedger("B")).remaining).toBe(100);
  });

  it("is commissioner-only", async () => {
    const a = await setupTrades();
    const manager = await a.member("A");
    await expect(
      manager.mutation(api.infinileague.auction.faabTrades.recordFaabTrade, {
        seasonId: a.seasonId,
        fromTeamId: a.teams.A!,
        toTeamId: a.teams.B!,
        amount: 5,
        note: "Nice try",
      }),
    ).rejects.toThrow("Not authorized");
  });
});

describe("listFaabTrades", () => {
  it("lists trades newest first, since a time when given, for the commissioner only", async () => {
    const a = await setupTrades();
    await a.trade("A", "B", 5, "first");
    vi.advanceTimersByTime(HOUR);
    const cutoff = Date.now();
    await a.trade("C", "A", 7, "second");

    expect((await a.trades()).map((row) => row.note)).toEqual(["second", "first"]);
    expect((await a.trades(cutoff)).map((row) => row.note)).toEqual(["second"]);

    const manager = await a.member("A");
    expect(
      await manager.query(api.infinileague.auction.faabTrades.listFaabTrades, {
        seasonId: a.seasonId,
      }),
    ).toEqual([]);
    // A manager sees their own team's side in its ledger.
    const own = await manager.query(api.infinileague.auction.ledger.getFaabLedger, {
      seasonId: a.seasonId,
    });
    expect(own?.entries.map((entry) => entry.amount)).toEqual([7, -5]);
  });
});

describe("faabTradesAllowed setting", () => {
  it("defaults to off and the commissioner can turn it on", async () => {
    const a = await setupAuction({ settings: null });
    const read = async () =>
      (
        await a.owner.query(api.infinileague.auction.settings.getAuctionSettings, {
          seasonId: a.seasonId,
        })
      ).faabTradesAllowed;
    expect(await read()).toBe(false);

    await a.owner.mutation(api.infinileague.auction.settings.setFaabTradesAllowed, {
      seasonId: a.seasonId,
      allowed: true,
    });
    expect(await read()).toBe(true);

    const manager = await a.member("A");
    await expect(
      manager.mutation(api.infinileague.auction.settings.setFaabTradesAllowed, {
        seasonId: a.seasonId,
        allowed: false,
      }),
    ).rejects.toThrow("Not authorized");
  });
});
