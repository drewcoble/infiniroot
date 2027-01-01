import { useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Button,
  Card,
  Center,
  Group,
  Loader,
  MultiSelect,
  NumberInput,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import type { Position } from "@shared/positionColors";
import { getErrorMessage } from "@shared/errors";
import { BidModal, type BidModalTarget } from "../../../components/BidModal";
import { AuctionPlayerDetail } from "../../../components/bidding/AuctionPlayerDetail";
import { InvalidBidWarning } from "../../../components/bidding/InvalidBidWarning";
import { RunClosedCard } from "../../../components/bidding/RunResults";
import { RunSectionHeader } from "../../../components/bidding/RunSectionHeader";
import { TeamFilterChip } from "../../../components/bidding/TeamFilterChip";
import { GlassAuctionPlayerRow } from "../../../components/cards/GlassAuctionPlayerRow";
import { PlayersBoard } from "../../../components/desktop/PlayersBoard";
import { auctionNote } from "../../../lib/auctionNotes";
import { bidCountLabel, runLabel } from "../../../lib/auctionRuns";
import { useAuctionBoardState, type AuctionBoardRow } from "@shared-core/useAuctionBoardState";
import { useAuctionResults } from "@shared-core/useAuctionResults";
import {
  useAuctionSettings,
  type AuctionSettingsWithCalendar,
} from "@shared-core/useAuctionSettings";
import { useMyDropList, type MyBidDrops, type MyDropList } from "@shared-core/useBidSheet";
import { useBidsBoard, type BidBoardRow } from "@shared-core/useBidsBoard";
import { useCloseAuctionCycleNow } from "@shared-core/useCloseAuctionCycleNow";
import { useManualCycleCandidates } from "@shared-core/useManualCycleCandidates";
import { useMyBids, type MyBidRow } from "@shared-core/useMyBids";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { useOpenAuctionCycleNow } from "@shared-core/useOpenAuctionCycleNow";
import { useRookieFpids } from "@shared-core/useRookieFpids";
import { useStartManualAuctionCycle } from "@shared-core/useStartManualAuctionCycle";
import { useWaiverEligiblePlayers, type WaiverPlayerRow } from "@shared-core/useWaiverEligiblePlayers";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export const Route = createFileRoute("/league/$leagueId/players")({
  component: PlayersTab,
});

const POSITIONS: readonly Position[] = ["QB", "RB", "WR", "TE", "K", "DST"];

type SortKey = "price" | "closes" | "rank";
const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "price", label: "Price" },
  { value: "closes", label: "Closes" },
  { value: "rank", label: "Rank" },
];

