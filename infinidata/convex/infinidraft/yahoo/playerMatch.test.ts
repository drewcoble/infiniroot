import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../schema";
import { modules } from "../../test.setup";
import { api, internal } from "../../_generated/api";
import type { QueryCtx } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import { DEF_TEAM_FPIDS } from "../../sleeper/client";
import { playerMatchFields } from "../../playerNameMatch";
import { INDEXED_MATCH_MAX_PLAYERS, matchPlayersToFpids } from "./league";

// Story 146: matchPlayersToFpids looks players up by index once every
// players row has its name keys, and must match exactly what the old
// full-table read matched.

afterEach(() => {
  vi.useRealTimers();
});

function defFpid(team: string): number {
  const fpid = DEF_TEAM_FPIDS[team];
  if (fpid === undefined) throw new Error(`No DEF fpid for ${team}`);
  return fpid;
}

type Row = { fpid: number; name: string; position: Doc<"players">["position"]; team: string | null };

// Inserted in this order - creation order decides which of two same-key
// rows wins the exact match.
const PLAYERS: Row[] = [
  { fpid: 1, name: "Josh Allen", position: "QB", team: "BUF" },
  { fpid: 2, name: "Mike Williams", position: "WR", team: "PIT" },
  { fpid: 3, name: "Mike Williams", position: "WR", team: "NYJ" },
  { fpid: 4, name: "Ja'Marr Chase", position: "WR", team: "CIN" },
  { fpid: 5, name: "Velus Jones Jr.", position: "WR", team: "CHI" },
  { fpid: 6, name: "Zonovan Knight", position: "RB", team: "DET" },
  { fpid: 7, name: "Chris Johnson", position: "RB", team: null },
  { fpid: 8, name: "Daniel Johnson", position: "WR", team: "NYG" },
  { fpid: 9, name: "Al Smith", position: "RB", team: "DAL" },
  { fpid: 10, name: "Cal Smith", position: "RB", team: "DAL" },
  { fpid: 11, name: "Sam Lee", position: "WR", team: "MIA" },
  { fpid: 12, name: "Sam Lee", position: "TE", team: "MIA" },
  { fpid: 13, name: "José Ramírez", position: "RB", team: "KC" },
  { fpid: 14, name: "D'Andre Swift", position: "RB", team: "CHI" },
];

// Yahoo-side inputs, with what each should resolve to (undefined = no match).
const CASES: Array<{ player: { name: string; position: string; teamAbbr?: string }; fpid?: number }> = [
  { player: { name: "Josh Allen", position: "QB", teamAbbr: "Buf" }, fpid: 1 },
  // Same name + position twice: the newer row wins, as in the old map.
  { player: { name: "Mike Williams", position: "WR", teamAbbr: "Pit" }, fpid: 3 },
  { player: { name: "Ja'Marr Chase", position: "WR", teamAbbr: "Cin" }, fpid: 4 },
  // Suffix and punctuation differences on the primary key.
  { player: { name: "DAndre Swift", position: "RB" }, fpid: 14 },
  // Position mismatch -> same name on his team.
  { player: { name: "Velus Jones", position: "RB", teamAbbr: "Chi" }, fpid: 5 },
  // Nickname -> last name + position + team.
  { player: { name: "Bam Knight", position: "RB", teamAbbr: "Det" }, fpid: 6 },
  // ...but not without a team.
  { player: { name: "Bam Knight", position: "RB" } },
  // A name we already have somewhere is never a nickname for someone else.
  { player: { name: "Chris Johnson", position: "WR", teamAbbr: "NYG" } },
  // Two candidates share the last-name key.
  { player: { name: "Bo Smith", position: "RB", teamAbbr: "Dal" } },
  // Two candidates share the name on that team.
  { player: { name: "Sam Lee", position: "K", teamAbbr: "Mia" } },
  // Accents only matter to the fallback's normalizer.
  { player: { name: "Jose Ramirez", position: "RB", teamAbbr: "KC" }, fpid: 13 },
  // A Yahoo position outside ours.
  { player: { name: "Josh Allen", position: "QB,WR" } },
  { player: { name: "49ers", position: "DEF", teamAbbr: "SF" }, fpid: defFpid("SF") },
  { player: { name: "Jaguars", position: "DEF", teamAbbr: "Jac" }, fpid: defFpid("JAX") },
  { player: { name: "Some Defense", position: "DEF" } },
  { player: { name: "Nobody Known", position: "WR", teamAbbr: "Dal" } },
];

const EXPECTED = CASES.flatMap((c, index) => (c.fpid === undefined ? [] : [{ index, fpid: c.fpid }]));

async function setup(opts: { keyed: boolean; filler?: number }) {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const rows: Row[] = [...PLAYERS];
    for (let i = 0; i < (opts.filler ?? 0); i++) {
      rows.push({ fpid: 1000 + i, name: `Filler Player${i}`, position: "WR", team: "LV" });
    }
    for (const row of rows) {
      await ctx.db.insert("players", {
        ...row,
        ...(opts.keyed ? playerMatchFields(row.name) : {}),
        updatedAt: 0,
      });
    }
  });
  return t;
}

