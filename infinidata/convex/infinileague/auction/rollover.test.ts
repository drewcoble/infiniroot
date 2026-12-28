import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { matchTeamsByManager, isLaterSeason } from "../../lib/seasonRollover";
import { setupAuction } from "./auction.testkit";

afterEach(() => {
  vi.useRealTimers();
});

const GUID_ANN = "ANNGUID0000000000000000001";
const GUID_BEN = "BENGUID0000000000000000002";
const GUID_CAT = "CATGUID0000000000000000003";
const GUID_DAN = "DANGUID0000000000000000004";

describe("matchTeamsByManager", () => {
  it("carries a team run by the same person, wherever its key moved", () => {
    const matches = matchTeamsByManager(
      [
        { teamKey: "449.l.1.t.1", managerIds: [GUID_ANN] },
        { teamKey: "449.l.1.t.2", managerIds: [GUID_BEN] },
      ],
      [
        { teamKey: "461.l.9.t.1", managerIds: [GUID_BEN] },
        { teamKey: "461.l.9.t.2", managerIds: [GUID_ANN] },
      ],
    );
    expect(Object.fromEntries(matches)).toEqual({
      "461.l.9.t.1": "449.l.1.t.2",
      "461.l.9.t.2": "449.l.1.t.1",
    });
  });

  it("carries nothing when a co-manager left, since the claims can't be told apart", () => {
    const matches = matchTeamsByManager(
      [{ teamKey: "old", managerIds: [GUID_ANN, GUID_BEN] }],
      [{ teamKey: "new", managerIds: [GUID_BEN] }],
    );
    expect(matches.size).toBe(0);
  });

  it("carries a team that added a co-manager", () => {
    const matches = matchTeamsByManager(
      [{ teamKey: "old", managerIds: [GUID_ANN] }],
      [{ teamKey: "new", managerIds: [GUID_ANN, GUID_CAT] }],
    );
    expect(matches.get("new")).toBe("old");
  });

  it("carries both co-managers who stayed together", () => {
    const matches = matchTeamsByManager(
      [{ teamKey: "old", managerIds: [GUID_ANN, GUID_BEN] }],
      [{ teamKey: "new", managerIds: [GUID_BEN, GUID_ANN] }],
    );
    expect(matches.get("new")).toBe("old");
  });

  it("carries nothing when an old co-manager is hidden", () => {
    const matches = matchTeamsByManager(
      [{ teamKey: "old", managerIds: [GUID_ANN, "--"] }],
      [{ teamKey: "new", managerIds: [GUID_ANN] }],
    );
    expect(matches.size).toBe(0);
  });

  it("carries nothing for a new manager, a hidden id or an ambiguous pairing", () => {
    const matches = matchTeamsByManager(
      [
        { teamKey: "old1", managerIds: [GUID_ANN] },
        { teamKey: "old2", managerIds: [GUID_BEN] },
        { teamKey: "old3", managerIds: ["--"] },
      ],
      [
        // Ann now co-runs a team with Ben: two old teams point at it.
        { teamKey: "new1", managerIds: [GUID_ANN, GUID_BEN] },
        { teamKey: "new2", managerIds: [GUID_CAT] },
        { teamKey: "new3", managerIds: ["--"] },
      ],
    );
    expect(matches.size).toBe(0);
  });

  it("doesn't let one old team carry into two new ones", () => {
    const matches = matchTeamsByManager(
      [{ teamKey: "old", managerIds: [GUID_ANN, GUID_BEN] }],
      [
        { teamKey: "new1", managerIds: [GUID_ANN] },
        { teamKey: "new2", managerIds: [GUID_BEN] },
      ],
    );
    expect(matches.size).toBe(0);
  });
});

describe("isLaterSeason", () => {
  it("only accepts a later year", () => {
    expect(isLaterSeason("2027", "2026")).toBe(true);
    expect(isLaterSeason("2026", "2026")).toBe(false);
    expect(isLaterSeason("2025", "2026")).toBe(false);
    expect(isLaterSeason("next", "2026")).toBe(false);
  });
});

