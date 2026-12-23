import { Select, SimpleGrid, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { PlayerDetailModal } from "../../components/PlayerDetailModal";
import { PickClockReadout } from "../../components/PickClockReadout";
import { AutopickControls } from "../../components/AutopickControls";
import { isPickOpen, usePickClockView } from "../../hooks/usePickClock";
import { DraftStartBanner } from "../../components/DraftStartBanner";
import { GenericValuesNotice } from "../../components/GenericValuesNotice";
import { getErrorMessage } from "@shared/errors";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { draftCardData, draftCardStats, type DraftCardContext } from "../../components/cards/draftCardData";
import { tagActions } from "../../components/cards/draftCardActions";
import { GlassDraftPlayerRow } from "../../components/cards/GlassDraftPlayerRow";
import { GlassPickList } from "../../components/cards/GlassPickList";
import { useRookieFpids } from "../../hooks/useRookieFpids";
import { useDraftRoomPlayers } from "../../hooks/useDraftRoomPlayers";
import { useDraftInjuries } from "../../hooks/useDraftInjuries";
import { scoringConfigFromSeason } from "@shared/relevantPlayers";
import { formatSleeperDraftSchedule } from "../../lib/sleeperDraftSchedule";
import { buildStandardValueByFpid } from "../../lib/standardValues";
import { compareSortValues, type SortDir } from "../../lib/tableSort";
import { buildBlendedAdpByFpid, buildOurRankByFpid } from "../../lib/valueRank";
import { useSleeperDraftScheduleRefresh } from "../../hooks/useSleeperDraftScheduleRefresh";
import { WEEK } from "../../constants/general";
import { POSITIONS, type DraftTierRow, type PlayerTag, type Position, type ValueGap } from "../../types";

// Available-players sort - "Rank" (this app's own cross-position rank, see
// buildOurRankByFpid) is the default rather than raw points, since points
// alone isn't comparable across positions (a top TE scores far fewer points
// than a top WR, so a straight points-desc sort buried every TE below the
// WR/RB pool - user report, 2026-08-30, alongside there being no way to
// change the sort at all before this).
type SortKey = "rank" | "adp" | "pts";

const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  rank: "asc",
  adp: "asc",
  pts: "desc",
};

interface SnakeDraftTabProps {
  seasonId: Id<"seasons">;
  teams: Doc<"seasonTeams">[];
}

