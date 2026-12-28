import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";

// A league's weekly-elimination format, orthogonal to draftType.ts's
// DraftType - a guillotine league still drafts snake or auction, it just
// also cuts the lowest weekly score every week (see
// convex/infinileague/season/eliminationWatch.ts).
//
// "dynasty" (story 473's League Type step): rosters carry over and the
// draft is rookies only (stories 477/478 build that out). A keeper league
// is "redraft" plus seasons.useKeepers.
export const leagueTypeValidator = v.union(
  v.literal("redraft"),
  v.literal("guillotine"),
  v.literal("dynasty"),
);

export type LeagueType = "redraft" | "guillotine" | "dynasty";

// Optional on seasons for the same reason draftType is (see schema.ts's
// comment on seasons.draftType and draftType.ts's resolveDraftType) -
// existing rows predate this field, absence means "redraft" (i.e. exactly
// pre-feature behavior) rather than a backfill migration.
export function resolveLeagueType(
  season: Pick<Doc<"seasons">, "leagueType">,
): LeagueType {
  return season.leagueType ?? "redraft";
}
