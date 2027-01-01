import { useMemo, useState, type CSSProperties } from "react";
import { Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "convex/react";
import { ListChecks, Plus, X } from "lucide-react";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { draftCardData, draftCardStats, type DraftCardContext } from "../../../components/cards/draftCardData";
import { GlassDraftPlayerRow } from "../../../components/cards/GlassDraftPlayerRow";
import { useRookieFpids } from "../../../hooks/useRookieFpids";
import { useDraftRoomPlayers } from "../../../hooks/useDraftRoomPlayers";
import { useDraftInjuries } from "../../../hooks/useDraftInjuries";
import { PlayerDetailModal } from "../../../components/PlayerDetailModal";
import { PickClockReadout } from "../../../components/PickClockReadout";
import { AutopickControls } from "../../../components/AutopickControls";
import {
  formatPickClock,
  isPickOpen,
  usePickClockView,
} from "../../../hooks/usePickClock";
import { WEEK } from "../../../constants/general";
import { getErrorMessage } from "@shared/errors";
import { scoringConfigFromSeason } from "@shared/relevantPlayers";
import { buildStandardValueByFpid } from "../../../lib/standardValues";
import { compareSortValues, type SortDir } from "../../../lib/tableSort";
import {
  buildBlendedAdpByFpid,
  buildOurRankByFpid,
} from "../../../lib/valueRank";
import { POSITIONS, type DraftTierRow, type Position } from "../../../types";
import { BottomSheet, DraftFab, TeamChipRow } from "./mobileDraftSheet";
import { CARD_GAP } from "@shared/glass/GlassSlot";
import { nflSeasonYear } from "@shared/nflSeason";

interface MobileSnakeDraftProps {
  seasonId: Id<"seasons">;
  teams: Doc<"seasonTeams">[];
  // Your own team, for the floating button's "your pick" state.
  selfTeamId?: Id<"seasonTeams"> | null;
}

// Same sort convention as SnakeDraftTab.tsx's own SortKey (the desktop
// equivalent of this sheet) - "Rank" (this app's own cross-position rank)
// defaults first rather than raw points, which isn't comparable across
// positions. User report, 2026-08-30: this was the primary mobile drafting
// surface, fixed-sorted by points with no way to change it, and showing
// row.positionRank (e.g. "RB12") mislabeled "Rk" instead of the app's real
// overall rank used everywhere else.
type SortKey = "rank" | "adp" | "pts";

const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  rank: "asc",
  adp: "asc",
  pts: "desc",
};

