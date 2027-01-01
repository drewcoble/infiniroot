import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";

const ARGS = { from: "2027", to: "2026", since: 0 };

async function setup(syncSeason: string) {
  const t = convexTest({ schema, modules });
  await t.run(async (ctx) => {
    await ctx.db.insert("injurySyncState", { season: syncSeason, week: "17", updatedAt: 0 });
    const row = { week: "17", status: "Out", statusShort: "O", injuryType: "", comment: "", fetchedAt: 0 };
    await ctx.db.insert("injurySnapshots", { ...row, fpid: 1, season: "2026", kind: "carryForward" });
    await ctx.db.insert("injurySnapshots", { ...row, fpid: 1, season: "2027", kind: "carryForward" });
    await ctx.db.insert("injurySnapshots", { ...row, fpid: 2, season: "2027", kind: "cleared" });
  });
  const list = async () =>
    (await t.run(async (ctx) => ctx.db.query("injurySnapshots").collect())).map(
      (r) => `${r.fpid} ${r.season} ${r.kind}`,
    );
  return { t, list };
}

describe("repairMisfiledSeason", () => {
  it("deletes repeats, moves real events, and leaves the right season alone", async () => {
    const { t, list } = await setup("2026");
    const before = await list();
    const dry = await t.mutation(internal.injurySnapshots.repairMisfiledSeason, ARGS);
    expect(dry).toEqual({ applied: false, deleted: 1, moved: 1 });
    expect(await list()).toEqual(before);

    await t.mutation(internal.injurySnapshots.repairMisfiledSeason, { ...ARGS, apply: true });
    expect(await list()).toEqual(["1 2026 carryForward", "2 2026 cleared"]);
  });

  it("refuses while the cron is still on the wrong season", async () => {
    const { t } = await setup("2027");
    await expect(
      t.mutation(internal.injurySnapshots.repairMisfiledSeason, { ...ARGS, apply: true }),
    ).rejects.toThrow("not 2026");
  });
});
