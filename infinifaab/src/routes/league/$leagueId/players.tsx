import { useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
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
import { GlassSearch } from "@shared/glass/GlassSearch";
import { getErrorMessage } from "@shared/errors";
import { BidModal, type BidModalTarget } from "../../../components/BidModal";
import { GlassAuctionPlayerRow } from "../../../components/cards/GlassAuctionPlayerRow";
import { PlayersBoard } from "../../../components/desktop/PlayersBoard";
import { formatCountdown } from "@shared-core/countdown";
import { useAuctionBoardState } from "@shared-core/useAuctionBoardState";
import {
  useAuctionSettings,
  type AuctionSettingsWithCalendar,
} from "@shared-core/useAuctionSettings";
import { useBidsBoard } from "@shared-core/useBidsBoard";
import { useCloseAuctionCycleNow } from "@shared-core/useCloseAuctionCycleNow";
import { useManualCycleCandidates } from "@shared-core/useManualCycleCandidates";
import { useMyBids, type MyBidRow } from "@shared-core/useMyBids";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { useOpenAuctionCycleNow } from "@shared-core/useOpenAuctionCycleNow";
import { useRookieFpids } from "@shared-core/useRookieFpids";
import { useStartManualAuctionCycle } from "@shared-core/useStartManualAuctionCycle";
import { useWaiverEligiblePlayers, type WaiverPlayerRow } from "@shared-core/useWaiverEligiblePlayers";
import type { CycleType } from "@shared-core/CycleType";

export const Route = createFileRoute("/league/$leagueId/players")({
  component: PlayersTab,
});

// Why no weekly run is open (story 120's season calendar first).
function calendarNote(settings: AuctionSettingsWithCalendar): string {
  if (!settings.enabled) return " and the weekly schedule is off.";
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
    return ". Bidding has stopped for the season.";
  }
  if (settings.biddingOpensAt !== undefined && now < settings.biddingOpensAt) {
    return `. Bidding opens ${when(settings.biddingOpensAt)}.`;
  }
  if (settings.runsPaused) return ". The commissioner has paused new runs.";
  return " - check back soon.";
}

// A real league's full waiver pool can be thousands of players (see the
// Shadynasty's bug writeup - 2,950 eligible for one 10-team league), so
// this is windowed against the page's own scroll the same way infinileague's
// own Players tab is (useWindowVirtualizer) - only cards actually in the
// viewport are ever mounted. A card's note line (leading team, cycle, close
// time) only shows when there's something to say, so rows come in two
// heights - this measures each rendered card's real height
// (measureElement) instead of trusting a single hardcoded estimate.
const ESTIMATED_ROW_HEIGHT = 84;

// Several cycles (the weekly one plus any number of drop-triggered/
// commissioner ones) can be open at once now - this labels a card's own
// cycle when it isn't the regular weekly one, so its independent close time
// doesn't read as a typo against the weekly banner above it.
const CYCLE_TYPE_LABEL: Record<CycleType, string | null> = {
  weekly: null,
  daily: "Daily run",
  playerDrop: "Drop window",
  manual: "Commissioner cycle",
};

function boardKey(cycleId: string, fpid: number): string {
  return `${cycleId}:${fpid}`;
}

function PlayersTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;

  const players = useWaiverEligiblePlayers(seasonId);
  const board = useAuctionBoardState(seasonId);
  const myBids = useMyBids(seasonId);
  // Reused for its winning/outbid categorization (see getBidsBoard's own
  // comment) - compares by teamId under the hood, unlike this file's own
  // boardByKey/myBidsByKey maps, which only carry team names and can't
  // safely tell "leading team" and "my team" apart by string match alone.
  const bidsBoard = useBidsBoard(seasonId);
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
  const [manualFpids, setManualFpids] = useState<string[]>([]);
  const [manualDuration, setManualDuration] = useState<number | "">(60);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualLoading, setManualLoading] = useState(false);
  // Desktop-width windows get the wide players table (story 103) in place
  // of the card list below; the cycle banner and commissioner tools above
  // it are the same on both.
  const isDesktop = useMediaQuery("(min-width: 48em)", false, {
    getInitialValueInEffect: false,
  });

  // Same simple client-side substring match infinidraft's own PlayersLeftTab
  // uses for its search box - one query narrows the whole (potentially
  // thousands-deep, see ESTIMATED_ROW_HEIGHT's comment) list at once.
  const query = search.trim().toLowerCase();
  const filteredPlayers = (players ?? []).filter((row) =>
    query ? row.name.toLowerCase().includes(query) : true,
  );

  // Hooks must run unconditionally every render, so the virtualizer is set
  // up here (using the not-yet-loaded-safe filteredPlayers, itself already
  // `?? []`-safe) rather than after the loading early-return below.
  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useWindowVirtualizer({
    count: isDesktop ? 0 : filteredPlayers.length,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 8,
    scrollMargin: listRef.current?.offsetTop ?? 0,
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

  const categoryByKey = new Map(bidsBoard.map((r) => [boardKey(r.cycleId, r.fpid), r.category]));
  const boardByKey = new Map(board.rows.map((r) => [boardKey(r.cycleId, r.fpid), r]));
  const myBidsByKey = new Map<string, MyBidRow[]>();
  for (const bid of myBids) {
    const key = boardKey(bid.cycleId, bid.fpid);
    const list = myBidsByKey.get(key) ?? [];
    list.push(bid);
    myBidsByKey.set(key, list);
  }

  const openBidModal = (row: WaiverPlayerRow) => {
    if (!row.cycleId) return;
    const existingBid = myBidsByKey.get(boardKey(row.cycleId, row.fpid))?.[0];
    setBidTarget({
      fpid: row.fpid,
      name: row.name,
      ...(existingBid ? { teamId: existingBid.teamId } : {}),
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
      {!weeklyCycle && (
        <Stack gap="xs">
          <Alert color="yellow" variant="light">
            No weekly auction window is open right now
            {calendarNote(settings)}
          </Alert>
          {isCommissioner && (
            <Group>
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
                style={{ alignSelf: "flex-end" }}
              >
                Open auction now
              </Button>
            </Group>
          )}
        </Stack>
      )}
      {weeklyCycle && (
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            Closes in {formatCountdown(weeklyCycle.closesAt)}
          </Text>
          {isCommissioner && (
            <Button
              size="xs"
              color="red"
              variant="light"
              onClick={() => void handleCloseNow()}
              loading={cycleActionLoading}
            >
              Close now
            </Button>
          )}
        </Group>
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
        <GlassSearch
          placeholder="Search players"
          label="Search players"
          value={search}
          onChange={setSearch}
        />
      )}

      {isDesktop ? null : players.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No players are currently on waivers.</Text>
        </Stack>
      ) : filteredPlayers.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No players match your search.</Text>
        </Stack>
      ) : (
        <div ref={listRef} style={{ position: "relative", height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = filteredPlayers[item.index];
            if (!row) return null;
            const key = row.cycleId ? boardKey(row.cycleId, row.fpid) : null;
            const boardRow = key ? boardByKey.get(key) : undefined;
            const myMax = key ? myBidsByKey.get(key)?.[0]?.maxBid : undefined;
            const category = key ? categoryByKey.get(key) : undefined;
            // Tints the price green when you're winning, red when outbid -
            // not the whole card (tried that, too visually loud).
            const priceColor =
              category === "winning" ? "green" : category === "outbid" ? "red" : undefined;
            const cycleLabel = CYCLE_TYPE_LABEL[row.cycleType];
            const note = [
              boardRow?.leadingTeamName
                ? `${boardRow.leadingTeamName} leads${boardRow.onWaiver ? " on waiver" : ""}`
                : null,
              myMax !== undefined ? `your max $${myMax}` : null,
              cycleLabel,
              row.closesAt !== undefined ? `closes in ${formatCountdown(row.closesAt)}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            const canBid = !!row.cycleId && participation.teams.length > 0;
            return (
              <div
                key={row.fpid}
                ref={virtualizer.measureElement}
                data-index={item.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  paddingBottom: 8,
                  transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <GlassAuctionPlayerRow
                  data={{
                    fpid: row.fpid,
                    rank: row.rosRank,
                    name: row.name,
                    position: row.position,
                    positionRank: row.positionRank,
                    team: row.team,
                    isRookie: rookieFpidSet.has(row.fpid),
                    injury: row.injury,
                    price: boardRow ? `$${boardRow.currentPrice}` : "",
                    priceColor,
                    bidLine: boardRow
                      ? `${boardRow.bidCount} bid${boardRow.bidCount === 1 ? "" : "s"}`
                      : "",
                    note,
                  }}
                  onBid={canBid ? () => openBidModal(row) : undefined}
                />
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
