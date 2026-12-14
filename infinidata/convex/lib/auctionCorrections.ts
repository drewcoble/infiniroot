import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

// Story 97: reading the commissioner's corrections (schema.ts's
// faAuctionCorrections) for the Results tab's run history (cycles.ts's
// listRunReports) and the commissioner report (corrections.ts's
// listCorrections).

export interface CorrectionRow {
  id: Id<"faAuctionCorrections">;
  cycleId: Id<"faAuctionCycles"> | null;
  kind: "voidAward" | "faabAdjustment";
  teamName: string;
  playerName: string | null;
  // A void: the price the win had. An adjustment: the signed change.
  amount: number;
  note: string;
  movedToRunDate: string | null;
  byName: string;
  createdAt: number;
}

// Corrections the viewer may see, oldest first: the commissioner sees
// every one; a manager sees every void (it changed a public result) and
// adjustments to their own teams' FAAB (the ledger is each team's own).
// One indexed read of the season's corrections - a handful per season.
export async function listVisibleCorrections(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  viewer: { isCommissioner: boolean; displayTeamIds: Id<"seasonTeams">[] },
  teams: Doc<"seasonTeams">[],
): Promise<CorrectionRow[]> {
  const rows = await ctx.db
    .query("faAuctionCorrections")
    .withIndex("by_season_cycle", (q) => q.eq("seasonId", seasonId))
    .collect();
  const visible = rows.filter(
    (row) =>
      viewer.isCommissioner ||
      row.kind === "voidAward" ||
      viewer.displayTeamIds.includes(row.teamId),
  );
  if (visible.length === 0) return [];

  const teamName = new Map(teams.map((t) => [t._id, t.name]));
  const userIds = [...new Set(visible.map((row) => row.createdByUserId))];
  const users = await Promise.all(userIds.map((id) => ctx.db.get(id)));
  const byName = new Map(userIds.map((id, i) => [id, users[i]?.name ?? "Commissioner"]));
  const fpids = [...new Set(visible.flatMap((row) => (row.fpid !== undefined ? [row.fpid] : [])))];
  const names = await Promise.all(fpids.map((fpid) => playerName(ctx, fpid)));
  const nameByFpid = new Map(fpids.map((fpid, i) => [fpid, names[i]!]));

  return visible
    .map((row) => ({
      id: row._id,
      cycleId: row.cycleId ?? null,
      kind: row.kind,
      teamName: teamName.get(row.teamId) ?? "Removed team",
      playerName: row.fpid !== undefined ? (nameByFpid.get(row.fpid) ?? null) : null,
      amount: row.amount,
      note: row.note,
      movedToRunDate: row.movedToRunDate ?? null,
      byName: byName.get(row.createdByUserId) ?? "Commissioner",
      createdAt: row.createdAt,
    }))
    .sort((a, b) => a.createdAt - b.createdAt);
}


async function playerName(ctx: QueryCtx, fpid: number): Promise<string> {
  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
    .first();
  return player?.name ?? `Player #${fpid}`;
}
