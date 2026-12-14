import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const r = await setupAuction({ weeklyMinutes: null });
  const token = await r.owner.mutation(api.infinileague.auction.invites.createTeamInvite, {
    seasonId: r.seasonId,
    teamId: r.teamId("A"),
  });
  async function newUser() {
    const userId = await r.t.run(async (ctx) => ctx.db.insert("users", {}));
    return { userId, as: r.t.withIdentity({ subject: `${userId}|s` }) };
  }
  return { ...r, token, newUser };
}

describe("getInvitePreview", () => {
  it("shows only the league and team names, signed out", async () => {
    const r = await setup();
    const preview = await r.t.query(api.infinileague.auction.invites.getInvitePreview, {
      token: r.token,
    });
    expect(preview).toEqual({ valid: true, leagueName: "Test league", teamName: "A" });
  });

  it("reads a revoked, replaced or unknown link as not valid", async () => {
    const r = await setup();
    const unknown = await r.t.query(api.infinileague.auction.invites.getInvitePreview, {
      token: "not-a-token",
    });
    expect(unknown).toEqual({ valid: false });

    // A new link replaces the old one, which stops working.
    const newToken = await r.owner.mutation(api.infinileague.auction.invites.createTeamInvite, {
      seasonId: r.seasonId,
      teamId: r.teamId("A"),
    });
    const replaced = await r.t.query(api.infinileague.auction.invites.getInvitePreview, {
      token: r.token,
    });
    expect(replaced).toEqual({ valid: false });

    await r.owner.mutation(api.infinileague.auction.invites.revokeTeamInvite, {
      seasonId: r.seasonId,
      teamId: r.teamId("A"),
    });
    const revoked = await r.t.query(api.infinileague.auction.invites.getInvitePreview, {
      token: newToken,
    });
    expect(revoked).toEqual({ valid: false });
  });

  it("reads a link whose team is gone as not valid", async () => {
    const r = await setup();
    await r.t.run(async (ctx) => ctx.db.delete(r.teamId("A")));
    const preview = await r.t.query(api.infinileague.auction.invites.getInvitePreview, {
      token: r.token,
    });
    expect(preview).toEqual({ valid: false });
  });
});

describe("redeemTeamInvite", () => {
  it("joins the team once, and a second visit just goes to the league", async () => {
    const r = await setup();
    const user = await r.newUser();
    const first = await user.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, {
      token: r.token,
    });
    expect(first).toEqual({ seasonId: r.seasonId, joined: true });
    const again = await user.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, {
      token: r.token,
    });
    expect(again).toEqual({ seasonId: r.seasonId, joined: false });

    const memberships = await r.t.run(async (ctx) =>
      ctx.db
        .query("leagueTeamMembers")
        .withIndex("by_user", (q) => q.eq("userId", user.userId))
        .collect(),
    );
    expect(memberships.map((m) => m.teamId)).toEqual([r.teams.A]);
  });

  it("lets a co-manager join with the same link", async () => {
    const r = await setup();
    const ann = await r.newUser();
    const ben = await r.newUser();
    await ann.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, { token: r.token });
    const joined = await ben.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, {
      token: r.token,
    });
    expect(joined.joined).toBe(true);

    const rows = await r.owner.query(api.infinileague.auction.invites.listTeamInvites, {
      seasonId: r.seasonId,
    });
    const teamA = rows.find((row) => row.teamId === r.teams.A)!;
    expect(teamA.members.map((m) => m.userId).sort()).toEqual([ann.userId, ben.userId].sort());
    expect(teamA.members.every((m) => typeof m.joinedAt === "number")).toBe(true);
    expect(rows.find((row) => row.teamId === r.teams.B)?.members).toEqual([]);
  });

  it("fails cleanly on a revoked link and adds no member", async () => {
    const r = await setup();
    await r.owner.mutation(api.infinileague.auction.invites.revokeTeamInvite, {
      seasonId: r.seasonId,
      teamId: r.teamId("A"),
    });
    const user = await r.newUser();
    await expect(
      user.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, { token: r.token }),
    ).rejects.toThrow("This invite link is no longer valid.");
    const memberships = await r.t.run(async (ctx) =>
      ctx.db
        .query("leagueTeamMembers")
        .withIndex("by_user", (q) => q.eq("userId", user.userId))
        .collect(),
    );
    expect(memberships).toEqual([]);
  });

  it("fails cleanly when the link's team is gone", async () => {
    const r = await setup();
    await r.t.run(async (ctx) => ctx.db.delete(r.teams.A as Id<"seasonTeams">));
    const user = await r.newUser();
    await expect(
      user.as.mutation(api.infinileague.auction.invites.redeemTeamInvite, { token: r.token }),
    ).rejects.toThrow("This invite link is no longer valid.");
  });

  it("needs a signed-in user", async () => {
    const r = await setup();
    await expect(
      r.t.mutation(api.infinileague.auction.invites.redeemTeamInvite, { token: r.token }),
    ).rejects.toThrow("You must be signed in.");
  });
});
