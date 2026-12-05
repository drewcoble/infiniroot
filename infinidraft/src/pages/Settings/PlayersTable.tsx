import { convexQuery } from "@convex-dev/react-query";
import { Group, Loader, Stack, Text } from "@mantine/core";
import { useQuery as useTanStackQuery } from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useMutation, useQuery } from "convex/react";
import { useMemo, useRef, useState } from "react";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import {
  GlassDraftPlayerRow,
  type GlassDraftPlayerRowData,
} from "../../components/cards/GlassDraftPlayerRow";
import { draftPlayerStats } from "../../components/cards/draftPlayerStats";
import { tagActions } from "../../components/cards/draftCardActions";
import { useOpenRowRange } from "../../components/cards/useOpenRowRange";
import { GenericValuesNotice } from "../../components/GenericValuesNotice";
import { PlayerDetailModal } from "../../components/PlayerDetailModal";
import { useRookieFpids } from "../../hooks/useRookieFpids";
import {
  computeConsistencyThresholds,
  getConsistencyLabel,
  type ConsistencyLabel,
} from "../../lib/consistency";
import {
  filterRelevantPlayers,
  pointsForScoringConfig,
  scoringConfigFromSeason,
} from "@shared/relevantPlayers";
import { buildStandardValueByFpid } from "../../lib/standardValues";
import { compareSortValues, type SortDir } from "../../lib/tableSort";
import { buildBlendedAdpByFpid, buildOurRankByFpid } from "../../lib/valueRank";
import {
  POSITIONS,
  type DraftTierRow,
  type PlayerTag,
  type Position,
  type ScoringConfig,
  type ValueGap,
} from "../../types";
import { AiInsightsCard } from "./components/AiInsightsCard";

// The keeper cost/year actually entered on the Keepers tab (KeepersTab.tsx's
// addKeeper) for a player's current-season keeper pick - not a projected
// cost. Price is optional like draftPicks.price (auction-only in practice);
// an undefined streak reads as 1, like draftPicks.keeperStreak.
interface KeeperInfo {
  price: number | undefined;
  streak: number | undefined;
}

interface PlayersTableProps {
  week: string;
  selectedLeagueId: Id<"seasons"> | undefined;
}

// The Sort control's options - each sorts "best first" (see
// defaultSortDirFor): Rank is this league's own read ($ for auction, our
// cross-position value rank for snake/linear), "dollar" is $ or ADP,
// "market" is the gap to the market ($ vs ESPN, our rank vs ADP).
type SortKey = "rank" | "dollar" | "market" | "pts";

const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  rank: "desc",
  dollar: "desc",
  market: "desc",
  pts: "desc",
};

// "dollar"/"rank" are auction's $ value (highest first) but snake/linear's
// ADP/our-own-rank (lowest/earliest number first) - the two defaults that
// flip per format.
function defaultSortDirFor(key: SortKey, isAuction: boolean): SortDir {
  if ((key === "dollar" || key === "rank") && !isAuction) return "asc";
  return DEFAULT_SORT_DIR[key];
}

// Starting estimate for a glass player row (~58px) + the gap below it -
// the virtualizer measures each rendered row after that.
const PLAYER_ROW_ESTIMATE = 66;

