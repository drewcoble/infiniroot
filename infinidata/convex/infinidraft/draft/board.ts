import { v } from "convex/values";
import { query } from "../../_generated/server";
import { api } from "../../_generated/api";
import { positionValidator, POSITIONS } from "../../positions";
import { scoringConfigValidator } from "../../scoring";
import { requireDraftOwner } from "../../lib/access";
import { computeTiers, type TierResult } from "./tiers";
import type { DraftValueRow } from "../../draftValues";
import { loadDraftRoomAdp } from "./roomPlayers";

type Position = (typeof POSITIONS)[number];

// getDraftValues' rows are typed with draftValues.ts's DraftValueRow
// (rather than inferred through ctx.runQuery) to avoid a TS7022 circular-type
// error: this file's own export feeds back into the `api` object that
// draftValues.getDraftValues's reference is read from.

// Wraps draftValues.getDraftValues (the existing VBD $ engine) with tiers -
// deliberately NOT joined with draftPicks here. This query's only read
// dependencies are the season + projections (+ getDraftValues' own
// narrowly-scoped keeper read, see below), all stable for the duration of a
// live draft, so it doesn't get invalidated/recomputed on every single pick
// the way a picks-joined version would. Live "is this player drafted" status
// is joined client-side instead (see PlayersLeftTab, which already has a
// listDraftPicks subscription for other reasons) - that join is cheap and
// re-running it on every pick is fine; re-running this VBD computation on
// every pick was the expensive part.
//
// The one intentional exception: getDraftValues itself reads keepers (via
// draftPicks' by_draft_keeper index, scoped to isKeeper===true) to exclude
// them from the pool and adjust $ values. Don't "fix" that into a general
// draftPicks join - it would reintroduce the exact per-pick recompute this
// file avoids. Keepers are set once during setup and don't change during
// the live draft, which is what makes reading them here safe.
export const getDraftBoard = query({
  args: {
    seasonId: v.id("seasons"),
    week: v.string(),
    scoringConfig: scoringConfigValidator,
    position: v.optional(positionValidator),
  },
  handler: async (ctx, args) => {
    await requireDraftOwner(ctx, args.seasonId);

    const valuesResult: { values: DraftValueRow[] } =
      await ctx.runQuery(api.draftValues.getDraftValues, {
        seasonId: args.seasonId,
        week: args.week,
        scoringConfig: args.scoringConfig,
        ...(args.position ? { position: args.position } : {}),
      });
    const { values } = valuesResult;

    // ADP doesn't change during a live draft (same reasoning as the keepers
    // read documented above), so joining it here doesn't reintroduce the
    // per-pick recompute this query otherwise avoids. Read from the draft
    // room's stored player set (one document, see roomPlayers.ts) rather
    // than every rankings row; it holds every ADP under the relevance
    // ceiling in any format, which is every ADP computeTiers uses.
    const adpByFpid = new Map<
      number,
      { adpStd: number; adpHalf: number; adpPpr: number }
    >();
    for (const ranking of await loadDraftRoomAdp(ctx, args.week)) {
      adpByFpid.set(ranking.fpid, ranking);
    }
    const positions = Array.from(new Set(values.map((row) => row.position)));

    // A dynasty league's rows carry their redraft numbers too (story 477):
    // the board tiers on dynasty value, and each row also gets a "winNow"
    // set - redraft dollars, rank and tiers - for the Players tab's Win now
    // switch to swap in.
    const isDynasty = values.some((row) => row.redraftDollarValue !== undefined);
    const tiersByFpid = computeTiers(values, adpByFpid, args.scoringConfig.scoring, {
      dynasty: isDynasty,
    });
    const winNowRows = isDynasty
      ? values.map((row) => ({
          ...row,
          dollarValue: row.redraftDollarValue ?? row.dollarValue,
          valueOverReplacement:
            row.redraftValueOverReplacement ?? row.valueOverReplacement,
          positionRank: row.redraftPositionRank ?? row.positionRank,
        }))
      : [];
    const winNowTiers = isDynasty
      ? computeTiers(winNowRows, adpByFpid, args.scoringConfig.scoring)
      : new Map<number, TierResult>();
    const withTiers = values.map((row, index) => {
      const winNowRow = winNowRows[index];
      const winNowTier = winNowTiers.get(row.fpid);
      return {
        ...row,
        ...tiersByFpid.get(row.fpid)!,
        ...(winNowRow && winNowTier
          ? {
              winNow: {
                dollarValue: winNowRow.dollarValue,
                valueOverReplacement: winNowRow.valueOverReplacement,
                positionRank: winNowRow.positionRank,
                ...winNowTier,
              },
            }
          : {}),
      };
    });

    // Reorder to the blended tierRank (not the incoming points order) per
    // position, so rows arrive in contiguous tier order for consumers that
    // group by tier - see PlayersLeftTab.tsx's groupByTier.
    const byPosition = new Map<Position, typeof withTiers>();
    for (const row of withTiers) {
      const list = byPosition.get(row.position) ?? [];
      list.push(row);
      byPosition.set(row.position, list);
    }
    for (const list of byPosition.values()) {
      list.sort((a, b) => a.tierRank - b.tierRank);
    }

    return {
      rows: positions.flatMap((position) => byPosition.get(position) ?? []),
    };
  },
});
