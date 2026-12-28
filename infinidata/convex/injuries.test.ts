import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";

/**
 * Injury refresh writes the draft room's injuryStatuses only when a
 * designation changes (story 457): an unchanged fetch, a comment-only edit
 * and Jev's assessment writes all leave it untouched, so the draft room's
 * getInjuryStatuses query is never invalidated by them.
 */

type Row = {
  fpid: number;
  status: string;
  statusShort: string;
  injuryType: string;
  comment: string;
  practice1: string | null;
  practice2: string | null;
  practice3: string | null;
  practiceReportInjuryType: string | null;
};

function row(fpid: number, status: string, statusShort: string, comment = ""): Row {
  return {
    fpid,
    status,
    statusShort,
    injuryType: "Knee",
    comment,
    practice1: null,
    practice2: null,
    practice3: null,
    practiceReportInjuryType: null,
  };
}

const BASE = [row(1, "Questionable", "Q"), row(2, "Out", "O"), row(3, "IR", "IR")];

function setup() {
  return convexTest({ schema, modules });
}

async function fetchRows(t: ReturnType<typeof setup>, rows: Row[], week = "15") {
  return await t.mutation(internal.injuries.applyInjuryFetch, {
    season: "2026",
    week,
    rows,
  });
}

// fpid -> the status row's identity, to tell an untouched row from a
// rewritten one.
async function statusRows(t: ReturnType<typeof setup>) {
  const rows = await t.run(async (ctx) => ctx.db.query("injuryStatuses").collect());
  return new Map(rows.map((r) => [r.fpid, r]));
}

describe("applyInjuryFetch -> injuryStatuses", () => {
  it("fills injuryStatuses on the first fetch, with only the designation fields", async () => {
    const t = setup();
    const result = await fetchRows(t, BASE);
    expect(result.statusesWritten).toBe(3);

    const statuses = await t.query(api.injuries.getInjuryStatuses, {});
    expect(statuses.sort((a, b) => a.fpid - b.fpid)).toEqual([
      { fpid: 1, status: "Questionable", statusShort: "Q" },
      { fpid: 2, status: "Out", statusShort: "O" },
      { fpid: 3, status: "IR", statusShort: "IR" },
    ]);
  });

  it("writes nothing to injuryStatuses when nothing changed", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    const before = await statusRows(t);

    const result = await fetchRows(t, BASE);
    expect(result.statusesWritten).toBe(0);
    expect(result.updated).toBe(0);
    expect(await statusRows(t)).toEqual(before);
  });

  it("leaves injuryStatuses alone on a comment-only change", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    const before = await statusRows(t);

    const result = await fetchRows(t, [
      row(1, "Questionable", "Q", "Limited in practice Wednesday"),
      BASE[1]!,
      BASE[2]!,
    ]);
    expect(result.updated).toBe(1);
    expect(result.statusesWritten).toBe(0);
    expect(await statusRows(t)).toEqual(before);
  });

  it("rewrites only the player whose designation changed", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    const before = await statusRows(t);

    const result = await fetchRows(t, [row(1, "Out", "O"), BASE[1]!, BASE[2]!]);
    expect(result.statusesWritten).toBe(1);

    const after = await statusRows(t);
    expect(after.get(1)).toMatchObject({ _id: before.get(1)!._id, status: "Out", statusShort: "O" });
    expect(after.get(2)).toEqual(before.get(2));
    expect(after.get(3)).toEqual(before.get(3));
  });

  it("adds new injuries and drops recovered players", async () => {
    const t = setup();
    await fetchRows(t, BASE);

    const result = await fetchRows(t, [BASE[0]!, BASE[1]!, row(4, "Doubtful", "D")]);
    expect(result.removed).toBe(1);
    expect(result.statusesWritten).toBe(2);
    const after = await statusRows(t);
    expect([...after.keys()].sort()).toEqual([1, 2, 4]);
  });

  it("keeps status rows when the removal guard skips a suspect partial fetch", async () => {
    const t = setup();
    const many = Array.from({ length: 25 }, (_, i) => row(100 + i, "Questionable", "Q"));
    await fetchRows(t, many);

    const result = await fetchRows(t, many.slice(0, 5));
    expect(result.removalSkipped).toBe(true);
    expect(result.statusesWritten).toBe(0);
    expect((await statusRows(t)).size).toBe(25);
  });

  it("is untouched by Jev's assessment write, which InfiniLeague still reads", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    const before = await statusRows(t);
    const injury = await t.run(async (ctx) =>
      ctx.db
        .query("injuries")
        .withIndex("by_fpid", (q) => q.eq("fpid", 1))
        .unique(),
    );

    const stored = await t.mutation(internal.infinileague.injuryAssessment.storeAssessment, {
      injuryId: injury!._id,
      expectedUpdatedAt: injury!.updatedAt,
      probabilityOfPlaying: 0.6,
      assessment: { assessedAt: 1, model: "jev-test", aggravationRisk: 0.3 },
    });
    expect(stored).toBe(true);
    expect(await statusRows(t)).toEqual(before);

    const full = await t.query(api.injuries.getInjuries, {});
    expect(full.find((r) => r.fpid === 1)).toMatchObject({
      probabilityOfPlaying: 0.6,
      assessment: { model: "jev-test" },
    });
  });
});

describe("backfillInjuryStatuses", () => {
  it("fills from the injuries table and then writes nothing", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    // Simulate the table not existing yet (state right after deploy).
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("injuryStatuses").collect()) await ctx.db.delete(r._id);
    });

    expect(await t.mutation(internal.injuries.backfillInjuryStatuses, {})).toEqual({ written: 3 });
    expect((await statusRows(t)).size).toBe(3);
    expect(await t.mutation(internal.injuries.backfillInjuryStatuses, {})).toEqual({ written: 0 });
  });

  it("removes a duplicate row for the same player", async () => {
    const t = setup();
    await fetchRows(t, BASE);
    await t.run(async (ctx) => {
      await ctx.db.insert("injuryStatuses", { fpid: 1, status: "Questionable", statusShort: "Q" });
    });

    expect(await t.mutation(internal.injuries.backfillInjuryStatuses, {})).toEqual({ written: 1 });
    expect((await t.query(api.injuries.getInjuryStatuses, {})).length).toBe(3);
  });
});