// Why no weekly run is open (story 120's season calendar first).
function betweenRunsNote(settings: AuctionSettingsWithCalendar): string {
  if (!settings.enabled) return "The weekly schedule is off.";
  const now = Date.now();
  const when = (at: number) =>
    new Date(at).toLocaleString("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) + " ET";
  if (settings.biddingStopsAt !== undefined && now >= settings.biddingStopsAt) {
    return "Bidding has stopped for the season.";
  }
  if (settings.biddingOpensAt !== undefined && now < settings.biddingOpensAt) {
    return `Bidding opens ${when(settings.biddingOpensAt)}. You can look at players now and bid once it opens.`;
  }
  if (settings.runsPaused) return "The commissioner has paused new runs.";
  return "You can look at players now and bid once the next run opens.";
}

// A real league's full waiver pool can be thousands of players (see the
// Shadynasty's bug writeup - 2,950 eligible for one 10-team league), so
// this is windowed against the page's own scroll the same way infinileague's
// own Players tab is (useWindowVirtualizer) - only cards actually in the
// viewport are ever mounted. Cards come in several heights (a note line,
// an invalid-bid warning under the card), so this measures each rendered
// card's real height (measureElement) instead of trusting one estimate.
const ESTIMATED_ROW_HEIGHT = 88;

function boardKey(cycleId: string, fpid: number): string {
  return `${cycleId}:${fpid}`;
}

interface PlayerListRow {
  player: WaiverPlayerRow;
  board: AuctionBoardRow | undefined;
  mine: BidBoardRow | undefined;
  myBid: MyBidRow | undefined;
  drops: { team: MyDropList; bid: MyBidDrops } | undefined;
}

// Price high to low (no bids last), then rank. "Closes" puts the soonest
// close first; "Rank" is the league-wide ROS rank, unranked last.
function compareRows(sort: SortKey): (a: PlayerListRow, b: PlayerListRow) => number {
  const rank = (row: PlayerListRow) =>
    row.player.rosRank > 0 ? row.player.rosRank : Number.MAX_SAFE_INTEGER;
  const price = (row: PlayerListRow) => (row.board ? row.board.currentPrice : -1);
  const closes = (row: PlayerListRow) => row.player.closesAt ?? Number.MAX_SAFE_INTEGER;
  return (a, b) => {
    if (sort === "price") return price(b) - price(a) || rank(a) - rank(b);
    if (sort === "closes") return closes(a) - closes(b) || price(b) - price(a) || rank(a) - rank(b);
    return rank(a) - rank(b);
  };
}

function PlayersTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const navigate = useNavigate();

  const players = useWaiverEligiblePlayers(seasonId);
  const board = useAuctionBoardState(seasonId);
  const myBids = useMyBids(seasonId);
  // Your own bids' winning/outbid category, max and tie - compared by
  // teamId on the server (getBidsBoard), never by team name here.
  const bidsBoard = useBidsBoard(seasonId);
  const dropLists = useMyDropList(seasonId);
  const results = useAuctionResults(seasonId);
  const participation = useMyParticipation(seasonId);
  const settings = useAuctionSettings(seasonId);
  const rookieFpidSet = useRookieFpids();
  const isCommissioner = participation?.isCommissioner ?? false;
  const manualCandidates = useManualCycleCandidates(seasonId, isCommissioner);

  const openCycleNow = useOpenAuctionCycleNow();
  const closeCycleNow = useCloseAuctionCycleNow();
  const startManualCycle = useStartManualAuctionCycle();

  const [bidTarget, setBidTarget] = useState<BidModalTarget | null>(null);
  const [testDuration, setTestDuration] = useState<number | "">(60);
  const [cycleActionError, setCycleActionError] = useState<string | null>(null);
  const [cycleActionLoading, setCycleActionLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [positions, setPositions] = useState<Position[]>([...POSITIONS]);
  const [sort, setSort] = useState<SortKey>("price");
  const [leaderFilter, setLeaderFilter] = useState<string | null>(null);
  const [manualFpids, setManualFpids] = useState<string[]>([]);
  const [manualDuration, setManualDuration] = useState<number | "">(60);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualLoading, setManualLoading] = useState(false);
  // Desktop-width windows get the wide players table (story 103) in place
  // of the card list below; the run header and commissioner tools above it
  // are the same on both.
  const isDesktop = useMediaQuery("(min-width: 48em)", false, {
    getInitialValueInEffect: false,
  });

  const boardByKey = new Map((board?.rows ?? []).map((r) => [boardKey(r.cycleId, r.fpid), r]));
  const mineByKey = new Map(
    (bidsBoard ?? [])
      .filter((r) => r.myTeamId !== null)
      .map((r) => [boardKey(r.cycleId, r.fpid), r]),
  );
  const myBidByKey = new Map<string, MyBidRow>();
  for (const bid of myBids ?? []) {
    const key = boardKey(bid.cycleId, bid.fpid);
    if (!myBidByKey.has(key)) myBidByKey.set(key, bid);
  }
  const dropsByKey = new Map<string, { team: MyDropList; bid: MyBidDrops }>();
  for (const team of dropLists ?? []) {
    for (const bid of team.bids) dropsByKey.set(boardKey(bid.cycleId, bid.fpid), { team, bid });
  }

  // Same simple client-side substring match infinidraft's own
  // PlayersLeftTab uses, plus the position chips and the leading-team chip.
  const query = search.trim().toLowerCase();
  const allRows: PlayerListRow[] = (players ?? []).map((player) => {
    const key = player.cycleId ? boardKey(player.cycleId, player.fpid) : null;
    return {
      player,
      board: key ? boardByKey.get(key) : undefined,
      mine: key ? mineByKey.get(key) : undefined,
      myBid: key ? myBidByKey.get(key) : undefined,
      drops: key ? dropsByKey.get(key) : undefined,
    };
  });
  const leaderTeams = [
    ...new Set(allRows.flatMap((row) => (row.board?.leadingTeamName ? [row.board.leadingTeamName] : []))),
  ].sort((a, b) => a.localeCompare(b));
  const activeLeader = leaderFilter !== null && leaderTeams.includes(leaderFilter) ? leaderFilter : null;
  const filteredRows = allRows
    .filter((row) => (query ? row.player.name.toLowerCase().includes(query) : true))
    .filter((row) => positions.includes(row.player.position))
    .filter((row) => (activeLeader ? row.board?.leadingTeamName === activeLeader : true))
    .sort(compareRows(sort));

  // Hooks must run unconditionally every render, so the virtualizer is set
  // up here (on the not-yet-loaded-safe rows) rather than after the
  // loading early-return below.
  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useWindowVirtualizer({
    count: isDesktop ? 0 : filteredRows.length,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 8,
    scrollMargin: listRef.current?.offsetTop ?? 0,
    getItemKey: (index) => filteredRows[index]?.player.fpid ?? index,
  });

  if (
    players === undefined ||
    board === undefined ||
    myBids === undefined ||
    bidsBoard === undefined ||
    participation === undefined ||
    settings === undefined
  ) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const weeklyCycle = board.openCycles.find((c) => (c.type ?? "weekly") === "weekly") ?? null;
  const canBidAtAll = participation.teams.length > 0;

  const openBidModal = (row: PlayerListRow) => {
    const teamId = row.mine?.myTeamId ?? row.myBid?.teamId;
    const tie = row.mine?.myTie;
    setBidTarget({
      fpid: row.player.fpid,
      name: row.player.name,
      ...(teamId ? { teamId } : {}),
      // A tie you're losing opens on Increase bid / Apply waiver.
      ...(tie && !tie.leading && teamId ? { tieTeamId: teamId } : {}),
    });
  };

  const handleOpenNow = async () => {
    if (testDuration === "") return;
    setCycleActionLoading(true);
    setCycleActionError(null);
    try {
      await openCycleNow({ seasonId, durationMinutes: testDuration });
    } catch (err) {
      setCycleActionError(getErrorMessage(err, "Failed to open the auction."));
    } finally {
      setCycleActionLoading(false);
    }
  };

  const handleCloseNow = async () => {
    setCycleActionLoading(true);
    setCycleActionError(null);
    try {
      await closeCycleNow({ seasonId });
    } catch (err) {
      setCycleActionError(getErrorMessage(err, "Failed to close the auction."));
    } finally {
      setCycleActionLoading(false);
    }
  };

  const handleStartManualCycle = async () => {
    if (manualFpids.length === 0 || manualDuration === "") return;
    setManualLoading(true);
    setManualError(null);
    try {
      await startManualCycle({
        seasonId,
        fpids: manualFpids.map((v) => Number(v)),
        durationMinutes: manualDuration,
      });
      setManualFpids([]);
    } catch (err) {
      setManualError(getErrorMessage(err, "Failed to start the bid cycle."));
    } finally {
      setManualLoading(false);
    }
  };

  return (
    <Stack gap="md">
      {results && (
        <RunClosedCard
          results={results}
          onSeeAll={() =>
            void navigate({ to: "/league/$leagueId/results", params: { leagueId } })
          }
        />
      )}

      {weeklyCycle ? (
        <Stack gap={6}>
          <RunSectionHeader label={runLabel("weekly")} closesAt={weeklyCycle.closesAt} />
          {isCommissioner && (
            <Group justify="flex-end">
              <Button
                size="xs"
                color="red"
                variant="light"
                onClick={() => void handleCloseNow()}
                loading={cycleActionLoading}
              >
                Close now
              </Button>
            </Group>
          )}
        </Stack>
      ) : (
        <Card padding="md" radius="md">
          <Stack gap="xs">
            <span className={glass.sectionLabel}>Between runs</span>
            <Text fw={700}>
              {board.openCycles.length === 0
                ? "No run is open right now"
                : "No weekly run is open right now"}
            </Text>
            <Text size="sm" c="dimmed">
              {betweenRunsNote(settings)}
            </Text>
            {isCommissioner && (
              <Group align="flex-end">
                <NumberInput
                  label="Duration (minutes)"
                  min={1}
                  value={testDuration}
                  onChange={(value) => setTestDuration(typeof value === "number" ? value : "")}
                  w={160}
                />
                <Button
                  onClick={() => void handleOpenNow()}
                  loading={cycleActionLoading}
                  disabled={testDuration === ""}
                >
                  Open auction now
                </Button>
              </Group>
            )}
          </Stack>
        </Card>
      )}
      {cycleActionError && (
        <Alert color="red" variant="light">
          {cycleActionError}
        </Alert>
      )}

      {isCommissioner && (
        <Card padding="md" radius="md">
          <Stack gap="sm">
            <Title order={5}>Start a bid cycle for specific players</Title>
            <Text size="sm" c="dimmed">
              Hand-pick one or more players who aren't on a roster or in
              another open bid cycle (on Yahoo, players on Yahoo's waiver
              list) and run a dedicated auction for them, independent of the
              weekly schedule.
            </Text>
            <MultiSelect
              placeholder="Search players..."
              searchable
              clearable
              data={(manualCandidates ?? []).map((c) => ({
                value: String(c.fpid),
                label: c.team ? `${c.name} (${c.position} - ${c.team})` : `${c.name} (${c.position})`,
              }))}
              value={manualFpids}
              onChange={setManualFpids}
              disabled={manualCandidates === undefined}
            />
            <Group align="flex-end">
              <NumberInput
                label="Duration (minutes)"
                min={1}
                value={manualDuration}
                onChange={(value) => setManualDuration(typeof value === "number" ? value : "")}
                w={160}
              />
              <Button
                onClick={() => void handleStartManualCycle()}
                loading={manualLoading}
                disabled={manualFpids.length === 0 || manualDuration === ""}
              >
                Start bid cycle
              </Button>
            </Group>
            {manualError && (
              <Alert color="red" variant="light">
                {manualError}
              </Alert>
            )}
          </Stack>
        </Card>
      )}

      {isDesktop && (
        <PlayersBoard
          seasonId={seasonId}
          players={players}
          boardRows={board.rows}
          myBids={myBids}
          bidsBoard={bidsBoard}
          teams={participation.teams}
          rookieFpids={rookieFpidSet}
          startingBid={settings.startingBid}
          minIncrement={settings.minIncrement}
          antiSnipeMinutes={settings.antiSnipeMinutes}
        />
      )}

      {!isDesktop && players.length > 0 && (
        <Stack gap="sm">
          <GlassSearch
            placeholder="Search players"
            label="Search players"
            value={search}
            onChange={setSearch}
          />
          <GlassPositionFilter
            positions={POSITIONS}
            selected={positions}
            onChange={setPositions}
            sticky={false}
          />
          <Group gap="xs" wrap="nowrap" align="center">
            <div style={{ flex: 1, minWidth: 0 }}>
              <GlassSegmented
                label="Sort players"
                value={sort}
                options={SORT_OPTIONS}
                onChange={setSort}
                compact
              />
            </div>
            {leaderTeams.length > 0 && (
              <TeamFilterChip teams={leaderTeams} value={activeLeader} onChange={setLeaderFilter} />
            )}
          </Group>
        </Stack>
      )}

      {isDesktop ? null : players.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No players are currently on waivers.</Text>
        </Stack>
      ) : filteredRows.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No players match your filters.</Text>
        </Stack>
      ) : (
        <div ref={listRef} style={{ position: "relative", height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = filteredRows[item.index];
            if (!row) return null;
            const { player, board: boardRow, mine } = row;
            const category = mine?.category ?? null;
            const myMaxBid = mine?.myMaxBid ?? row.myBid?.maxBid ?? null;
            const { note, noteWarning } = auctionNote({
              leadingTeamName: boardRow?.leadingTeamName ?? null,
              onWaiver: boardRow?.onWaiver ?? false,
              leaderShortDrop: boardRow?.leaderShortDrop ?? false,
              category,
              myMaxBid,
              myTie: mine?.myTie ?? null,
              cycleType: player.cycleType,
              closesAt: player.closesAt ?? null,
              showRun: true,
            });
            const invalid = row.drops?.bid.shortDrop === true;
            const canBid = !!player.cycleId && canBidAtAll;
            const onBid = canBid ? () => openBidModal(row) : undefined;
            const myTeamName = mine?.myTeamName ?? row.myBid?.teamName ?? null;
            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  paddingBottom: CARD_GAP,
                  transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <Stack gap={6}>
                  <GlassAuctionPlayerRow
                    data={{
                      fpid: player.fpid,
                      rank: player.rosRank,
                      name: player.name,
                      position: player.position,
                      positionRank: player.positionRank,
                      team: player.team,
                      isRookie: rookieFpidSet.has(player.fpid),
                      injury: player.injury,
                      price: boardRow ? `$${boardRow.currentPrice}` : "",
                      priceColor:
                        category === "winning" ? "green" : category === "outbid" ? "red" : undefined,
                      bidLine: boardRow
                        ? bidCountLabel(boardRow.bidCount)
                        : player.cycleId
                          ? "No bids"
                          : "No bids yet",
                      note,
                      noteWarning,
                      highlight:
                        category === "winning" ? "win" : category === "outbid" ? "out" : undefined,
                      badge: invalid ? { label: "Fix", color: "yellow" } : undefined,
                    }}
                    onBid={onBid}
                    renderDetail={(close, titleId) => (
                      <AuctionPlayerDetail
                        titleId={titleId}
                        onClose={close}
                        onBid={onBid}
                        data={{
                          fpid: player.fpid,
                          name: player.name,
                          position: player.position,
                          positionRank: player.positionRank,
                          team: player.team,
                          rosRank: player.rosRank,
                          cycleType: player.cycleType,
                          closesAt: player.closesAt ?? null,
                          price: boardRow ? boardRow.currentPrice : null,
                          bidCount: boardRow?.bidCount ?? 0,
                          leadingTeamName: boardRow?.leadingTeamName ?? null,
                          leaderShortDrop: boardRow?.leaderShortDrop ?? false,
                          mine:
                            myMaxBid !== null && myTeamName !== null
                              ? {
                                  teamName: myTeamName,
                                  maxBid: myMaxBid,
                                  winning: category === "winning",
                                  openSpots: row.drops?.team.openSpots ?? 0,
                                  drops: dropNames(row.drops),
                                }
                              : null,
                        }}
                      />
                    )}
                  />
                  {invalid && player.closesAt !== undefined && (
                    <InvalidBidWarning
                      playerName={player.name}
                      closesAt={player.closesAt}
                      onAddDrop={onBid}
                    />
                  )}
                </Stack>
              </div>
            );
          })}
        </div>
      )}

      <BidModal
        seasonId={seasonId}
        target={isDesktop ? null : bidTarget}
        onClose={() => setBidTarget(null)}
        teams={participation.teams}
        minIncrement={settings.minIncrement}
        antiSnipeMinutes={settings.antiSnipeMinutes}
      />
    </Stack>
  );
}

function dropNames(drops: { team: MyDropList; bid: MyBidDrops } | undefined): string[] {
  if (!drops) return [];
  const name = new Map(drops.team.roster.map((player) => [player.fpid, player.name]));
  return drops.bid.dropFpids.map((fpid) => name.get(fpid) ?? `Player #${fpid}`);
}
