import { v } from "convex/values";
import { mutation, query } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireDraftOwner, requireSeasonOwner } from "../../lib/access";
import { getPreviousSeason } from "./history";
import { invalidateSeasonDraftValues } from "./carried";
import { resolveLeagueType } from "../../leagueType";

// Story 473: InfiniDraft's guided league setup. One question per screen;
// each step saves through the same mutations Settings uses (updateSeason,
// setDraftType, setKeeperRules, setDraftOrder, ...). This file holds the
// pieces only setup needs: where the commissioner is in the flow, the
// League Type choice, and last season's rosters for the keepers step.

// The flow's steps, in order (src/pages/Setup/steps.ts mirrors this list).
// Kept loose (any string) in the schema so the flow can gain or reorder
// steps without a migration; an unknown saved step resumes at "type".
export const DRAFT_SETUP_STEPS = [
  "type",
  "teams",
  "scoring",
  "draftType",
  "roster",
  "budget",
  "order",
  "start",
  "keeperRules",
  "pickKeepers",
  "strategy",
  "review",
] as const;

// Saves the step the commissioner reached (so leaving and coming back
// resumes there), or marks setup finished. Owner only. Allowed after the
// draft starts too: finishing setup changes no league setting.
export const setDraftSetupStep = mutation({
  args: {
    seasonId: v.id("seasons"),
    step: v.string(),
    completed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireSeasonOwner(ctx, args.seasonId);
    await ctx.db.patch(args.seasonId, {
      draftSetupStep: args.step,
      ...(args.completed ? { draftSetupCompletedAt: Date.now() } : {}),
    });
    return null;
  },
});

const leagueKindValidator = v.union(
  v.literal("redraft"),
  v.literal("keeper"),
  v.literal("dynasty"),
  v.literal("guillotine"),
);

export type LeagueKind = "redraft" | "keeper" | "dynasty" | "guillotine";

// The League Type step's four choices (Drew, Dec 22), stored as the
// existing seasons.leagueType plus the keepers switch: Keeper is a redraft
// league with keepers on; the others have keepers off. Only Keeper shows
// the keepers steps. Still editable after the start (story 491); existing
// keepers stay where they are.
export const setLeagueKind = mutation({
  args: { seasonId: v.id("seasons"), kind: leagueKindValidator },
  handler: async (ctx, args) => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    await ctx.db.patch(args.seasonId, {
      leagueType: args.kind === "keeper" ? "redraft" : args.kind,
      useKeepers: args.kind === "keeper",
    });
    // A dynasty league's carried rosters are off the draft board (story
    // 477), so a change to or from dynasty clears the cached values.
    if ((resolveLeagueType(season) === "dynasty") !== (args.kind === "dynasty")) {
      await invalidateSeasonDraftValues(ctx, args.seasonId);
    }
    return null;
  },
});

// A dynasty league's taxi squad size (schema.ts's seasons.taxiSlots, story
// 477): the Roster step's Taxi row for a league set up by hand. A Sleeper
// league's roster sync overwrites it with Sleeper's own number.
export const MAX_TAXI_SLOTS = 10;
export const setTaxiSlots = mutation({
  args: { seasonId: v.id("seasons"), taxiSlots: v.number() },
  handler: async (ctx, args) => {
    await requireSeasonOwner(ctx, args.seasonId);
    if (
      !Number.isInteger(args.taxiSlots) ||
      args.taxiSlots < 0 ||
      args.taxiSlots > MAX_TAXI_SLOTS
    ) {
      throw new Error(`Taxi spots must be a whole number from 0 to ${MAX_TAXI_SLOTS}.`);
    }
    await ctx.db.patch(args.seasonId, { taxiSlots: args.taxiSlots });
    return null;
  },
});

// Reads a season's League Type choice back out of leagueType + useKeepers.
// A season with keepers on counts as Keeper unless it's dynasty or
// guillotine. Absent useKeepers means on (schema.ts's useKeepers comment),
// so leagues from before setup keep their keepers.
export function leagueKindOf(
  season: Pick<Doc<"seasons">, "leagueType" | "useKeepers">,
): LeagueKind {
  if (season.leagueType === "dynasty") return "dynasty";
  if (season.leagueType === "guillotine") return "guillotine";
  return season.useKeepers !== false ? "keeper" : "redraft";
}