// Snake/linear counterpart to DraftTab.tsx - a direct "pick a player" action
// instead of nominate/bid/resolve, so (unlike auction) this is self-
// contained rather than leaning on the persistent DraftTopBar (which stays
// auction-only - see route.tsx). No dollarValue anywhere here (SNAKE_DRAFT.md
// §3.3) - available players are sorted by this app's own cross-position Rank/
// ADP/points instead (sortable, click a header - see SortKey), reusing the
// same getDraftBoard computation auction's board already relies on for those
// same fields.
export function SnakeDraftTab({ seasonId, teams }: SnakeDraftTabProps) {
  const [search, setSearch] = useState("");
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([...POSITIONS]);
  const [pickingTeamId, setPickingTeamId] = useState<Id<"seasonTeams"> | null>(
    null,
  );
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isPicking, setIsPicking] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("rank");

  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((s) => s._id === seasonId);
  const syncStatus = useQuery(
    api.infinidraft.draft.draftSyncShared.getSyncStatus,
    settings?.sleeperSyncEnabled || settings?.yahooSyncEnabled
      ? { seasonId }
      : "skip",
  );
  const isSuperflex = (settings?.rosterSlots.SUPERFLEX ?? 0) > 0;
  useSleeperDraftScheduleRefresh(
    seasonId,
    settings?.sleeperLeagueId,
    settings?.draftStatus === "pre_draft",
  );
  const thisSeason = settings?.year ?? String(new Date().getFullYear());
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  // Same authoritative on-the-clock resolution the TV board uses
  // (findNextOpenSlot, keeper-aware) - draftNominationTurns' turn pointer
  // only self-corrects once the first real pick has been made (see
  // draftPick's comment in convex/draft/picks.ts), so it can disagree with
  // reality while keepers alone occupy the early rotation slots. Reading the
  // same query the board reads guarantees this tab can never show a
  // different "on the clock" team than the TV board does.
  const board = useQuery(api.infinidraft.draft.pickSlots.getSnakeBoardPublic, {
    seasonId,
  });
  const draftOrderConfig = useQuery(api.infinidraft.draft.draftOrder.getDraftOrderConfig, {
    seasonId,
  });
  const draftBoardResult = useQuery(
    api.infinidraft.draft.board.getDraftBoard,
    settings
      ? {
          seasonId,
          week: WEEK,
          scoringConfig: scoringConfigFromSeason(settings),
        }
      : "skip",
  ) as { isGeneric: boolean; rows: DraftTierRow[] } | undefined;
  const { adpByFpid } = useDraftRoomPlayers(WEEK, picks);
  // The available list here isn't trimmed to draft-relevant players, so
  // rookie badges come from the full (indexed) rookie list instead.
  const rookieFpids = useRookieFpids();
  const standardValues = useQuery(api.standardValues.getStandardValues, {
    season: thisSeason,
  });

  const playerTags = useQuery(api.infinidraft.draft.tags.listPlayerTags, { seasonId });
  const injuriesByFpid = useDraftInjuries();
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
  const setPlayerTag = useMutation(api.infinidraft.draft.tags.setPlayerTag);
  const draftPick = useMutation(api.infinidraft.draft.picks.draftPick);
  const undoLastPick = useMutation(api.infinidraft.draft.picks.undoLastPick);
  // Story 458's pick clock - null when it's off, pre-draft or done.
  const pickClock = useQuery(api.infinidraft.draft.pickClock.getPickClock, {
    seasonId,
  });
  const clockView = usePickClockView(pickClock?.live);
  const pausePickClock = useMutation(
    api.infinidraft.draft.pickClock.pausePickClock,
  );
  const resumePickClock = useMutation(
    api.infinidraft.draft.pickClock.resumePickClock,
  );

  const teamNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const team of teams) map.set(team._id, team.name);
    return map;
  }, [teams]);

  // "Picking as" should read top-to-bottom in the order teams actually pick
  // in (board.teamOrder is drafts.draftOrder itself - see
  // getSnakeBoardPublic), not whatever order they happen to sit in `teams`
  // (creation order) - same reasoning as DraftBoard.tsx's teamSummaries sort
  // for auction's nomination order. Falls back to raw `teams` order for any
  // team somehow missing from the configured order.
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
  // pre-draft, PlayersLeftTab.tsx in-draft) via lib/valueRank.ts, so this
  // tab's numbers never disagree with those - see buildBlendedAdpByFpid/
  // buildOurRankByFpid's own comments for the full reasoning.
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
  ): number | string | undefined => {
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
    // Capped to the top 100 by our own overall rank (not by whatever column
    // is currently sorted) so switching sort columns reorders this same
    // relevant pool instead of swapping in a different set of players - e.g.
    // sorting "Pts" ascending shouldn't surface deep waiver fodder that was
    // never in the pool to begin with.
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

  const recentPicks = useMemo(
    () =>
      [...(picks ?? [])].sort((a, b) => b.sequence - a.sequence).slice(0, 5),
    [picks],
  );

  const boardByFpid = useMemo(
    () => new Map((draftBoardResult?.rows ?? []).map((row) => [row.fpid, row])),
    [draftBoardResult],
  );

  const tagByFpid = useMemo(() => {
    const map = new Map<number, PlayerTag>();
    for (const row of playerTags ?? []) map.set(row.fpid, row.tag);
    return map;
  }, [playerTags]);
  const valueGapByFpid = useMemo(() => {
    const map = new Map<number, ValueGap>();
    for (const gap of valueGaps ?? []) map.set(gap.fpid, gap);
    return map;
  }, [valueGaps]);
  const playerByFpid = useMemo(
    () =>
      new Map(
        (draftBoardResult?.rows ?? []).map((row) => [
          row.fpid,
          { name: row.name, team: row.team ?? null, position: row.position },
        ]),
      ),
    [draftBoardResult],
  );

  const cardContext: DraftCardContext = {
    isAuction: false,
    standardValueByFpid,
    blendedAdpByFpid,
    ourRankByFpid,
    valueGapByFpid,
    tagByFpid,
    injuriesByFpid,
    rookieFpids,
  };

  const activePositions = settings
    ? POSITIONS.filter(
        (pos) =>
          settings.rosterSlots[pos] > 0 ||
          settings.flexPositions.includes(pos) ||
          settings.superflexPositions.includes(pos),
      )
    : [...POSITIONS];

  // Before the start, the team that's up first (story 490: the first pick
  // starts the draft).
  const currentTeamId = board?.onClockTeamId ?? board?.upNextTeamId ?? null;
  const effectivePickingTeamId =
    pickingTeamId ?? currentTeamId ?? orderedTeams[0]?._id ?? null;

  const runAction = async (action: () => Promise<unknown>) => {
    setActionError(null);
    setIsPicking(true);
    try {
      await action();
    } catch (err) {
      setActionError(getErrorMessage(err, "That action failed."));
    } finally {
      setIsPicking(false);
    }
  };

  const handleDraft = (fpid: number) => {
    if (!effectivePickingTeamId) return;
    runAction(() =>
      draftPick({ seasonId, fpid, teamId: effectivePickingTeamId }),
    );
  };

  if (draftOrderConfig && !draftOrderConfig.draftOrder) {
    return (
      <Stack gap="md" py="sm">
        {settings?.sleeperDraftScheduledAt !== undefined && (
          <Text size="sm">
            Sleeper draft scheduled for{" "}
            <Text component="span" fw={600}>
              {formatSleeperDraftSchedule(settings.sleeperDraftScheduledAt)}
            </Text>
          </Text>
        )}
        <Text c="dimmed" size="sm">
          Set the draft order in the Teams panel (League Settings) before
          picking.
        </Text>
      </Stack>
    );
  }

  return (
    <Stack gap="md" py="sm">
      {draftBoardResult?.isGeneric && <GenericValuesNotice />}
      {settings?.draftStatus === "pre_draft" && (
        <DraftStartBanner scheduledStartAt={settings.draftScheduledStartAt} />
      )}
      {settings?.draftStatus === "pre_draft" &&
        settings.sleeperDraftScheduledAt !== undefined && (
          <Text size="sm">
            Sleeper draft scheduled for{" "}
            <Text component="span" fw={600}>
              {formatSleeperDraftSchedule(settings.sleeperDraftScheduledAt)}
            </Text>
          </Text>
        )}
      {(settings?.sleeperSyncEnabled || settings?.yahooSyncEnabled) && (
        <Text size="xs" c={syncStatus?.syncError ? "yellow.7" : "dimmed"}>
          {(() => {
            const provider = settings?.sleeperSyncEnabled ? "Sleeper" : "Yahoo";
            if (syncStatus?.syncError) return `${provider} sync: ${syncStatus.syncError}`;
            if (syncStatus?.lastSyncedAt) {
              return `Synced from ${provider} - last checked ${new Date(syncStatus.lastSyncedAt).toLocaleTimeString()}`;
            }
            return `${provider} sync starting up...`;
          })()}
        </Text>
      )}
      {actionError && (
        <Text c="red" size="sm">
          {actionError}
        </Text>
      )}
      <div className={glass.card} style={{ padding: 16, gap: 12 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <span className={glass.sectionLabel}>
              {board?.draftStarted ? "On the clock" : "Up first"}
            </span>
            <div className={glass.expandedName}>
              {currentTeamId ? (teamNameById.get(currentTeamId) ?? "—") : "—"}
            </div>
          </div>
          {clockView && <PickClockReadout view={clockView} />}
        </div>
        <Select
          label="Picking as"
          data={orderedTeams.map((team) => ({ value: team._id, label: team.name }))}
          value={effectivePickingTeamId}
          onChange={(value) => setPickingTeamId(value as Id<"seasonTeams"> | null)}
          allowDeselect={false}
        />
        {pickClock?.live && (
          <AutopickControls
            seasonId={seasonId}
            teams={orderedTeams}
            pickingTeamId={effectivePickingTeamId}
          />
        )}
        <div className={glass.actionRow}>
          <button
            type="button"
            className={glass.actionButton}
            disabled={!recentPicks.length || isPicking}
            onClick={() => runAction(() => undoLastPick({ seasonId }))}
          >
            Undo last pick
          </button>
          {/* The commissioner's manual pause - for a break or a dispute.
              Nothing to pause once time has run out. */}
          {clockView && clockView.kind !== "expired" && (
            <button
              type="button"
              className={glass.actionButton}
              disabled={isPicking}
              onClick={() =>
                runAction(() =>
                  clockView.kind === "paused"
                    ? resumePickClock({ seasonId })
                    : pausePickClock({ seasonId }),
                )
              }
            >
              {clockView.kind === "paused" ? "Resume clock" : "Pause clock"}
            </button>
          )}
        </div>
      </div>

      {/* Recent picks first: on a phone the available list below runs 100
          cards long, so anything after it is out of reach. */}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <GlassPickList
          picks={recentPicks}
          boardByFpid={boardByFpid}
          teamNameById={teamNameById}
          ctx={cardContext}
          playerByFpid={playerByFpid}
          trackConsecutiveYears={false}
          onSelect={setSelectedFpid}
        />
        <Stack gap={8}>
          <span className={glass.sectionLabel}>Available players</span>
          <GlassSearch
            value={search}
            onChange={setSearch}
            placeholder="Search players"
            label="Search available players"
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
          <GlassPositionFilter
            positions={activePositions}
            selected={selectedPositions}
            onChange={setSelectedPositions}
          />
          {availableRows.length === 0 ? (
            <Text size="sm" c="dimmed">
              No players match your search.
            </Text>
          ) : (
            availableRows.map((row) => (
              <GlassDraftPlayerRow
                key={row.fpid}
                data={draftCardData(row, cardContext)}
                stats={() => draftCardStats(row, cardContext)}
                actions={[
                  ...tagActions(tagByFpid.get(row.fpid), (tag) =>
                    void setPlayerTag({ seasonId, fpid: row.fpid, tag }),
                  ),
                  {
                    key: "draft",
                    label: "Draft",
                    color: "saddlebrown",
                    tinted: true,
                    disabled:
                      isPicking || !effectivePickingTeamId || !isPickOpen(clockView),
                    onClick: () => handleDraft(row.fpid),
                  },
                ]}
                onSelect={setSelectedFpid}
              />
            ))
          )}
        </Stack>
      </SimpleGrid>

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
    </Stack>
  );
}