// Snake/linear counterpart to MobileNomination's nominate/assign button - the
// mobile way to actually make a pick, reachable from every Draft Room tab
// rather than only the Draft one (SnakeDraftTab's inline table is the
// desktop equivalent, and stays as-is). Self-contained the same way
// SnakeDraftTab is: there's no snake analog of auction's DraftTopBar to
// thread props down from, and Convex dedupes identical query subscriptions,
// so re-querying here costs nothing extra when the Draft tab is also
// mounted (same reasoning DraftTab.tsx's getDraftBoard comment gives).
export function MobileSnakeDraft({ seasonId, teams, selfTeamId }: MobileSnakeDraftProps) {
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([...POSITIONS]);
  // The player a tap picked - drafted only once the confirm bar's Draft is
  // tapped, so a stray tap while scrolling never makes a pick.
  const [confirmFpid, setConfirmFpid] = useState<number | null>(null);
  const [pickingTeamId, setPickingTeamId] = useState<Id<"seasonTeams"> | null>(
    null,
  );
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isPicking, setIsPicking] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("rank");

  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((s) => s._id === seasonId);
  const isSuperflex = (settings?.rosterSlots.SUPERFLEX ?? 0) > 0;
  const thisSeason = settings?.year ?? nflSeasonYear(Date.now());
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  // Same authoritative on-the-clock/pick-numbering source the TV board and
  // SnakeDraftTab both read, so this sheet can never disagree with either
  // about whose turn it is or which pick number is up (see
  // getSnakeBoardPublic - the turn pointer alone can lag while keepers
  // occupy early rotation slots).
  const board = useQuery(api.infinidraft.draft.pickSlots.getSnakeBoardPublic, { seasonId });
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
  const { adpByFpid } = useDraftRoomPlayers(WEEK, picks);
  // The available list here isn't trimmed to draft-relevant players, so
  // rookie badges come from the full (indexed) rookie list instead.
  const rookieFpids = useRookieFpids();
  const standardValues = useQuery(api.standardValues.getStandardValues, {
    season: thisSeason,
  });

  const draftPick = useMutation(api.infinidraft.draft.picks.draftPick);
  const pickClock = useQuery(api.infinidraft.draft.pickClock.getPickClock, {
    seasonId,
  });
  const clockView = usePickClockView(pickClock?.live);
  const injuriesByFpid = useDraftInjuries();

  // Same ordering rationale as SnakeDraftTab's - the chip row should read in
  // the order teams actually pick in (board.teamOrder is drafts.draftOrder
  // itself), not their creation order in `teams`.
  const orderedTeams = useMemo(() => {
    const orderIndex = new Map(
      (board?.teamOrder ?? []).map((teamId, index) => [teamId, index]),
    );
    if (orderIndex.size === 0) return teams;
    return [...teams].sort(
      (a, b) =>
        (orderIndex.get(a._id) ?? Infinity) -
        (orderIndex.get(b._id) ?? Infinity),
    );
  }, [teams, board]);

  const pickedFpids = useMemo(
    () => new Set((picks ?? []).map((pick) => pick.fpid)),
    [picks],
  );

  // Same blended ADP/our-rank this app uses everywhere else (PlayersTable.tsx
  // pre-draft, PlayersLeftTab.tsx in-draft, SnakeDraftTab.tsx's desktop
  // equivalent of this sheet) via lib/valueRank.ts, so this never disagrees
  // with those on the same player.
  const standardValueByFpid = useMemo(
    () =>
      buildStandardValueByFpid(
        standardValues,
        settings?.scoring ?? "PPR",
        isSuperflex,
      ),
    [standardValues, settings, isSuperflex],
  );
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
      buildOurRankByFpid(
        draftBoardResult?.rows,
        adpByFpid,
        settings?.scoring ?? "PPR",
      ),
    [draftBoardResult, adpByFpid, settings?.scoring],
  );

  const sortValueFor = (
    row: DraftTierRow,
    key: SortKey,
  ): number | undefined => {
    switch (key) {
      case "rank":
        return ourRankByFpid.get(row.fpid);
      case "adp":
        return blendedAdpByFpid.get(row.fpid);
      case "pts":
        return row.points;
    }
  };

  const availableRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = (draftBoardResult?.rows ?? [])
      .filter((row) => !pickedFpids.has(row.fpid))
      .filter((row) => selectedPositions.includes(row.position))
      .filter((row) => !term || row.name.toLowerCase().includes(term));
    // Capped to the top 100 by our own overall rank (not whatever column is
    // currently sorted) so switching sort columns reorders this same
    // relevant pool rather than swapping in a different set of players - see
    // SnakeDraftTab.tsx's identical comment.
    const capped = [...filtered]
      .sort(
        (a, b) =>
          (ourRankByFpid.get(a.fpid) ?? Infinity) -
          (ourRankByFpid.get(b.fpid) ?? Infinity),
      )
      .slice(0, 100);
    return capped.sort((a, b) => {
      const primary = compareSortValues(
        sortValueFor(a, sortKey),
        sortValueFor(b, sortKey),
        DEFAULT_SORT_DIR[sortKey],
      );
      if (primary !== 0) return primary;
      return a.name.localeCompare(b.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draftBoardResult,
    pickedFpids,
    selectedPositions,
    search,
    sortKey,
    ourRankByFpid,
    blendedAdpByFpid,
  ]);

  // Before the start, the team that's up first (story 490).
  const currentTeamId = board?.onClockTeamId ?? board?.upNextTeamId ?? null;
  const effectivePickingTeamId =
    pickingTeamId ?? currentTeamId ?? orderedTeams[0]?._id ?? null;

  // "1.01, 1/150" - round.pickInRound from the on-the-clock cell (the board
  // already resolved which position is up, trades/forfeits/keepers included),
  // then this pick's overall number out of the draft's real slot total.
  const pickLabel = useMemo(() => {
    if (!board || board.onClockRound === null) return null;
    const round = board.rounds.find((r) => r.round === board.onClockRound);
    const cell = round?.cells.find((c) => c.isOnClock);
    if (!cell) return null;
    return `${board.onClockRound}.${String(cell.position).padStart(2, "0")}, ${board.currentOverallPick}/${board.totalPicks}`;
  }, [board]);

  // Your team is up (on the clock, or first up before the start): the
  // floating button stretches to "Pick" plus the clock while it runs.
  const isYourPick = !!selfTeamId && currentTeamId === selfTeamId;
  const fabClock =
    clockView?.kind === "running" && !clockView.waitingToStart
      ? formatPickClock(clockView.remainingMs)
      : null;

  const handleDraft = async (fpid: number) => {
    if (!effectivePickingTeamId) return;
    setActionError(null);
    setIsPicking(true);
    try {
      await draftPick({ seasonId, fpid, teamId: effectivePickingTeamId });
      // Same "one pick per open" flow as the nominate sheet - a completed
      // pick closes the sheet (and clears the search that found it) rather
      // than leaving a now-stale list open over the page.
      setSearch("");
      setConfirmFpid(null);
      setOpened(false);
    } catch (err) {
      setActionError(getErrorMessage(err, "That action failed."));
    } finally {
      setIsPicking(false);
    }
  };

  // Nothing to pick into until an order exists - same guard SnakeDraftTab
  // shows its own message for, just silent here since a FAB has no room to
  // explain itself.
  const cardContext: DraftCardContext = {
    isAuction: false,
    standardValueByFpid,
    blendedAdpByFpid,
    ourRankByFpid,
    valueGapByFpid: new Map(),
    tagByFpid: new Map(),
    injuriesByFpid,
    rookieFpids,
  };
  const confirmRow = availableRows.find((row) => row.fpid === confirmFpid);
  const pickingTeamName = teams.find((t) => t._id === effectivePickingTeamId)?.name;
  const activePositions = settings
    ? POSITIONS.filter(
        (pos) =>
          settings.rosterSlots[pos] > 0 ||
          settings.flexPositions.includes(pos) ||
          settings.superflexPositions.includes(pos),
      )
    : [...POSITIONS];

  if (board && board.teamOrder.length === 0) return null;

  return (
    <>
      {/* Hidden while the sheet is open: it has its own close button. */}
      {!opened && (
        <DraftFab
          icon={isYourPick ? <ListChecks size={20} /> : <Plus size={24} />}
          label="Draft a player"
          extended={isYourPick ? { text: "Pick", clock: fabClock } : null}
          onClick={() => setOpened(true)}
        />
      )}

      <BottomSheet opened={opened} onDismiss={() => setOpened(false)}>
        <Stack gap={12}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <span className={glass.expandedName}>Draft a player</span>
              {pickLabel && (
                <div className={glass.gameLine}>
                  <span className={glass.gameLineText}>{pickLabel}</span>
                </div>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              {clockView && <PickClockReadout view={clockView} size="small" />}
              <button
                type="button"
                className={glass.closeButton}
                style={{ margin: 0 }}
                onClick={() => setOpened(false)}
                aria-label="Close"
              >
                <X size={16} strokeWidth={2.5} />
              </button>
            </div>
          </div>

          {actionError && (
            <Text c="red" size="sm">
              {actionError}
            </Text>
          )}

          <Stack gap={8}>
            <span className={glass.sectionLabel}>
              Picking as
              {currentTeamId && (
                <>
                  {" · on the clock: "}
                  <span style={{ color: "light-dark(var(--mantine-color-saddlebrown-7), var(--mantine-color-saddlebrown-3))" }}>
                    {teams.find((t) => t._id === currentTeamId)?.name ?? "—"}
                  </span>
                </>
              )}
            </span>
            <TeamChipRow
              teams={orderedTeams.map((team) => ({ id: team._id, label: team.name }))}
              selectedId={effectivePickingTeamId}
              onSelect={(id) => setPickingTeamId(id)}
            />
          </Stack>
          {pickClock?.live && (
            <AutopickControls
              seasonId={seasonId}
              teams={orderedTeams}
              pickingTeamId={effectivePickingTeamId}
            />
          )}

          <GlassSearch
            value={search}
            onChange={setSearch}
            placeholder="Search players"
            label="Search players to draft"
          />
          <GlassSegmented
            compact
            label="Sort by"
            value={sortKey}
            onChange={setSortKey}
            options={[
              { label: "Rank", value: "rank" as const },
              { label: "ADP", value: "adp" as const },
              { label: "Pts", value: "pts" as const },
            ]}
          />
          {/* Not sticky here - the sheet scrolls on its own. */}
          <GlassPositionFilter
            positions={activePositions}
            selected={selectedPositions}
            onChange={setSelectedPositions}
            sticky={false}
          />

          <Stack gap={CARD_GAP}>
            {availableRows.map((row) => (
              <GlassDraftPlayerRow
                key={row.fpid}
                data={{
                  ...draftCardData(row, cardContext),
                  ...(row.fpid === confirmFpid
                    ? { status: { label: "Selected", color: "saddlebrown" } }
                    : {}),
                }}
                stats={() => draftCardStats(row, cardContext)}
                actions={[
                  {
                    key: "detail",
                    label: "Details",
                    color: "gray",
                    onClick: () => setSelectedFpid(row.fpid),
                  },
                  {
                    key: "draft",
                    label: "Draft",
                    color: "saddlebrown",
                    tinted: true,
                    disabled:
                      isPicking || !effectivePickingTeamId || !isPickOpen(clockView),
                    onClick: () => void handleDraft(row.fpid),
                  },
                ]}
                onSelect={(fpid) => setConfirmFpid((current) => (current === fpid ? null : fpid))}
              />
            ))}
          </Stack>

          {/* Confirm bar, stuck to the bottom of the sheet while a player is
              selected. */}
          {confirmRow && (
            <div
              className={glass.sheet}
              style={{
                position: "sticky",
                bottom: 0,
                borderRadius: 16,
                borderBottom: "1px solid rgb(var(--glass-line-rgb) / calc(0.12 * var(--glass-line-k)))",
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <span className={glass.gameLineText} style={{ fontSize: 14 }}>
                Draft <strong>{confirmRow.name}</strong>
                {pickingTeamName ? ` for ${pickingTeamName}` : ""}?
              </span>
              <div className={glass.actionRow}>
                <button
                  type="button"
                  className={glass.actionButton}
                  onClick={() => setConfirmFpid(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`${glass.actionButton} ${glass.actionButtonTinted}`}
                  style={
                    {
                      "--pill-tint": "var(--mantine-color-saddlebrown-6)",
                    } as CSSProperties
                  }
                  disabled={
                    isPicking || !effectivePickingTeamId || !isPickOpen(clockView)
                  }
                  onClick={() => void handleDraft(confirmRow.fpid)}
                >
                  Draft
                </button>
              </div>
            </div>
          )}
        </Stack>
      </BottomSheet>

      <PlayerDetailModal
        fpid={selectedFpid}
        onClose={() => setSelectedFpid(null)}
        week={WEEK}
        scoringConfig={
          settings
            ? scoringConfigFromSeason(settings)
            : { scoring: "PPR", teScoring: "NONE", sixPointPassTds: false }
        }
        season={thisSeason}
        seasonId={seasonId}
      />
    </>
  );
}