// Matches last season's teams to this season's: your own team by its
// isSelf flag, then by exact name (case and spacing ignored), then by
// position in the list. Imported history teams carry only a name (see
// leagues.ts's importPreviousSeasonHistory), so a renamed team falls back
// to list order.
function matchPreviousTeams(
  current: Doc<"seasonTeams">[],
  previous: Doc<"seasonTeams">[],
): Map<Id<"seasonTeams">, Id<"seasonTeams">> {
  const normalize = (name: string) => name.trim().toLowerCase();
  const byPrevious = new Map<Id<"seasonTeams">, Id<"seasonTeams">>();
  const takenCurrent = new Set<Id<"seasonTeams">>();
  const link = (prev: Doc<"seasonTeams">, cur: Doc<"seasonTeams">) => {
    byPrevious.set(prev._id, cur._id);
    takenCurrent.add(cur._id);
  };

  const prevSelf = previous.find((t) => t.isSelf);
  const curSelf = current.find((t) => t.isSelf);
  if (prevSelf && curSelf) link(prevSelf, curSelf);

  for (const prev of previous) {
    if (byPrevious.has(prev._id)) continue;
    const match = current.find(
      (cur) =>
        !takenCurrent.has(cur._id) && normalize(cur.name) === normalize(prev.name),
    );
    if (match) link(prev, match);
  }

  const sortedCurrent = [...current].sort((a, b) => a.order - b.order);
  const sortedPrevious = [...previous].sort((a, b) => a.order - b.order);
  for (const [index, prev] of sortedPrevious.entries()) {
    if (byPrevious.has(prev._id)) continue;
    const cur = sortedCurrent[index];
    if (cur && !takenCurrent.has(cur._id)) link(prev, cur);
  }
  return byPrevious;
}

// Last season's roster for each of this season's teams, for the Pick
// keepers step: every player that team ended last season with (its
// draftPicks rows in the previous season's real draft), with what they
// cost then. Empty when the league has no previous season on record (a
// Custom or ESPN league, or a Sleeper/Yahoo league with no imported
// history). Owner only.
export const getKeeperCandidates = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { season } = await requireSeasonOwner(ctx, args.seasonId);
    const previousSeason = await getPreviousSeason(ctx, season);
    if (!previousSeason) {
      return { previousYear: null, teams: [] };
    }
    const previousDraft = await ctx.db
      .query("drafts")
      .withIndex("by_season_kind", (q) =>
        q.eq("seasonId", previousSeason._id).eq("kind", "real"),
      )
      .first();
    if (!previousDraft) {
      return { previousYear: previousSeason.year, teams: [] };
    }

    const [currentTeams, previousTeams, previousPicks] = await Promise.all([
      ctx.db
        .query("seasonTeams")
        .withIndex("by_season", (q) => q.eq("seasonId", season._id))
        .collect(),
      ctx.db
        .query("seasonTeams")
        .withIndex("by_season", (q) => q.eq("seasonId", previousSeason._id))
        .collect(),
      ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) =>
          q.eq("draftId", previousDraft._id),
        )
        .collect(),
    ]);

    const currentByPrevious = matchPreviousTeams(currentTeams, previousTeams);
    const byTeam = new Map<
      Id<"seasonTeams">,
      {
        fpid: number;
        position: string;
        priorPrice: number | undefined;
        priorRound: number | undefined;
        wasKeeper: boolean;
        keeperStreak: number | undefined;
      }[]
    >();
    for (const pick of previousPicks) {
      const teamId = currentByPrevious.get(pick.teamId);
      if (!teamId) continue;
      const list = byTeam.get(teamId) ?? [];
      list.push({
        fpid: pick.fpid,
        position: pick.position,
        priorPrice: pick.price,
        priorRound: pick.round,
        wasKeeper: pick.isKeeper ?? false,
        keeperStreak: pick.keeperStreak,
      });
      byTeam.set(teamId, list);
    }

    return {
      previousYear: previousSeason.year,
      teams: currentTeams.map((team) => ({
        teamId: team._id,
        candidates: byTeam.get(team._id) ?? [],
      })),
    };
  },
});

// Story 495: the snake/linear strategy preset (design S13). Owner only,
// like the auction budget plan it stands in for. Not locked after the
// start: it only shapes suggestions, never a pick.
const snakeStrategyValidator = v.union(
  v.literal("balanced"),
  v.literal("heroRb"),
  v.literal("zeroRb"),
  v.literal("onesies"),
  v.literal("superflexHeavy"),
);

export const getSnakeStrategy = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    return draft.snakeStrategy ?? null;
  },
});

export const setSnakeStrategy = mutation({
  args: { seasonId: v.id("seasons"), strategy: snakeStrategyValidator },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    await ctx.db.patch(draft._id, { snakeStrategy: args.strategy });
    return null;
  },
});
