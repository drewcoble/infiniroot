import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Box, Group, Stack, Text } from "@mantine/core";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import {
  GlassDraftPlayerRow,
  type GlassDraftPlayerRowData,
} from "../../components/cards/GlassDraftPlayerRow";
import { draftPlayerStats } from "../../components/cards/draftPlayerStats";
import { tagActions } from "../../components/cards/draftCardActions";
import { useOpenRowRange } from "../../components/cards/useOpenRowRange";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import {
  POSITIONS,
  type DraftBoardRow,
  type DraftTierRow,
  type PlayerTag,
  type Position,
  type ValueGap,
} from "../../types";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { useTeamBudget } from "../../hooks/useTeamBudget";
import { usePlanSlots } from "../../hooks/usePlanSlots";
import { useDraftRoomPlayers } from "../../hooks/useDraftRoomPlayers";
import { useDraftInjuries } from "../../hooks/useDraftInjuries";
import {
  isNearAnyOpenSlot,
  matchPlanSlot,
  type PlanSlotMatch,
} from "../../lib/planRecommendation";
import {
  filterRelevantPlayers,
  scoringConfigFromSeason,
} from "@shared/relevantPlayers";
import { recommendationFor, groupByTier } from "../../lib/draftRecommendation";
import { POSITION_COLORS } from "@shared/positionColors";
import { buildStandardValueByFpid } from "../../lib/standardValues";
import { compareSortValues, type SortDir } from "../../lib/tableSort";
import { buildBlendedAdpByFpid, buildOurRankByFpid } from "../../lib/valueRank";
import { MOBILE_STATS_ROW_HEIGHT, WEEK } from "../../constants/general";
import { BUDGET_MATCH_WINDOW } from "../../constants/playersLeft";
import { PlayerDetailModal } from "../../components/PlayerDetailModal";
import { isPickOpen, usePickClockView } from "../../hooks/usePickClock";
import {
  computeConsistencyThresholds,
  getConsistencyLabel,
  type ConsistencyLabel,
} from "../../lib/consistency";
import { PlayerBar } from "./components/PlayerBar";
import { getErrorMessage } from "@shared/errors";
import { GlassSkeletonList } from "../../components/cards/GlassSkeletonList";
import { CARD_GAP } from "@shared/glass/GlassSlot";
import { nflSeasonYear } from "@shared/nflSeason";

type BoardView = "bar" | "table";

// Same namespaced-key convention as lib/leagueStorage.ts - not user-scoped
// like that one, since which layout a person prefers isn't account data,
// just a device-local display preference.
const PLAYERS_VIEW_STORAGE_KEY = "infinidraft:playersView";

// Starting estimate for a glass player row + the gap below it - the
// virtualizer measures each rendered row after that.
const PLAYER_ROW_ESTIMATE = 70;

function getStoredView(): BoardView {
  return localStorage.getItem(PLAYERS_VIEW_STORAGE_KEY) === "table"
    ? "table"
    : "bar";
}

// Cards-view sort (Bar view stays tier-grouped regardless): "rank" is this
// app's own cross-position rank, "dollar" is $ (auction) or ADP (snake/
// linear), "market" the gap to the market.
type SortKey = "rank" | "dollar" | "market" | "pts";

const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  dollar: "desc",
  market: "desc",
  pts: "desc",
  rank: "asc",
};

// "dollar" is auction's $ value (highest first) but snake/linear's ADP
// (lowest/earliest number first) - same format-aware flip PlayersTable.tsx's
// own defaultSortDirFor uses. "market"/vs-ADP both want "best value first"
// (highest positive diff), so that one doesn't need a format-aware override.
function defaultSortDirFor(key: SortKey, isAuction: boolean): SortDir {
  if (key === "dollar" && !isAuction) return "asc";
  return DEFAULT_SORT_DIR[key];
}

interface PlayersLeftTabProps {
  seasonId: Id<"seasons">;
  selfTeamId: Id<"seasonTeams">;
}