// Last season: Yahoo league 449.l.100 with teams A (the owner's), B, C.
// A and B carry over (same managers); C's manager left and D took the spot.
async function setupRollover() {
  const a = await setupAuction({
    settings: {
      enabled: true,
      closeWeekday: 2,
      closeHour: 22,
      dropDelayDays: 2,
      faabMode: "mirrored",
    },
    teams: { A: { waiverPosition: 1 }, B: { waiverPosition: 2 }, C: { waiverPosition: 3 } },
  });
  const { t, seasonId } = a;
  const ids = await t.run(async (ctx) => {
    await ctx.db.patch(seasonId, {
      yahooLeagueKey: "449.l.100",
      useKeepers: true,
      keeperRules: {
        defaultFormula: { multiplier: 1, flatAdd: 5 },
        tiers: [
          { id: "gold", name: "Gold", formula: { multiplier: 1, flatAdd: 10 }, fpids: [11, 12] },
        ],
      },
    });
    const keys = { A: "449.l.100.t.1", B: "449.l.100.t.2", C: "449.l.100.t.3" } as const;
    for (const [name, key] of Object.entries(keys)) {
      await ctx.db.patch(a.teamId(name), { yahooTeamKey: key });
    }
    const memberB = await ctx.db.insert("users", {});
    const memberC = await ctx.db.insert("users", {});
    await ctx.db.insert("leagueTeamMembers", {
      seasonId,
      teamId: a.teamId("B"),
      userId: memberB,
      joinedAt: 1,
    });
    await ctx.db.insert("leagueTeamMembers", {
      seasonId,
      teamId: a.teamId("C"),
      userId: memberC,
      joinedAt: 1,
    });
    // A's link was never redeemed; C's too.
    await ctx.db.insert("leagueTeamInvites", {
      seasonId,
      teamId: a.teamId("A"),
      token: "token-a",
      createdByUserId: memberB,
      createdAt: 1,
    });
    await ctx.db.insert("leagueTeamInvites", {
      seasonId,
      teamId: a.teamId("C"),
      token: "token-c",
      createdByUserId: memberB,
      createdAt: 1,
    });
    await ctx.db.insert("faAuctionLedger", {
      seasonId,
      teamId: a.teamId("B"),
      kind: "award",
      amount: 17,
      fpid: 1,
      createdAt: 1,
    });
    return { memberB, memberC };
  });

  const rolloverArgs = {
    sourceSeasonId: seasonId,
    year: "2027",
    yahooLeagueKey: "461.l.200",
    leagueType: "redraft" as const,
    waiverType: "faab" as const,
    teams: [
      { yahooTeamKey: "461.l.200.t.1", name: "B 2027", isSelf: false, carriedFromTeamId: a.teamId("B") },
      { yahooTeamKey: "461.l.200.t.2", name: "A 2027", isSelf: true, carriedFromTeamId: a.teamId("A") },
      { yahooTeamKey: "461.l.200.t.3", name: "D 2027", isSelf: false },
    ],
  };
  return { ...a, ...ids, rolloverArgs };
}

async function newSeasonOf(t: Awaited<ReturnType<typeof setupRollover>>["t"], id: Id<"seasons">) {
  return await t.run(async (ctx) => {
    const season = await ctx.db.get(id);
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", id))
      .collect();
    const members = await ctx.db
      .query("leagueTeamMembers")
      .withIndex("by_season_user", (q) => q.eq("seasonId", id))
      .collect();
    const ledger = await ctx.db
      .query("faAuctionLedger")
      .withIndex("by_season_team", (q) => q.eq("seasonId", id))
      .collect();
    const settings = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", id))
      .unique();
    const draft = await ctx.db
      .query("drafts")
      .withIndex("by_season_kind", (q) => q.eq("seasonId", id).eq("kind", "real"))
      .first();
    return { season, teams, members, ledger, settings, draft };
  });
}

