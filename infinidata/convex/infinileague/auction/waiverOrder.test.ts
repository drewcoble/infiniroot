import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import { setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

const waiverOrderApi = api.infinileague.auction.waiverOrder;

// Provider order C, A, B; InfiniFaab has no order until the auction is on.
const unseeded = {
  teams: {
    A: { providerWaiverPosition: 2 },
    B: { providerWaiverPosition: 3 },
    C: { providerWaiverPosition: 1 },
  },
};

describe("waiver order", () => {
  it("is seeded from the provider when the auction is turned on", async () => {
    const a = await setupAuction(unseeded);
    expect(await a.waiverOrder()).toEqual([]);
    await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
      seasonId: a.seasonId,
      enabled: true,
    });
    expect(await a.waiverOrder()).toEqual(["C", "A", "B"]);
  });

  it("later provider changes don't overwrite it, but show as a difference", async () => {
    const a = await setupAuction(unseeded);
    await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
      seasonId: a.seasonId,
      enabled: true,
    });
    let order = await a.owner.query(waiverOrderApi.getWaiverOrder, { seasonId: a.seasonId });
    expect(order.differsFromProvider).toBe(false);

    // A provider sync swaps C and B.
    await a.t.run(async (ctx) => {
      await ctx.db.patch(a.teams.C!, { waiverPosition: 3 });
      await ctx.db.patch(a.teams.B!, { waiverPosition: 1 });
    });
    // Turning the auction off and on again doesn't re-seed either.
    for (const enabled of [false, true]) {
      await a.owner.mutation(api.infinileague.auction.settings.setAuctionEnabled, {
        seasonId: a.seasonId,
        enabled,
      });
    }
    expect(await a.waiverOrder()).toEqual(["C", "A", "B"]);
    order = await a.owner.query(waiverOrderApi.getWaiverOrder, { seasonId: a.seasonId });
    expect(order.differsFromProvider).toBe(true);
    expect(order.teams.map((t) => [t.name, t.position, t.providerPosition])).toEqual([
      ["C", 1, 3],
      ["A", 2, 2],
      ["B", 3, 1],
    ]);

    await a.owner.mutation(waiverOrderApi.reseedWaiverOrder, { seasonId: a.seasonId });
    expect(await a.waiverOrder()).toEqual(["B", "A", "C"]);
  });

  it("the commissioner can reorder it, listing every team once", async () => {
    const a = await setupAuction();
    const { A, B, C } = a.teams as Record<"A" | "B" | "C", (typeof a.teams)[string]>;
    await a.owner.mutation(waiverOrderApi.setWaiverOrder, {
      seasonId: a.seasonId,
      teamIds: [A, C, B],
    });
    expect(await a.waiverOrder()).toEqual(["A", "C", "B"]);
    await expect(
      a.owner.mutation(waiverOrderApi.setWaiverOrder, { seasonId: a.seasonId, teamIds: [A, C] }),
    ).rejects.toThrow("every team exactly once");
    await expect(
      a.owner.mutation(waiverOrderApi.setWaiverOrder, {
        seasonId: a.seasonId,
        teamIds: [A, A, B],
      }),
    ).rejects.toThrow("every team exactly once");
  });

  it("reordering doesn't change a tie won by bidding first", async () => {
    const a = await setupAuction();
    await a.bid("B", 1, 10);
    await a.bid("A", 1, 10);
    const { A, B, C } = a.teams as Record<"A" | "B" | "C", (typeof a.teams)[string]>;
    await a.owner.mutation(waiverOrderApi.setWaiverOrder, {
      seasonId: a.seasonId,
      teamIds: [A, B, C],
    });
    expect((await a.board(1))?.leader).toBe("B");
    // A's spot is #1 now, so applying it takes the lead.
    await a.applyWaiver("A", 1);
    expect((await a.board(1))?.leader).toBe("A");
  });

  it("every team can see it; only the commissioner can change it", async () => {
    const a = await setupAuction();
    const memberId = await a.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("leagueTeamMembers", {
        seasonId: a.seasonId,
        teamId: a.teams.A!,
        userId,
        joinedAt: Date.now(),
      });
      return userId;
    });
    const member = a.t.withIdentity({ subject: `${memberId}|s` });
    const order = await member.query(waiverOrderApi.getWaiverOrder, { seasonId: a.seasonId });
    expect(order.teams.map((t) => t.name)).toEqual(["B", "C", "A"]);
    await expect(
      member.mutation(waiverOrderApi.reseedWaiverOrder, { seasonId: a.seasonId }),
    ).rejects.toThrow("Not authorized");
  });
});