// Counts documents read from players through ctx.db.query, and whole-table
// collect()s, so a test can tell the indexed path from the full read.
function countingCtx(ctx: QueryCtx) {
  const stats = { docsRead: 0, fullReads: 0 };
  const wrap = (query: object, indexed: boolean): unknown =>
    new Proxy(query, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = (value as (...a: unknown[]) => unknown).apply(target, args);
          if (prop === "collect" || prop === "take") {
            return (result as Promise<unknown[]>).then((rows) => {
              stats.docsRead += rows.length;
              if (prop === "collect" && !indexed) stats.fullReads += 1;
              return rows;
            });
          }
          if (prop === "first" || prop === "unique") {
            return (result as Promise<unknown>).then((doc) => {
              if (doc) stats.docsRead += 1;
              return doc;
            });
          }
          return wrap(result as object, indexed || prop === "withIndex");
        };
      },
    });
  const db = new Proxy(ctx.db, {
    get(target, prop) {
      if (prop === "query") return (table: "players") => wrap(target.query(table), false);
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return { ctx: { ...ctx, db } as QueryCtx, stats };
}

describe("matchPlayersToFpids", () => {
  it("matches the same players through the full read and through the indexes", async () => {
    const legacy = await setup({ keyed: false });
    const legacyResult = await legacy.run(async (ctx) => {
      const counted = countingCtx(ctx);
      const matches = await matchPlayersToFpids(counted.ctx, CASES.map((c) => c.player));
      return { matches, stats: counted.stats };
    });
    expect(legacyResult.matches).toEqual(EXPECTED);
    expect(legacyResult.stats.fullReads).toBe(1);

    const indexed = await setup({ keyed: true });
    const indexedResult = await indexed.run(async (ctx) => {
      const counted = countingCtx(ctx);
      const matches = await matchPlayersToFpids(counted.ctx, CASES.map((c) => c.player));
      return { matches, stats: counted.stats };
    });
    expect(indexedResult.matches).toEqual(EXPECTED);
    expect(indexedResult.stats.fullReads).toBe(0);
  });

  it("reads only the rows it needs once players are keyed, however big the table", async () => {
    const t = await setup({ keyed: true, filler: 400 });
    const roster = CASES.slice(0, 6).map((c) => c.player);
    const stats = await t.run(async (ctx) => {
      const counted = countingCtx(ctx);
      await matchPlayersToFpids(counted.ctx, roster);
      return counted.stats;
    });
    expect(stats.fullReads).toBe(0);
    // A hit or two per player, not the 414-row table.
    expect(stats.docsRead).toBeLessThanOrEqual(roster.length * 2);
  });

  it("falls back to the full read while any row still lacks its keys", async () => {
    const t = await setup({ keyed: true });
    await t.run(async (ctx) => {
      await ctx.db.insert("players", { fpid: 99, name: "Late Row", position: "TE", team: "SEA", updatedAt: 0 });
    });
    const result = await t.run(async (ctx) => {
      const counted = countingCtx(ctx);
      const matches = await matchPlayersToFpids(counted.ctx, [
        ...CASES.map((c) => c.player),
        { name: "Late Row", position: "TE", teamAbbr: "Sea" },
      ]);
      return { matches, stats: counted.stats };
    });
    expect(result.stats.fullReads).toBe(1);
    expect(result.matches).toEqual([...EXPECTED, { index: CASES.length, fpid: 99 }]);
  });

  it("uses the full read for a list too long for per-player lookups", async () => {
    const t = await setup({ keyed: true });
    const many = Array.from({ length: INDEXED_MATCH_MAX_PLAYERS + 1 }, () => CASES[0]!.player);
    const result = await t.run(async (ctx) => {
      const counted = countingCtx(ctx);
      const matches = await matchPlayersToFpids(counted.ctx, many);
      return { count: matches.length, stats: counted.stats };
    });
    expect(result.stats.fullReads).toBe(1);
    expect(result.count).toBe(many.length);
  });
});

describe("player name keys", () => {
  it("upsertPlayers writes the keys and starts a backfill for rows it didn't touch", async () => {
    vi.useFakeTimers();
    const t = await setup({ keyed: false });
    await t.mutation(api.players.upsertPlayers, {
      rows: [{ fpid: 1, name: "Josh Allen", position: "QB", team: "BUF" }],
    });
    const josh = await t.run((ctx) =>
      ctx.db.query("players").withIndex("by_fpid", (q) => q.eq("fpid", 1)).unique(),
    );
    expect(josh).toMatchObject(playerMatchFields("Josh Allen"));

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await t.run((ctx) => ctx.db.query("players").collect());
    for (const row of rows) {
      expect(row).toMatchObject(playerMatchFields(row.name));
    }
  });

  it("backfills in batches until every row is keyed", async () => {
    vi.useFakeTimers();
    const t = await setup({ keyed: false, filler: 250 });
    const first = await t.mutation(internal.players.backfillPlayerMatchKeys, {});
    expect(first).toEqual({ patched: 200, done: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const unkeyed = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((row) => row.yahooNameKey === undefined),
    );
    expect(unkeyed).toEqual([]);
  });

  it("keeps the last-name key on the shared normalizer", () => {
    expect(playerMatchFields("Velus Jones Jr.")).toEqual({
      yahooNameKey: "velus jones",
      matchName: "velus jones",
      matchLastName: "jones",
    });
    expect(playerMatchFields("Ja'Marr Chase")).toEqual({
      yahooNameKey: "jamarr chase",
      matchName: "ja marr chase",
      matchLastName: "chase",
    });
  });
});