describe("applySeasonRollover", () => {
  it("starts the new season linked to the renewed league, with last season's format", async () => {
    const r = await setupRollover();
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    const { season, teams, draft } = await newSeasonOf(r.t, newId);
    expect(season).toMatchObject({
      year: "2027",
      yahooLeagueKey: "461.l.200",
      teamCount: 3,
      faabBudget: 100,
      waiverType: "faab",
      useKeepers: true,
      keeperRules: { tiers: [{ name: "Gold", fpids: [] }] },
    });
    expect(draft?.status).toBe("pre_draft");
    const byKey = Object.fromEntries(teams.map((team) => [team.yahooTeamKey, team]));
    expect(byKey["461.l.200.t.2"]).toMatchObject({ name: "A 2027", isSelf: true, order: 0 });
    expect(byKey["461.l.200.t.1"]?.isSelf).toBe(false);
    // InfiniFaab's waiver order starts unset, reseeded when the auction is on.
    expect(teams.every((team) => team.auctionWaiverPosition === undefined)).toBe(true);
  });

  it("starts a fresh FAAB ledger and leaves last season's readable", async () => {
    const r = await setupRollover();
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    expect((await newSeasonOf(r.t, newId)).ledger).toEqual([]);

    const oldLedger = await r.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionLedger")
        .withIndex("by_season_team", (q) => q.eq("seasonId", r.seasonId).eq("teamId", r.teamId("B")))
        .collect(),
    );
    expect(oldLedger.map((row) => row.amount)).toEqual([17]);
    const oldCycles = await r.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_status", (q) => q.eq("seasonId", r.seasonId))
        .collect(),
    );
    expect(oldCycles).toHaveLength(1);
    expect(oldCycles[0]?.status).toBe("open");
  });

  it("carries claims and invite links only for teams run by the same people", async () => {
    const r = await setupRollover();
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    const { teams, members } = await newSeasonOf(r.t, newId);
    const teamB = teams.find((team) => team.yahooTeamKey === "461.l.200.t.1")!;
    const teamA = teams.find((team) => team.yahooTeamKey === "461.l.200.t.2")!;
    expect(members.map((m) => [m.userId, m.teamId])).toEqual([[r.memberB, teamB._id]]);

    // Last season's memberships are untouched.
    const oldMembers = await r.t.run(async (ctx) =>
      ctx.db
        .query("leagueTeamMembers")
        .withIndex("by_season_user", (q) => q.eq("seasonId", r.seasonId))
        .collect(),
    );
    expect(oldMembers).toHaveLength(2);

    // A's open link now joins A's new team; C's still joins last season's C.
    const newcomer = await r.t.run(async (ctx) => ctx.db.insert("users", {}));
    const asNewcomer = r.t.withIdentity({ subject: `${newcomer}|s` });
    const joinedA = await asNewcomer.mutation(api.infinileague.auction.invites.redeemTeamInvite, {
      token: "token-a",
    });
    expect(joinedA.seasonId).toBe(newId);
    const joinedC = await asNewcomer.mutation(api.infinileague.auction.invites.redeemTeamInvite, {
      token: "token-c",
    });
    expect(joinedC.seasonId).toBe(r.seasonId);
    const newcomerTeams = await r.t.run(async (ctx) =>
      ctx.db
        .query("leagueTeamMembers")
        .withIndex("by_user", (q) => q.eq("userId", newcomer))
        .collect(),
    );
    expect(newcomerTeams.map((m) => m.teamId).sort()).toEqual(
      [teamA._id, r.teams.C].sort(),
    );

    const invites = await r.owner.query(api.infinileague.auction.invites.listTeamInvites, {
      seasonId: newId,
    });
    expect(invites.find((row) => row.teamId === teamA._id)?.token).toBe("token-a");
  });

  // Story 264: turning last season's auction off clears its job health, as
  // turning it off in Settings does.
  it("clears last season's job health when it turns that auction off", async () => {
    const r = await setupRollover();
    await r.t.run(async (ctx) => {
      await ctx.db.insert("faAuctionJobHealth", {
        seasonId: r.seasonId,
        job: "dropDetection",
        failingSince: 1,
        consecutiveFailures: 3,
        lastErrorAt: 1,
        lastError: "Stuck",
      });
    });
    await r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, r.rolloverArgs);
    const rows = await r.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionJobHealth")
        .withIndex("by_season_job", (q) => q.eq("seasonId", r.seasonId))
        .collect(),
    );
    expect(rows).toEqual([]);
  });

  it("copies the auction settings with the auction off, and turns last season's off", async () => {
    const r = await setupRollover();
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    const { settings } = await newSeasonOf(r.t, newId);
    expect(settings).toMatchObject({
      enabled: false,
      closeWeekday: 2,
      closeHour: 22,
      dropDelayDays: 2,
      faabMode: "mirrored",
    });
    const oldSettings = await r.owner.query(api.infinileague.auction.settings.getAuctionSettings, {
      seasonId: r.seasonId,
    });
    expect(oldSettings.enabled).toBe(false);

    // Nothing opens a weekly cycle for the new season until it's turned on.
    await r.t.mutation(internal.infinileague.auction.cycles.ensureSeasonCycles, { seasonId: newId });
    const newCycles = await r.t.run(async (ctx) =>
      ctx.db
        .query("faAuctionCycles")
        .withIndex("by_season_status", (q) => q.eq("seasonId", newId))
        .collect(),
    );
    expect(newCycles).toEqual([]);
  });

  it("carries the eliminated-teams rule but not last season's calendar dates (story 120)", async () => {
    const r = await setupRollover();
    await r.t.run(async (ctx) => {
      const row = await ctx.db
        .query("faAuctionSettings")
        .withIndex("by_season", (q) => q.eq("seasonId", r.seasonId))
        .unique();
      await ctx.db.patch(row!._id, {
        biddingOpensAt: Date.UTC(2026, 8, 11, 13),
        biddingStopsAt: Date.UTC(2026, 11, 15, 8),
        biddingStopKind: "regularSeason",
        biddingStopWeek: 14,
        runsPaused: true,
        eliminatedTeamsCanBid: false,
        eliminatedTeamIds: [r.teams.A!],
      });
    });
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    const { settings } = await newSeasonOf(r.t, newId);
    expect(settings?.eliminatedTeamsCanBid).toBe(false);
    expect(settings?.biddingOpensAt).toBeUndefined();
    expect(settings?.biddingStopsAt).toBeUndefined();
    expect(settings?.runsPaused).toBeUndefined();
    expect(settings?.eliminatedTeamIds).toBeUndefined();
  });

  it("shows both seasons on the dashboard, last season marked as past", async () => {
    const r = await setupRollover();
    const newId = await r.t.mutation(
      internal.infinileague.auction.rollover.applySeasonRollover,
      r.rolloverArgs,
    );
    const seasons = await r.owner.query(api.leagues.listMyAuctionSeasons, {});
    const byId = Object.fromEntries(seasons.map((s) => [s._id, s]));
    expect(byId[r.seasonId]).toMatchObject({ hasNewerSeason: true, hasAuctionSettings: true });
    expect(byId[newId]).toMatchObject({
      hasNewerSeason: false,
      hasAuctionSettings: true,
      auctionEnabled: false,
    });

    // C's member didn't carry over but still sees last season, as past.
    const asMemberC = r.t.withIdentity({ subject: `${r.memberC}|s` });
    const memberSeasons = await asMemberC.query(api.leagues.listMyAuctionSeasons, {});
    expect(memberSeasons.map((s) => [s._id, s.hasNewerSeason])).toEqual([[r.seasonId, true]]);
  });

  it("refuses a second season for the same year, or a year that isn't later", async () => {
    const r = await setupRollover();
    await r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, r.rolloverArgs);
    await expect(
      r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, r.rolloverArgs),
    ).rejects.toThrow("already has a 2027 season");
    await expect(
      r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, {
        ...r.rolloverArgs,
        year: "2026",
      }),
    ).rejects.toThrow("has to come after 2026");
  });

  it("refuses a carried team from another season, and needs exactly one owner's team", async () => {
    const r = await setupRollover();
    const [carriedB, carriedA] = r.rolloverArgs.teams;
    if (!carriedB || !carriedA) throw new Error("setupRollover carries two teams");
    // A team from some other season of the league.
    const otherTeamId = await r.t.run(async (ctx) => {
      const source = (await ctx.db.get(r.seasonId))!;
      const otherSeasonId = await ctx.db.insert("seasons", {
        ...Object.fromEntries(
          Object.entries(source).filter(([key]) => !key.startsWith("_")),
        ),
        year: "2025",
      } as never);
      return await ctx.db.insert("seasonTeams", {
        seasonId: otherSeasonId,
        name: "Old",
        isSelf: false,
        order: 0,
        createdAt: 1,
      });
    });
    await expect(
      r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, {
        ...r.rolloverArgs,
        teams: [
          { yahooTeamKey: "x.t.1", name: "X", isSelf: true },
          {
            yahooTeamKey: "x.t.2",
            name: "Y",
            isSelf: false,
            carriedFromTeamId: otherTeamId,
          },
        ],
      }),
    ).rejects.toThrow("doesn't belong to last season");
    await expect(
      r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, {
        ...r.rolloverArgs,
        teams: r.rolloverArgs.teams.map((team) => ({ ...team, isSelf: false })),
      }),
    ).rejects.toThrow("exactly one");
    await expect(
      r.t.mutation(internal.infinileague.auction.rollover.applySeasonRollover, {
        ...r.rolloverArgs,
        teams: [carriedB, { ...carriedA, carriedFromTeamId: r.teamId("B") }],
      }),
    ).rejects.toThrow("doesn't belong to last season");
  });
});