export function PlayersTable({ week, selectedLeagueId }: PlayersTableProps) {
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([
    ...POSITIONS,
  ]);
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("rank");
  const [show, setShow] = useState<"all" | "targets">("all");
  const allProjections = useQuery(api.projections.getAllProjections, {
    week,
  });
  const allRankings = useQuery(api.rankings.getAllRankings, { week });
  const injuries = useQuery(api.injuries.getInjuries, {});
  const rookieFpids = useRookieFpids();
  const draftSettingsList = useQuery(api.leagues.listSeasons, {});
  const selectedSettings = draftSettingsList?.find(
    (league) => league._id === selectedLeagueId,
  );
  const seasonId = selectedSettings?._id;
  // AUCTION.md/SNAKE.md's standard `(settings.draftType ?? "auction") ===
  // "auction"` frontend pattern - determines whether the value columns show
  // $-vs-market (auction) or ADP-vs-our-rank (snake/linear).
  const isAuction = (selectedSettings?.draftType ?? "auction") === "auction";
  // Scoring format now lives on the league settings (edited on the Settings
  // tab) instead of local component state, so it's shared/persisted rather
  // than resetting per-tab-visit.
  const scoring = selectedSettings?.scoring ?? "PPR";
  const scoringConfig: ScoringConfig = useMemo(
    () =>
      selectedSettings
        ? scoringConfigFromSeason(selectedSettings)
        : { scoring, teScoring: "NONE", sixPointPassTds: false },
    [selectedSettings, scoring],
  );
  const thisSeason = selectedSettings?.year ?? String(new Date().getFullYear());
  const lastSeason = String(Number(thisSeason) - 1);
  const valueGaps = useQuery(api.valueGaps.getAllValueGaps, {
    week,
    scoringConfig,
    lastSeason,
  });
  // ESPN's own draft-kit $ values, for an at-a-glance market comparison
  // against this league's own computed $ (see StandardValueLabel). Fetched
  // for the CURRENT season regardless of which season's projections are
  // showing - ESPN's ranks aren't a per-season-selectable historical thing
  // the way projections/valueGaps are.
  const standardValues = useQuery(api.standardValues.getStandardValues, {
    season: thisSeason,
  });
  const isSuperflex = (selectedSettings?.rosterSlots.SUPERFLEX ?? 0) > 0;
  const standardValueByFpid = useMemo(
    () => buildStandardValueByFpid(standardValues, scoring, isSuperflex),
    [standardValues, scoring, isSuperflex],
  );
  // Consistency rating (see src/lib/consistency.ts) - PPG/variance relative
  // to the rest of each position's cohort, so it doesn't need a league
  // selected (unlike the old replacement-rank cutoff, which did).
  const seasonStats = useQuery(api.playerPoints.getAllSeasonStats, {
    season: lastSeason,
    scoringConfig,
  });
  const consistencyByFpid = useMemo(() => {
    const map = new Map<number, ConsistencyLabel>();
    if (!seasonStats) return map;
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
  }, [seasonStats]);
  // Same draftPlayerTags table the in-draft Players Left tab reads/writes
  // (see convex/draft/tags.ts) - marking a target/avoid here shows up there
  // too, and vice versa, since both key off seasonId.
  const playerTags = useQuery(
    api.infinidraft.draft.tags.listPlayerTags,
    seasonId ? { seasonId } : "skip",
  );
  const setPlayerTag = useMutation(api.infinidraft.draft.tags.setPlayerTag);
  const tagByFpid = useMemo(() => {
    const map = new Map<number, PlayerTag>();
    for (const row of playerTags ?? []) map.set(row.fpid, row.tag);
    return map;
  }, [playerTags]);

  // Keeper column - the actual cost/year entered for this player on the
  // Keepers tab (see KeepersTab.tsx's addKeeper), not a projected/suggested
  // cost from the keeper rules formula.
  const picks = useQuery(
    api.infinidraft.draft.picks.listDraftPicks,
    seasonId ? { seasonId } : "skip",
  );
  const showKeeperYear =
    selectedSettings?.keeperRules?.maxConsecutiveYears !== undefined;
  const keeperInfoByFpid = useMemo(() => {
    const map = new Map<number, KeeperInfo>();
    for (const pick of picks ?? []) {
      if (!pick.isKeeper) continue;
      map.set(pick.fpid, { price: pick.price, streak: pick.keeperStreak });
    }
    return map;
  }, [picks]);
  // A position only matters to the selected league if it fills a dedicated
  // roster slot or is FLEX/SUPERFLEX-eligible - e.g. a 0-K league shouldn't
  // show a K pill or any kickers. Fall back to every position while the
  // league's settings are still loading so nothing flashes empty.
  const activePositions = useMemo(() => {
    if (!selectedSettings) return [...POSITIONS];
    return POSITIONS.filter(
      (pos) =>
        selectedSettings.rosterSlots[pos] > 0 ||
        selectedSettings.flexPositions.includes(pos) ||
        selectedSettings.superflexPositions.includes(pos),
    );
  }, [selectedSettings]);
  // TanStack Query (via convexQuery) instead of plain Convex useQuery here:
  // switching scoring format changes this query's args, and
  // placeholderData keeps showing the previous result (with isFetching
  // flagging a background recalc) instead of the $ column/sort disappearing
  // and reappearing on every scoring click.
  //
  // Use Convex's own "skip" convention rather than TanStack's `enabled`
  // option to conditionally disable this query - convexQuery's `enabled`
  // support is currently broken (the query fires even when disabled; see
  // https://github.com/get-convex/convex-react-query/issues/5), but "skip"
  // is handled correctly.
  // getDraftBoard (not the narrower getDraftValues) so this table gets the
  // same tier field the Draft Room's own tables compute - it wraps
  // getDraftValues with tiers on top of the identical args, so this is a
  // pure superset, not a second computation to keep in sync.
  const draftValuesQueryOptions = convexQuery(
    api.infinidraft.draft.board.getDraftBoard,
    seasonId ? { seasonId, week, scoringConfig } : "skip",
  );
  interface DraftValuesResult {
    isGeneric: boolean;
    rows: DraftTierRow[];
  }
  const { data: draftValuesResult, isFetching: isRecalculatingValues } =
    useTanStackQuery<DraftValuesResult>({
      ...draftValuesQueryOptions,
      placeholderData: (previousData: DraftValuesResult | undefined) =>
        previousData,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  const draftValues = draftValuesResult?.rows;
  // True only for the very first fetch of $ values for a selected league -
  // sortedRows falls back to raw-points sort until draftValues exists, so
  // rendering the table during this window would show players in points
  // order and then jump them into $-value order once the fetch resolves.
  // Later scoring-format switches don't hit this (placeholderData keeps the
  // previous league's $ values in place while refetching), so the table
  // keeps updating in place instead of blanking out.
  //
  // Gating on seasonId alone flashes the table: draftSettingsList
  // (and therefore seasonId) starts undefined on mount, so the first
  // render slips through as "no league selected" and shows the table
  // points-sorted, then hides it again once seasonId resolves and
  // draftValues is still loading. Waiting on draftSettingsList too closes
  // that gap - unless the selected league never resolves to a settings row
  // (e.g. it was deleted), in which case draftValues will never fire and we
  // fall through to the points-sorted table instead of spinning forever.
  const isInitialValuesLoad =
    selectedLeagueId !== undefined &&
    (draftSettingsList === undefined ||
      (seasonId !== undefined && draftValues === undefined));

  const injuriesByFpid = useMemo(() => {
    const map = new Map<number, { status: string; statusShort: string }>();
    for (const injury of injuries ?? []) {
      map.set(injury.fpid, injury);
    }
    return map;
  }, [injuries]);

  const adpByFpid = useMemo(() => {
    const map = new Map<
      number,
      { adpStd: number; adpHalf: number; adpPpr: number }
    >();
    for (const ranking of allRankings ?? []) {
      map.set(ranking.fpid, ranking);
    }
    return map;
  }, [allRankings]);

  const valueGapByFpid = useMemo(() => {
    const map = new Map<number, ValueGap>();
    for (const gap of valueGaps ?? []) map.set(gap.fpid, gap);
    return map;
  }, [valueGaps]);

  const draftValueByFpid = useMemo(() => {
    const map = new Map<
      number,
      {
        dollarValue: number;
        usedFallback: boolean;
        positionRank: number;
        tier: number;
        tierLabel: string;
      }
    >();
    for (const value of draftValues ?? []) {
      map.set(value.fpid, value);
    }
    return map;
  }, [draftValues]);

  // Snake/linear's "ADP" and "our rank" columns - shared with
  // PlayersLeftTab.tsx (in-draft) via lib/valueRank.ts's
  // buildBlendedAdpByFpid/buildOurRankByFpid, so the two never compute a
  // different number for the same player. See those functions' own
  // comments for the full reasoning.
  const blendedAdpByFpid = useMemo(
    () =>
      buildBlendedAdpByFpid(
        adpByFpid,
        standardValueByFpid,
        isSuperflex,
        scoring,
      ),
    [adpByFpid, standardValueByFpid, isSuperflex, scoring],
  );
  const ourRankByFpid = useMemo(
    () => buildOurRankByFpid(draftValues, adpByFpid, scoring),
    [draftValues, adpByFpid, scoring],
  );

  const relevantProjections = useMemo(() => {
    if (!allProjections) return [];
    return filterRelevantPlayers(
      allProjections,
      activePositions,
      scoring,
      adpByFpid,
      (row) => pointsForScoringConfig(row, scoringConfig),
    );
  }, [allProjections, adpByFpid, scoring, scoringConfig, activePositions]);

  // Only the positions currently toggled on via the pills, further narrowed
  // by the name search box if there's a query typed.
  const visibleRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return relevantProjections.filter((row) => {
      if (!selectedPositions.includes(row.position)) return false;
      if (query && !row.name.toLowerCase().includes(query)) return false;
      if (show === "targets" && tagByFpid.get(row.fpid) !== "target") return false;
      return true;
    });
  }, [relevantProjections, selectedPositions, search, show, tagByFpid]);

  // Global ranking across every visible position, by Rank when available
  // ($ value for auction, our own cross-position value rank for snake/
  // linear - a draft board compares players across positions directly
  // either way), falling back to raw points if no draft settings are
  // configured yet - both the default (no column clicked) and explicit
  // column sorts share the same positionRank-then-name tiebreak, so ties
  // never fall back to arbitrary array order.
  const sortedRows = useMemo(() => {
    // Value for whichever column is currently sorted - $/vs. market/tier
    // read through draftValueByFpid (undefined until a league's selected/
    // loaded, which compareSortValues always sorts last), pts/player/team
    // come straight off the row so they still work with no league selected.
    const sortValueFor = (
      row: Doc<"projections">,
      key: SortKey,
    ): number | string | undefined => {
      switch (key) {
        case "dollar":
          return isAuction
            ? draftValueByFpid.get(row.fpid)?.dollarValue
            : blendedAdpByFpid.get(row.fpid);
        case "market": {
          if (isAuction) {
            const draftValue = draftValueByFpid.get(row.fpid);
            const standardValue = standardValueByFpid.get(row.fpid);
            return draftValue && standardValue
              ? Math.round(draftValue.dollarValue) -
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
          return pointsForScoringConfig(row, scoringConfig);
        case "rank":
          // Auction: same dollarValue the "$" column sorts by (there's no
          // separate "overall auction rank" number to speak of - $ itself
          // already is one). Snake/linear: our own cross-position value
          // rank (ourRankByFpid) - deliberately NOT blendedAdpByFpid (the
          // "ADP" column's own field), so Rank gives a way to sort by this
          // league's own opinion independent of the market.
          return isAuction
            ? draftValueByFpid.get(row.fpid)?.dollarValue
            : ourRankByFpid.get(row.fpid);
      }
    };

    const rows = [...visibleRows];
    // Defaults to Rank (this app's own read on "who's best" - $ for
    // auction, our cross-position value rank for snake/linear, see "rank"'s
    // own case in sortValueFor above) rather than "dollar" - user request,
    // 2026-08-30, applied the same way across every players table.
    const key: SortKey = draftValues ? sortKey : "pts";
    const dir: SortDir = defaultSortDirFor(key, isAuction);
    rows.sort((a, b) => {
      const primary = compareSortValues(
        sortValueFor(a, key),
        sortValueFor(b, key),
        dir,
      );
      if (primary !== 0) return primary;
      // $ ties (every player at or below a position's replacement level
      // gets the same $1 floor - see computeDraftValuesForSettings) - and
      // any other column's own ties - fall back to position rank: a total
      // order within a position (draftValues.ts assigns strictly
      // increasing ranks even across a points tie), so this always matches
      // the positionRank badge shown rather than an external/arbitrary
      // signal. Name is the final, fully deterministic tiebreak.
      const rankDiff =
        (draftValueByFpid.get(a.fpid)?.positionRank ??
          Number.MAX_SAFE_INTEGER) -
        (draftValueByFpid.get(b.fpid)?.positionRank ?? Number.MAX_SAFE_INTEGER);
      if (rankDiff !== 0) return rankDiff;
      return a.name.localeCompare(b.name);
    });
    return rows;
  }, [
    visibleRows,
    sortKey,
    draftValues,
    draftValueByFpid,
    standardValueByFpid,
    blendedAdpByFpid,
    ourRankByFpid,
    isAuction,
    scoringConfig,
  ]);

  // This league's own overall rank for the rank chip - $ order for
  // auction, our value rank for snake/linear - over every draft-relevant
  // player, so it stays put whatever the filters or sort.
  const rankByFpid = useMemo(() => {
    if (!isAuction) return ourRankByFpid;
    const ranked = relevantProjections
      .filter((row) => draftValueByFpid.has(row.fpid))
      .sort(
        (a, b) =>
          (draftValueByFpid.get(b.fpid)?.dollarValue ?? 0) -
            (draftValueByFpid.get(a.fpid)?.dollarValue ?? 0) ||
          (draftValueByFpid.get(a.fpid)?.positionRank ?? 0) -
            (draftValueByFpid.get(b.fpid)?.positionRank ?? 0),
      );
    return new Map(ranked.map((row, index) => [row.fpid, index + 1]));
  }, [isAuction, ourRankByFpid, relevantProjections, draftValueByFpid]);

  const rowData = (row: Doc<"projections">): GlassDraftPlayerRowData => {
    const draftValue = draftValueByFpid.get(row.fpid);
    const keeper = selectedSettings ? keeperInfoByFpid.get(row.fpid) : undefined;
    let value = "";
    let versus: GlassDraftPlayerRowData["versus"];
    if (isAuction) {
      if (draftValue) value = `$${Math.round(draftValue.dollarValue)}`;
      const standardValue = standardValueByFpid.get(row.fpid);
      if (draftValue && standardValue) {
        const diff =
          Math.round(draftValue.dollarValue) - Math.round(standardValue.auctionValue);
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
    // Sorted by points: points take the big slot, the price/ADP drops to
    // the small one - same number-follows-the-sort rule as infinileague's
    // Players rows.
    if (sortKey === "pts" || !draftValues) {
      versus = value ? { label: value, diff: 0 } : undefined;
      value = `${Math.round(pointsForScoringConfig(row, scoringConfig))} pts`;
    }
    return {
      fpid: row.fpid,
      rank: rankByFpid.get(row.fpid),
      name: row.name,
      position: row.position,
      positionRank: draftValue?.positionRank,
      team: row.team ?? null,
      tierLabel: draftValue?.tierLabel,
      isRookie: rookieFpids.has(row.fpid),
      injury: injuriesByFpid.get(row.fpid),
      tag: tagByFpid.get(row.fpid),
      valueGap: valueGapByFpid.get(row.fpid),
      consistency: selectedSettings ? consistencyByFpid.get(row.fpid) : undefined,
      keeperLabel: keeper
        ? `Kept $${keeper.price ?? 0}${showKeeperYear ? ` · Yr ${keeper.streak ?? 1}` : ""}`
        : undefined,
      value,
      versus,
    };
  };

  const statsFor = (row: Doc<"projections">) => () => {
    const draftValue = draftValueByFpid.get(row.fpid);
    return draftPlayerStats({
      isAuction,
      position: row.position,
      dollarValue: draftValue?.dollarValue,
      marketValue: standardValueByFpid.get(row.fpid)?.auctionValue,
      ourRank: ourRankByFpid.get(row.fpid),
      adp: blendedAdpByFpid.get(row.fpid),
      points: pointsForScoringConfig(row, scoringConfig),
      valueGap: valueGapByFpid.get(row.fpid),
      consistency: selectedSettings ? consistencyByFpid.get(row.fpid) : undefined,
    });
  };

  const listRef = useRef<HTMLDivElement>(null);
  const { rangeExtractor, onExpandedChange } = useOpenRowRange(
    sortedRows.map((row) => row.fpid),
  );
  const virtualizer = useWindowVirtualizer({
    count: sortedRows.length,
    estimateSize: () => PLAYER_ROW_ESTIMATE,
    overscan: 10,
    scrollMargin: listRef.current?.offsetTop ?? 0,
    rangeExtractor,
  });

  const isLoading =
    allProjections === undefined || allRankings === undefined || isInitialValuesLoad;

  return (
    <Stack gap="md" py="sm">
      <AiInsightsCard seasonId={seasonId} week={week} scoringConfig={scoringConfig} />
      {draftValuesResult?.isGeneric && <GenericValuesNotice />}
      <GlassSearch
        value={search}
        onChange={setSearch}
        placeholder="Search players"
        label="Search players"
      />
      {draftValues && (
        <Group gap="sm" wrap="nowrap">
          <span className={glass.strengthLabel}>Sort</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <GlassSegmented
              compact
              label="Sort by"
              value={sortKey}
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
      {seasonId && (
        <Group gap="sm" wrap="nowrap">
          <span className={glass.strengthLabel}>Show</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <GlassSegmented
              compact
              label="Show players"
              value={show}
              onChange={setShow}
              options={[
                { label: "All", value: "all" as const },
                { label: "Targets", value: "targets" as const },
              ]}
            />
          </div>
        </Group>
      )}
      <GlassPositionFilter
        positions={activePositions}
        selected={selectedPositions}
        onChange={setSelectedPositions}
      />
      <Group justify="space-between" gap="xs" px={2}>
        <span className={glass.sectionLabel}>
          {allProjections ? `${sortedRows.length} players` : ""}
        </span>
        <Group gap={6}>
          {isRecalculatingValues && !isInitialValuesLoad && <Loader size="xs" />}
          <span className={glass.sectionLabel}>
            {scoring}
            {selectedSettings?.teScoring && selectedSettings.teScoring !== "NONE"
              ? ` · TE+ ${selectedSettings.teScoring}`
              : ""}
          </span>
        </Group>
      </Group>

      {isLoading ? (
        <Stack gap={8}>
          {Array.from({ length: 8 }, (_, index) => (
            <span key={index} className={glass.skeletonBar} style={{ height: 58 }} />
          ))}
        </Stack>
      ) : sortedRows.length === 0 ? (
        <Text c="dimmed" ta="center" py="lg">
          {search.trim()
            ? "No players match your search."
            : show === "targets"
              ? "No targets yet - tap a player to mark one."
              : "No projections yet for these positions."}
        </Text>
      ) : (
        <div ref={listRef} style={{ position: "relative", height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = sortedRows[item.index];
            if (!row) return null;
            return (
              <div
                key={row._id}
                data-index={item.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  paddingBottom: 8,
                  transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <GlassDraftPlayerRow
                  data={rowData(row)}
                  stats={statsFor(row)}
                  actions={
                    seasonId
                      ? tagActions(tagByFpid.get(row.fpid), (tag) =>
                          void setPlayerTag({ seasonId, fpid: row.fpid, tag }),
                        )
                      : []
                  }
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
        week={week}
        scoringConfig={scoringConfig}
        season={thisSeason}
        seasonId={seasonId}
      />
    </Stack>
  );
}