export function PlayersLeftTab({ seasonId, selfTeamId }: PlayersLeftTabProps) {
  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((s) => s._id === seasonId);
  // AUCTION.md/SNAKE.md's standard `(settings.draftType ?? "auction") ===
  // "auction"` frontend pattern - determines whether the value column/
  // primary action show $/Nominate (auction) or ADP/Draft (snake/linear).
  const isAuction = (settings?.draftType ?? "auction") === "auction";
  const isSuperflex = (settings?.rosterSlots.SUPERFLEX ?? 0) > 0;
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Restored from localStorage (see getStoredView) rather than always
  // starting on "bar" - reselecting "Bars"/"Table" every time you come back
  // to this tab (or reload mid-draft) got old fast.
  const [view, setView] = useState<BoardView>(getStoredView);
  // null until a Sort option's been picked - Cards view defaults to $
  // (auction) / our rank (snake/linear) until then. Bar view always uses
  // tier order regardless of this state.
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  // Narrows which position sections render, in both bar and table view -
  // useful even in the bar view's already position-grouped layout once a
  // league has many active positions and scrolling past ones you're not
  // drafting for gets tedious.
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([
    ...POSITIONS,
  ]);
  // One search box narrows every position section at once (both bar and
  // table view read from the same rowsByPosition map below), rather than
  // needing a separate search per position.
  const [search, setSearch] = useState("");
  // Dynasty leagues (story 477): the board reads dynasty values, and Win
  // now swaps in this season's redraft values for a contender. Players tab
  // only - the board, My Team and the report card stay on dynasty.
  const [valueMode, setValueMode] = useState<"dynasty" | "winNow">("dynasty");
  // Deliberately a separate subscription from listDraftPicks below - this
  // query's only read dependencies are draftSettings + projections, so it
  // doesn't get invalidated/recomputed (the expensive VBD ranking) every
  // time a pick happens elsewhere in the draft. Live drafted-status is
  // joined in client-side from `picks` instead (see `board` below).
  const draftBoardResult = useQuery(
    api.infinidraft.draft.board.getDraftBoard,
    settings
      ? {
          seasonId,
          week: WEEK,
          scoringConfig: scoringConfigFromSeason(settings),
        }
      : "skip",
  ) as { rows: DraftTierRow[] } | undefined;
  const isDynastyBoard = (draftBoardResult?.rows ?? []).some((row) => row.winNow);
  const tieredValues = useMemo(() => {
    const rows = draftBoardResult?.rows;
    if (!rows || valueMode !== "winNow") return rows;
    // Bars and Cards both order by tierRank themselves, so swapping the
    // numbers is enough.
    return rows.map((row) => (row.winNow ? { ...row, ...row.winNow } : row));
  }, [draftBoardResult, valueMode]);
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  const activeNomination = useQuery(api.infinidraft.draft.picks.getActiveNomination, {
    seasonId,
  });
  const { adpByFpid, rookieFpids } = useDraftRoomPlayers(WEEK, picks);
  const injuriesByFpid = useDraftInjuries();
  const playerTags = useQuery(api.infinidraft.draft.tags.listPlayerTags, {
    seasonId,
  });
  const nominationConfig = useQuery(
    api.infinidraft.draft.nominationOrder.getNominationConfig,
    { seasonId },
  );
  // Only fetched when a nomination order is configured - same "who gets
  // credited" logic as DraftTopBar's nominatingTeamId below.
  const currentNominator = useQuery(
    api.infinidraft.draft.nominationOrder.getCurrentNominator,
    nominationConfig?.nominationOrder ? { seasonId } : "skip",
  );
  // Snake/linear only - who's on the clock right now, so the detail
  // card's Draft action credits the right team (same resolution the TV
  // board and SnakeDraftTab.tsx use, keeper-aware).
  const snakeBoard = useQuery(
    api.infinidraft.draft.pickSlots.getSnakeBoardPublic,
    isAuction ? "skip" : { seasonId },
  );
  // The pick clock's few seconds between picks, when Draft isn't open.
  const pickClock = useQuery(
    api.infinidraft.draft.pickClock.getPickClockPublic,
    isAuction ? "skip" : { seasonId },
  );
  const pickOpen = isPickOpen(usePickClockView(pickClock));
  // Same "stable for the live draft" reasoning as tieredValues/ADP
  // above - last season's stats and this season's projections don't change
  // mid-draft, so this is its own subscription rather than folded into
  // getDraftBoard. `season` is only set on leagues advanced through
  // cloneDraftSettings, so leagues created directly fall back to the
  // current NFL season - the same thing convex/lib/dataFetch.ts's
  // currentSeason() does server-side (fine here since this is frontend
  // code, not a Convex query - queries can't read the wall clock, but
  // components aren't restricted that way).
  const thisSeason = settings?.year ?? nflSeasonYear(Date.now());
  const standardValues = useQuery(api.standardValues.getStandardValues, {
    season: thisSeason,
  });
  const valueGaps = useQuery(
    api.valueGaps.getAllValueGaps,
    settings
      ? {
          week: WEEK,
          scoringConfig: scoringConfigFromSeason(settings),
          lastSeason: String(Number(thisSeason) - 1),
        }
      : "skip",
  );
  // Consistency rating (see src/lib/consistency.ts) - same query/shape as
  // PlayersTable.tsx, unfiltered since this board spans every position.
  const seasonStats = useQuery(
    api.playerPoints.getAllSeasonStats,
    settings
      ? {
          season: String(Number(thisSeason) - 1),
          scoringConfig: scoringConfigFromSeason(settings),
        }
      : "skip",
  );
  const setPlayerTag = useMutation(api.infinidraft.draft.tags.setPlayerTag);
  const nominate = useMutation(api.infinidraft.draft.picks.nominate);
  const draftPick = useMutation(api.infinidraft.draft.picks.draftPick);
  const stats = useTeamBudget(seasonId, selfTeamId);
  const planSlots = usePlanSlots(seasonId, selfTeamId);

  // Who gets credited on a nomination made from this board - mirrors
  // DraftTopBar's identical nominatingTeamId logic exactly, so a nomination
  // started here attributes the same way one started from the top bar
  // would. No fallback team when an order is configured but no one's
  // "current" (the manual/no-one state) - defaulting silently would
  // misattribute the nomination.
  const nominatingTeamId = nominationConfig?.nominationOrder
    ? (currentNominator?.currentTeamId ?? undefined)
    : selfTeamId;
  // Snake/linear equivalent of nominatingTeamId above - a direct pick is
  // always "for" whoever's actually on the clock, falling back to the
  // viewer's own team before the board resolves (same fallback shape as
  // nominatingTeamId, just sourced from getSnakeBoardPublic instead of
  // getCurrentNominator since snake has no separate nomination order to
  // consult). Picking "as" a different team is still possible from the
  // dedicated Draft tab (SnakeDraftTab.tsx) if a commissioner needs it.

  const consistencyByFpid = useMemo(() => {
    const map = new Map<number, ConsistencyLabel>();
    if (!settings || !seasonStats) return map;
    const byPosition = new Map<Position, typeof seasonStats>();
    for (const row of seasonStats) {
      const list = byPosition.get(row.position) ?? [];
      list.push(row);
      byPosition.set(row.position, list);
    }
    for (const [position, rows] of byPosition) {
      const thresholds = computeConsistencyThresholds(position, rows);
      for (const row of rows) {
        const label = getConsistencyLabel(position, row, thresholds);
        if (label) map.set(row.fpid, label);
      }
    }
    return map;
  }, [settings, seasonStats]);

  const tagByFpid = useMemo(() => {
    const map = new Map<number, PlayerTag>();
    for (const row of playerTags ?? []) map.set(row.fpid, row.tag);
    return map;
  }, [playerTags]);

  const pickByFpid = useMemo(() => {
    const map = new Map<number, Doc<"draftPicks">>();
    for (const pick of picks ?? []) map.set(pick.fpid, pick);
    return map;
  }, [picks]);

  const valueGapByFpid = useMemo(() => {
    const map = new Map<number, ValueGap>();
    for (const gap of valueGaps ?? []) map.set(gap.fpid, gap);
    return map;
  }, [valueGaps]);

  const standardValueByFpid = useMemo(
    () =>
      buildStandardValueByFpid(
        standardValues,
        settings?.scoring ?? "PPR",
        isSuperflex,
      ),
    [standardValues, settings, isSuperflex],
  );

  // Snake/linear's "ADP" and "our rank" columns - shared with
  // PlayersTable.tsx (pre-draft) via lib/valueRank.ts's
  // buildBlendedAdpByFpid/buildOurRankByFpid, so the two never compute a
  // different number for the same player. See those functions' own
  // comments for the full reasoning.
  const blendedAdpByFpid = useMemo(
    () =>
      buildBlendedAdpByFpid(
        adpByFpid,
        standardValueByFpid,
        isSuperflex,
        settings?.scoring ?? "PPR",
      ),
    [adpByFpid, standardValueByFpid, isSuperflex, settings?.scoring],
  );
  const ourRankByFpid = useMemo(
    () =>
      buildOurRankByFpid(tieredValues, adpByFpid, settings?.scoring ?? "PPR"),
    [tieredValues, adpByFpid, settings?.scoring],
  );

  // The cheap join: re-runs on every pick, but only touches the small
  // tieredValues/picks arrays already in memory - no server recompute.
  const board: DraftBoardRow[] | undefined = useMemo(() => {
    if (!tieredValues) return undefined;
    return tieredValues.map((row) => {
      const pick = pickByFpid.get(row.fpid);
      return {
        ...row,
        drafted: pick !== undefined,
        ...(pick
          ? { draftedByTeamId: pick.teamId, draftedPrice: pick.price }
          : {}),
      };
    });
  }, [tieredValues, pickByFpid]);

  const activePositions = useMemo(() => {
    if (!settings) return [];
    return POSITIONS.filter(
      (pos) =>
        settings.rosterSlots[pos] > 0 ||
        settings.flexPositions.includes(pos) ||
        settings.superflexPositions.includes(pos),
    );
  }, [settings]);

  const openSlotsByPosition = useMemo(() => {
    const counts = new Map<Position, number>();
    if (!settings || !picks) return counts;
    const filledSlotKeys = new Set(
      picks
        .filter((pick) => pick.teamId === selfTeamId)
        .map((pick) => pick.planSlotKey)
        .filter((key): key is string => !!key),
    );
    for (const slot of expandRosterSlots(settings.rosterSlots)) {
      if (slot.position && !filledSlotKeys.has(slot.key)) {
        counts.set(slot.position, (counts.get(slot.position) ?? 0) + 1);
      }
    }
    return counts;
  }, [settings, picks, selfTeamId]);

  // Drafted players are hidden entirely rather than shown faded - once
  // they're off the board they're no longer a decision to weigh here.
  // getDraftBoard returns every player Sleeper has a projection for
  // (hundreds of deep-bench/practice-squad guys per position) - trimmed
  // down to actually draft-relevant ones with the same ADP-based filter
  // PlayersTable/DraftTab already use, or this tab renders (and Tooltips)
  // hundreds of bars nobody would ever nominate.
  const positionRows = useMemo(() => {
    const adpRelevant = settings
      ? filterRelevantPlayers(
          board ?? [],
          activePositions,
          settings.scoring,
          adpByFpid,
          (row) => row.points,
        )
      : [];
    // A dynasty board (story 477) also keeps anyone FantasyCalc values -
    // rookies and young stashes often have no redraft ADP yet - the same
    // rule its server-side tiers use.
    const adpRelevantFpids = new Set(adpRelevant.map((row) => row.fpid));
    const relevant = isDynastyBoard
      ? (board ?? []).filter(
          (row) =>
            adpRelevantFpids.has(row.fpid) ||
            (activePositions.includes(row.position) && (row.dynastyValue ?? 0) > 0),
        )
      : adpRelevant;
    const query = search.trim().toLowerCase();
    const map = new Map<Position, DraftBoardRow[]>();
    // This league's overall rank over every draft-relevant player,
    // drafted or not, so the best player left reads 180, not 1 (same as
    // infinileague's Players board, whose ranks are global too). Auction:
    // $ order, as on the pre-draft list; snake/linear use ourRankByFpid
    // straight (see rowData).
    const ranked = isAuction
      ? [...relevant].sort((a, b) => b.dollarValue - a.dollarValue || a.tierRank - b.tierRank)
      : [];
    const overallRank = new Map(ranked.map((row, index) => [row.fpid, index + 1]));
    for (const row of relevant) {
      if (row.drafted) continue;
      if (query && !row.name.toLowerCase().includes(query)) continue;
      const list = map.get(row.position) ?? [];
      list.push(row);
      map.set(row.position, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.tierRank - b.tierRank);
    }
    return { map, overallRank };
  }, [board, settings, activePositions, adpByFpid, search, isAuction, isDynastyBoard]);
  const rowsByPosition = positionRows.map;
  const overallRankByFpid = positionRows.overallRank;

  // Across the whole board, not just whatever positions selectedPositions
  // currently has toggled visible - see lib/draftRecommendation.ts's
  // barWidth for why this needs to be the same regardless of the position
  // filter, so a $20 player's bar is always the same width no matter which
  // positions happen to be shown at the moment.
  const highestVisibleDollarValue = useMemo(() => {
    let max = 0;
    for (const rows of rowsByPosition.values()) {
      for (const row of rows) {
        if (row.dollarValue > max) max = row.dollarValue;
      }
    }
    return max;
  }, [rowsByPosition]);

  // Which of the team's still-open budget-plan slots each visible player's
  // market value best matches (e.g. a $23 WR reads against WR2's $23 budget
  // rather than WR1's $40, even though WR1 is the "first" open WR slot) -
  // drives fitsBudget and the plan-slot line in each bar's tooltip. Only
  // ever populated when a budget plan has been saved; without one there's
  // nothing to match against. Auction-only in practice - a snake/linear
  // league never has a saved $ budget plan, so planSlots stays undefined and
  // this map stays empty for it.
  const planMatchByFpid = useMemo(() => {
    const map = new Map<number, PlanSlotMatch>();
    if (!planSlots) return map;
    for (const list of rowsByPosition.values()) {
      for (const row of list) {
        const match = matchPlanSlot(
          row.position,
          row.dollarValue,
          planSlots.openSlots,
          planSlots.amounts,
          planSlots.flexPositions,
          planSlots.superflexPositions,
        );
        if (match) map.set(row.fpid, match);
      }
    }
    return map;
  }, [rowsByPosition, planSlots]);

  // Whether each visible player's $ value is within BUDGET_MATCH_WINDOW of
  // the budgeted amount for *any* still-open slot eligible for their
  // position, not just the single closest-matched one planMatchByFpid
  // narrows to - drives the highlight called out in the legend text below.
  // A window (not "at or under") on purpose - the goal is a small,
  // glanceable set of players worth bidding on right now, not everything
  // technically affordable. Same auction-only caveat as planMatchByFpid.
  const budgetMatchByFpid = useMemo(() => {
    const map = new Map<number, boolean>();
    if (!planSlots) return map;
    for (const list of rowsByPosition.values()) {
      for (const row of list) {
        map.set(
          row.fpid,
          isNearAnyOpenSlot(
            row.position,
            row.dollarValue,
            planSlots.openSlots,
            planSlots.amounts,
            planSlots.flexPositions,
            planSlots.superflexPositions,
            BUDGET_MATCH_WINDOW,
          ),
        );
      }
    }
    return map;
  }, [rowsByPosition, planSlots]);

  // Position sections hidden entirely (rather than shown with a "0 left"
  // header) once a search query filters every one of their rows out - a wall
  // of empty position headers isn't useful feedback for "no matches".
  const visiblePositions = activePositions
    .filter((pos) => selectedPositions.includes(pos))
    .filter(
      (pos) => !search.trim() || (rowsByPosition.get(pos)?.length ?? 0) > 0,
    );

  // Table view's combined, all-positions row list (the pre-draft
  // PlayersTable.tsx layout this mirrors) - unlike bar view, which stays
  // grouped into its own per-position tier sections below, table view flat-
  // tens every visible position into one sortable list, since a "Tier 3 QB"
  // and "Tier 3 RB" sitting in separate tables never actually meant they
  // were comparable picks anyway.
  const combinedRows = useMemo(
    () => visiblePositions.flatMap((pos) => rowsByPosition.get(pos) ?? []),
    [visiblePositions, rowsByPosition],
  );

  // Value for whichever column is currently sorted in Table view (see
  // handleSort/tableRows below) - "market"/"dollar" mirror
  // PlayerTableRow.tsx's own isAuction branch so the sort always agrees
  // with what that column actually displays.
  const sortValueFor = (
    row: DraftBoardRow,
    key: SortKey,
  ): number | string | undefined => {
    switch (key) {
      case "rank":
        return ourRankByFpid.get(row.fpid);
      case "dollar":
        return isAuction ? row.dollarValue : blendedAdpByFpid.get(row.fpid);
      case "market": {
        if (isAuction) {
          const standardValue = standardValueByFpid.get(row.fpid);
          return standardValue
            ? Math.round(row.dollarValue) -
                Math.round(standardValue.auctionValue)
            : undefined;
        }
        const adp = blendedAdpByFpid.get(row.fpid);
        const ourRank = ourRankByFpid.get(row.fpid);
        return adp !== undefined && ourRank !== undefined
          ? Math.round(adp) - ourRank
          : undefined;
      }
      case "pts":
        return row.points;
    }
  };

  // Defaults to best-value-first rather than raw tier order - meaningful for
  // a single combined cross-position list the way per-position tier order
  // no longer is (tier numbers reset per position, so adjacent rows from
  // different positions at "their own" tier 1 aren't actually comparable).
  // Auction has no separate Rank column (its $ value already is the
  // ranking signal), so it still defaults to "dollar"; snake/linear
  // defaults to the standalone Rank column instead of ADP, since Rank (not
  // raw market ADP) is this app's own read on "who's actually best" - user
  // request, 2026-08-30. Falls back to tierRank, then name, for a fully
  // deterministic order once the primary sort value ties.
  const tableRows = useMemo(() => {
    const key: SortKey = sortKey ?? (isAuction ? "dollar" : "rank");
    const dir: SortDir = defaultSortDirFor(key, isAuction);
    return [...combinedRows].sort((a, b) => {
      const primary = compareSortValues(
        sortValueFor(a, key),
        sortValueFor(b, key),
        dir,
      );
      if (primary !== 0) return primary;
      const tierDiff = a.tierRank - b.tierRank;
      if (tierDiff !== 0) return tierDiff;
      return a.name.localeCompare(b.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    combinedRows,
    sortKey,
    isAuction,
    blendedAdpByFpid,
    ourRankByFpid,
    standardValueByFpid,
  ]);

  const handleSetTag = (fpid: number, nextTag: PlayerTag) => {
    setActionError(null);
    setPlayerTag({ seasonId, fpid, tag: nextTag }).catch((err) => {
      setActionError(getErrorMessage(err, "Failed to update tag."));
    });
  };

  const handleDraft = (fpid: number) => {
    setActionError(null);
    draftPick({ seasonId, fpid, teamId: snakeBoard?.onClockTeamId ?? snakeBoard?.upNextTeamId ?? selfTeamId }).catch((err) => {
      setActionError(getErrorMessage(err, "Failed to draft player."));
    });
  };

  const handleNominate = (fpid: number) => {
    setActionError(null);
    nominate({
      seasonId,
      fpid,
      ...(nominatingTeamId ? { nominatingTeamId } : {}),
      openingBid: 1,
    }).catch((err) => {
      setActionError(getErrorMessage(err, "Failed to nominate."));
    });
  };

  const listRef = useRef<HTMLDivElement>(null);
  const { rangeExtractor, onExpandedChange } = useOpenRowRange(
    tableRows.map((row) => row.fpid),
  );
  const virtualizer = useWindowVirtualizer({
    count: view === "table" ? tableRows.length : 0,
    estimateSize: () => PLAYER_ROW_ESTIMATE,
    overscan: 10,
    scrollMargin: listRef.current?.offsetTop ?? 0,
    rangeExtractor,
  });

  // The splash and the layout already cover the first load; this only
  // shows for a moment if the board itself is slower.
  if (!board || !settings) {
    return <GlassSkeletonList />;
  }

  const sortKeyShown: SortKey = sortKey ?? (isAuction ? "dollar" : "rank");

  const rowData = (row: DraftBoardRow): GlassDraftPlayerRowData => {
    let value = "";
    let versus: GlassDraftPlayerRowData["versus"];
    if (isAuction) {
      value = `$${Math.round(row.dollarValue)}`;
      const standardValue = standardValueByFpid.get(row.fpid);
      if (standardValue) {
        const diff = Math.round(row.dollarValue) - Math.round(standardValue.auctionValue);
        versus = { label: `Mkt ${diff > 0 ? "+" : diff < 0 ? "-" : "±"}$${Math.abs(diff)}`, diff };
      }
    } else {
      const adp = blendedAdpByFpid.get(row.fpid);
      if (adp !== undefined) value = `ADP ${adp.toFixed(1)}`;
      const ourRank = ourRankByFpid.get(row.fpid);
      if (adp !== undefined && ourRank !== undefined) {
        const diff = Math.round(adp) - ourRank;
        versus = { label: `vs ADP ${diff > 0 ? "+" : ""}${diff}`, diff };
      }
    }
    // Sorted by points: points take the big slot (see PlayersTable.tsx).
    if (sortKeyShown === "pts") {
      versus = value ? { label: value, diff: 0 } : undefined;
      value = `${Math.round(row.points)} pts`;
    }
    const isNominated = activeNomination?.fpid === row.fpid;
    return {
      fpid: row.fpid,
      rank: isAuction ? overallRankByFpid.get(row.fpid) : ourRankByFpid.get(row.fpid),
      name: row.name,
      position: row.position,
      positionRank: row.positionRank,
      team: row.team ?? null,
      tierLabel: row.tierLabel,
      isRookie: rookieFpids.has(row.fpid),
      injury: injuriesByFpid.get(row.fpid),
      tag: tagByFpid.get(row.fpid),
      valueGap: valueGapByFpid.get(row.fpid),
      consistency: consistencyByFpid.get(row.fpid),
      keeperLabel: undefined,
      status: isNominated ? { label: "On the block", color: "yellow" } : undefined,
      // Auction: a price that fits an open slot in your budget plan.
      valueColor:
        isAuction && sortKeyShown !== "pts" && budgetMatchByFpid.get(row.fpid)
          ? "green"
          : undefined,
      value,
      versus,
    };
  };

  return (
    <Stack gap="md" py="sm">
      <GlassSegmented
        label="Board view"
        value={view}
        onChange={(nextView) => {
          setView(nextView);
          localStorage.setItem(PLAYERS_VIEW_STORAGE_KEY, nextView);
        }}
        options={[
          { label: "Bars", value: "bar" as const },
          { label: "Cards", value: "table" as const },
        ]}
      />
      <GlassSearch
        value={search}
        onChange={setSearch}
        placeholder="Search players"
        label="Search players"
      />
      {isDynastyBoard && (
        <Group gap="sm" wrap="nowrap">
          <span className={glass.strengthLabel}>Values</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <GlassSegmented
              compact
              label="Values"
              value={valueMode}
              onChange={setValueMode}
              options={[
                { label: "Dynasty", value: "dynasty" as const },
                { label: "Win now", value: "winNow" as const },
              ]}
            />
          </div>
        </Group>
      )}
      {view === "table" && (
        <Group gap="sm" wrap="nowrap">
          <span className={glass.strengthLabel}>Sort</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <GlassSegmented
              compact
              label="Sort by"
              value={sortKeyShown}
              onChange={setSortKey}
              options={[
                { label: "Rank", value: "rank" as const },
                { label: isAuction ? "$" : "ADP", value: "dollar" as const },
                { label: isAuction ? "vs Mkt" : "vs ADP", value: "market" as const },
                { label: "Pts", value: "pts" as const },
              ]}
            />
          </div>
        </Group>
      )}
      <GlassPositionFilter
        positions={activePositions}
        selected={selectedPositions}
        onChange={setSelectedPositions}
        mobileStickyOffset={isAuction ? MOBILE_STATS_ROW_HEIGHT : 0}
      />
      {view === "bar" && (
        <Text size="xs" c="dimmed" px={2}>
          Length = cost · color = consistency · outline = target/avoid · faded = over budget ·
          gold = on the block
        </Text>
      )}
      {actionError && (
        <Text size="xs" c="red" px={4}>
          {actionError}
        </Text>
      )}
      {view === "bar" ? (
        // A few px of horizontal padding keeps the leftmost/rightmost bars'
        // outlines from being clipped by the scroll container's edge -
        // without it, an outlined bar sitting flush against x=0 has its
        // outline cut off since outline paint is subject to the ancestor's
        // overflow clip region.
        <Box style={{ overflowX: "auto" }} px={4}>
          <Stack gap="lg" miw="max-content">
            {visiblePositions.length === 0 && (
              <Text c="dimmed" px={4}>
                No players match your search.
              </Text>
            )}
            {visiblePositions.map((pos) => {
              const rows = rowsByPosition.get(pos) ?? [];
              const remainingTopTiers = rows.filter(
                (row) => row.tier <= 2,
              ).length;
              const openSlots = openSlotsByPosition.get(pos) ?? 0;
              const recommendation = recommendationFor(
                remainingTopTiers,
                openSlots,
              );
              const tierGroups = groupByTier(rows);

              return (
                <Stack key={pos} gap={6}>
                  <Group
                    gap="sm"
                    wrap="nowrap"
                    style={{
                      position: "sticky",
                      left: 0,
                      width: "fit-content",
                      backgroundColor: "var(--mantine-color-body)",
                      zIndex: 1,
                    }}
                    py={2}
                    pr="md"
                  >
                    <span
                      className={glass.pill}
                      style={{ ...pillStyle(POSITION_COLORS[pos]), height: 24, fontSize: 13 }}
                    >
                      {pos}
                    </span>
                    <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                      {remainingTopTiers} left in tiers 1-2 - {openSlots} slot
                      {openSlots === 1 ? "" : "s"} to fill
                    </Text>
                    <span className={glass.pill} style={pillStyle(recommendation.color)}>
                      {recommendation.label}
                    </span>
                  </Group>
                  <Group gap="lg" align="flex-end" wrap="nowrap">
                    {tierGroups.map((group) => (
                      <Stack key={group.tier} gap={4} style={{ flexShrink: 0 }}>
                        <Text
                          size="xs"
                          c="dimmed"
                          tt="uppercase"
                          style={{
                            position: "sticky",
                            left: 0,
                            width: "fit-content",
                            backgroundColor: "var(--mantine-color-body)",
                            zIndex: 1,
                          }}
                        >
                          {group.tierLabel}
                        </Text>
                        <Group gap={8} align="flex-end" wrap="nowrap">
                          {group.rows.map((row) => {
                            const planMatch = planMatchByFpid.get(row.fpid);
                            const budgetAmount =
                              planMatch?.amount ?? stats?.perOpenSlot;
                            return (
                              <PlayerBar
                                key={row.fpid}
                                row={row}
                                budgetAmount={budgetAmount}
                                highestVisibleDollarValue={
                                  highestVisibleDollarValue
                                }
                                planMatch={planMatch}
                                tag={tagByFpid.get(row.fpid)}
                                valueGap={valueGapByFpid.get(row.fpid)}
                                consistency={consistencyByFpid.get(row.fpid)}
                                isRookie={rookieFpids.has(row.fpid)}
                                isNominated={
                                  activeNomination?.fpid === row.fpid
                                }
                                hasActiveNomination={!!activeNomination}
                                onSetTag={(nextTag) =>
                                  handleSetTag(row.fpid, nextTag)
                                }
                                onNominate={() => handleNominate(row.fpid)}
                                onSelectPlayer={setSelectedFpid}
                              />
                            );
                          })}
                        </Group>
                      </Stack>
                    ))}
                  </Group>
                </Stack>
              );
            })}
          </Stack>
        </Box>
      ) : tableRows.length === 0 ? (
        <Text c="dimmed" ta="center" py="lg">
          No players match your search.
        </Text>
      ) : (
        <div ref={listRef} style={{ position: "relative", height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = tableRows[item.index];
            if (!row) return null;
            return (
              <div
                key={row.fpid}
                data-index={item.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  paddingBottom: CARD_GAP,
                  transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <GlassDraftPlayerRow
                  data={rowData(row)}
                  stats={() =>
                    draftPlayerStats({
                      isAuction,
                      position: row.position,
                      dollarValue: row.dollarValue,
                      marketValue: standardValueByFpid.get(row.fpid)?.auctionValue,
                      ourRank: ourRankByFpid.get(row.fpid),
                      adp: blendedAdpByFpid.get(row.fpid),
                      points: row.points,
                      valueGap: valueGapByFpid.get(row.fpid),
                      consistency: consistencyByFpid.get(row.fpid),
                    })
                  }
                  actions={[
                    ...tagActions(tagByFpid.get(row.fpid), (tag) => handleSetTag(row.fpid, tag)),
                    // Auction: one player on the block at a time.
                    isAuction
                      ? {
                          key: "nominate",
                          label: "Nominate",
                          color: "saddlebrown",
                          tinted: true,
                          disabled: !!activeNomination,
                          onClick: () => handleNominate(row.fpid),
                        }
                      : {
                          key: "draft",
                          label: "Draft",
                          color: "saddlebrown",
                          tinted: true,
                          disabled: !pickOpen,
                          onClick: () => handleDraft(row.fpid),
                        },
                  ]}
                  onSelect={setSelectedFpid}
                  onExpandedChange={onExpandedChange(row.fpid)}
                />
              </div>
            );
          })}
        </div>
      )}

      <PlayerDetailModal
        fpid={selectedFpid}
        onClose={() => setSelectedFpid(null)}
        week={WEEK}
        scoringConfig={scoringConfigFromSeason(settings)}
        season={thisSeason}
        seasonId={seasonId}
      />
    </Stack>
  );
}