// Yahoo's API for the rollover: last season's league 449.l.100 and this
// owner's current leagues - 461.l.200 renews it, 461.l.300 renews another.
// oldTeamBGuids: last season's team B managers; null is a manager node
// Yahoo sends with no guid (hidden).
function stubYahoo(oldTeamBGuids: Array<string | null> = [GUID_BEN]) {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const league = (fields: Record<string, unknown>) => ({
    fantasy_content: { league: [fields, { settings: [{ uses_faab: "1" }] }] },
  });
  const teams = (
    rows: Array<{ key: string; name: string; guids: Array<string | null>; mine?: boolean }>,
  ) => ({
    fantasy_content: {
      league: [
        { league_key: "x" },
        {
          teams: Object.fromEntries(
            rows.map((row, i) => [
              String(i),
              {
                team: [
                  [
                    { team_key: row.key },
                    { name: row.name },
                    { is_owned_by_current_login: row.mine ? 1 : 0 },
                    {
                      managers: row.guids.map((guid) => ({
                        manager: {
                          nickname: `${row.name} manager`,
                          ...(guid === null ? {} : { guid }),
                        },
                      })),
                    },
                  ],
                ],
              },
            ]),
          ),
        },
      ],
    },
  });
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/users;use_login=1/games;game_keys=nfl/leagues")) {
      return json({
        fantasy_content: {
          users: [
            {
              user: [
                {
                  games: [
                    {
                      game: [
                        {
                          leagues: [
                            { league: [{ league_key: "461.l.300", name: "Other league" }] },
                            { league: [{ league_key: "461.l.200", name: "Test league" }] },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
    }
    if (url.includes("/league/461.l.300/settings")) {
      return json(league({ name: "Other league", season: "2027", renew: "449_999" }));
    }
    if (url.includes("/league/461.l.200/settings")) {
      return json(league({ name: "Test league", season: "2027", renew: "449_100" }));
    }
    if (url.includes("/league/461.l.200/teams")) {
      return json(
        teams([
          { key: "461.l.200.t.1", name: "B 2027", guids: [GUID_BEN] },
          { key: "461.l.200.t.2", name: "A 2027", guids: [GUID_ANN], mine: true },
          { key: "461.l.200.t.3", name: "D 2027", guids: [GUID_DAN] },
        ]),
      );
    }
    if (url.includes("/league/449.l.100/teams")) {
      return json(
        teams([
          { key: "449.l.100.t.1", name: "A", guids: [GUID_ANN], mine: true },
          { key: "449.l.100.t.2", name: "B", guids: oldTeamBGuids },
          { key: "449.l.100.t.3", name: "C", guids: [GUID_CAT] },
        ]),
      );
    }
    return new Response("not found", { status: 404, statusText: "Not Found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function connectOwnerYahoo(r: Awaited<ReturnType<typeof setupRollover>>) {
  await r.t.run(async (ctx) => {
    const season = (await ctx.db.get(r.seasonId))!;
    const league = (await ctx.db.get(season.leagueId))!;
    await ctx.db.insert("yahooOAuthTokens", {
      userId: league.ownerId,
      accessToken: "token",
      refreshToken: "refresh",
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      updatedAt: Date.now(),
    });
  });
}

describe("startNextSeason with Yahoo", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("carries nothing for a team whose co-manager Yahoo sends with no guid", async () => {
    const r = await setupRollover();
    await connectOwnerYahoo(r);
    stubYahoo([GUID_BEN, null]);

    const preview = await r.owner.action(api.infinileague.auction.rollover.previewNextSeason, {
      seasonId: r.seasonId,
      yahooLeagueKey: "461.l.200",
    });
    expect(
      preview.teams.map((team) => [team.yahooTeamKey, team.carriedFromTeamName ?? null]),
    ).toEqual([
      ["461.l.200.t.1", null],
      ["461.l.200.t.2", "A"],
      ["461.l.200.t.3", null],
    ]);
  });

  it("finds the renewed league and carries the teams the same people run", async () => {
    const r = await setupRollover();
    await connectOwnerYahoo(r);
    stubYahoo();

    const preview = await r.owner.action(api.infinileague.auction.rollover.previewNextSeason, {
      seasonId: r.seasonId,
    });
    expect(preview).toMatchObject({ year: "2027", yahooLeagueKey: "461.l.200" });
    expect(
      preview.teams.map((team) => [team.yahooTeamKey, team.isSelf, team.carriedFromTeamName ?? null]),
    ).toEqual([
      ["461.l.200.t.1", false, "B"],
      ["461.l.200.t.2", true, "A"],
      ["461.l.200.t.3", false, null],
    ]);

    const newId = await r.owner.action(api.infinileague.auction.rollover.startNextSeason, {
      seasonId: r.seasonId,
    });
    const { season, teams, members } = await newSeasonOf(r.t, newId);
    expect(season).toMatchObject({ year: "2027", yahooLeagueKey: "461.l.200" });
    expect(teams.find((team) => team.isSelf)?.yahooTeamKey).toBe("461.l.200.t.2");
    expect(members.map((m) => m.userId)).toEqual([r.memberB]);
  });

  it("refuses a Yahoo league that doesn't renew last season's", async () => {
    const r = await setupRollover();
    await connectOwnerYahoo(r);
    stubYahoo();
    await expect(
      r.owner.action(api.infinileague.auction.rollover.startNextSeason, {
        seasonId: r.seasonId,
        yahooLeagueKey: "461.l.300",
      }),
    ).rejects.toThrow("doesn't renew");
    const seasons = await r.owner.query(api.leagues.listMyAuctionSeasons, {});
    expect(seasons.map((s) => s.year)).toEqual(["2026"]);
  });

  it("is Yahoo only for now", async () => {
    const r = await setupRollover();
    await r.t.run(async (ctx) => {
      await ctx.db.patch(r.seasonId, { yahooLeagueKey: undefined, sleeperLeagueId: "L1" });
    });
    await expect(
      r.owner.action(api.infinileague.auction.rollover.startNextSeason, { seasonId: r.seasonId }),
    ).rejects.toThrow("Only Yahoo leagues");
  });

  it("is for the commissioner only", async () => {
    const r = await setupRollover();
    const asMember = r.t.withIdentity({ subject: `${r.memberB}|s` });
    await expect(
      asMember.action(api.infinileague.auction.rollover.previewNextSeason, { seasonId: r.seasonId }),
    ).rejects.toThrow("Not authorized");
  });
});
