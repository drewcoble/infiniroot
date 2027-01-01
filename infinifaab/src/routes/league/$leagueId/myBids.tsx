import { useCallback, useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Button, Card, Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { BidModal, type BidModalTarget } from "../../../components/BidModal";
import { DropPlanCard } from "../../../components/bidding/DropPlanCard";
import { FaabSummaryCard } from "../../../components/bidding/FaabSummaryCard";
import { InvalidBidWarning } from "../../../components/bidding/InvalidBidWarning";
import { RunSectionHeader } from "../../../components/bidding/RunSectionHeader";
import { GlassAuctionPlayerRow } from "../../../components/cards/GlassAuctionPlayerRow";
import { MyBidsBoard } from "../../../components/desktop/MyBidsBoard";
import { useIsDesktop, useShowRail } from "../../../lib/desktop";
import { auctionNote } from "../../../lib/auctionNotes";
import { bidCountLabel, groupByRun, runLabel } from "../../../lib/auctionRuns";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { useMyDropList } from "@shared-core/useBidSheet";
import { useBidsBoard, type BidBoardRow } from "@shared-core/useBidsBoard";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { useRookieFpids } from "@shared-core/useRookieFpids";
import { CARD_GAP } from "@shared/glass/GlassSlot";

// `player` opens that player's bid sheet - where an outbid or invalid-bid
// alert takes you (story 106). It's cleared once the sheet opens.
export const Route = createFileRoute("/league/$leagueId/myBids")({
  component: BidsTab,
  validateSearch: (search: Record<string, unknown>): { player?: number } => {
    const player = Number(search.player);
    return Number.isInteger(player) && player > 0 ? { player } : {};
  },
});

const SECTIONS: Array<{ category: BidBoardRow["category"]; title: string; color?: string }> = [
  { category: "winning", title: "Winning", color: "var(--mantine-color-green-text)" },
  { category: "outbid", title: "Outbid", color: "var(--mantine-color-red-text)" },
  { category: "other", title: "Everyone else" },
];

// The Bids tab (story 102): your FAAB and what a close would drop first,
// then every active bid in each open run - yours (winning, outbid) and
// everyone else's. getBidsBoard returns rows pre-categorized and pre-sorted
// by price then rank; "other" rows only carry the same public price and
// leading team the Players tab shows - never another team's max.
function BidsTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const { player: alertPlayer } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const rows = useBidsBoard(seasonId);
  const participation = useMyParticipation(seasonId);
  const settings = useAuctionSettings(seasonId);
  const rookieFpidSet = useRookieFpids();
  const dropLists = useMyDropList(seasonId);
  // Story 104: tables on a desktop-width window; the FAAB and drop cards
  // move to the rail once it shows.
  const isDesktop = useIsDesktop();
  const showRail = useShowRail();

  const [bidTarget, setBidTarget] = useState<BidModalTarget | null>(null);
  const closeBid = useCallback(() => setBidTarget(null), []);
  // The alert's player whose sheet this already opened.
  const [openedPlayer, setOpenedPlayer] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (alertPlayer !== undefined && alertPlayer === openedPlayer) {
      void navigate({ search: {}, replace: true });
    }
  }, [alertPlayer, openedPlayer, navigate]);

  if (alertPlayer === undefined && openedPlayer !== undefined) {
    setOpenedPlayer(undefined);
  }

  if (rows === undefined || participation === undefined || settings === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const canBid = participation.teams.length > 0;
  const openBidModal = (row: BidBoardRow) => {
    setBidTarget({
      fpid: row.fpid,
      name: row.name,
      ...(row.myTeamId ? { teamId: row.myTeamId } : {}),
      // A tie you're losing opens on Increase bid / Apply waiver.
      ...(row.myTie && !row.myTie.leading && row.myTeamId ? { tieTeamId: row.myTeamId } : {}),
    });
  };

  // Arrived from an alert: open that player's sheet once (your own bid's
  // row first). A player no longer on the board just shows the board.
  if (alertPlayer !== undefined && alertPlayer !== openedPlayer) {
    setOpenedPlayer(alertPlayer);
    const row =
      rows.find((r) => r.fpid === alertPlayer && r.myTeamId) ??
      rows.find((r) => r.fpid === alertPlayer);
    if (row && canBid) openBidModal(row);
  }

  const rowByFpid = new Map(rows.map((row) => [row.fpid, row]));
  const nameOf = (fpid: number) => rowByFpid.get(fpid)?.name ?? `Player #${fpid}`;
  const openByFpid = (fpid: number, teamId: string) => {
    const row = rows.find((r) => r.fpid === fpid && r.myTeamId === teamId);
    if (row) openBidModal(row);
    else setBidTarget({ fpid, name: nameOf(fpid), teamId });
  };
  // Invalid (flagged) bids of yours, by cycle and player.
  const invalidKeys = new Set(
    (dropLists ?? []).flatMap((team) =>
      team.bids.filter((bid) => bid.shortDrop).map((bid) => `${bid.cycleId}:${bid.fpid}`),
    ),
  );
  const ownTeams = dropLists ?? [];
  const runs = groupByRun(rows);
  const browsePlayers = () =>
    void navigate({ to: "/league/$leagueId/players", params: { leagueId } });

  const summaryCards =
    !showRail &&
    ownTeams.map((team) => (
      <Stack key={team.teamId} gap="sm">
        <FaabSummaryCard team={team} showTeamName={ownTeams.length > 1} />
        <DropPlanCard
          team={team}
          showTeamName={ownTeams.length > 1}
          nameOf={nameOf}
          onEdit={canBid ? (fpid) => openByFpid(fpid, team.teamId) : undefined}
        />
      </Stack>
    ));

  if (isDesktop) {
    return (
      <Stack gap="lg">
        {summaryCards}
        <MyBidsBoard
          seasonId={seasonId}
          rows={rows}
          dropLists={ownTeams}
          teams={participation.teams}
          rookieFpids={rookieFpidSet}
          minIncrement={settings.minIncrement}
          antiSnipeMinutes={settings.antiSnipeMinutes}
          target={bidTarget}
          onOpen={canBid ? openBidModal : undefined}
          onClose={closeBid}
          empty={
            <NoBidsCard
              title={runs.length === 0 ? "No one has bid yet" : "You don't have any open bids"}
              onBrowse={browsePlayers}
            />
          }
        />
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      {summaryCards}

      {runs.length === 0 ? (
        <NoBidsCard
          title="No one has bid yet"
          onBrowse={() => void navigate({ to: "/league/$leagueId/players", params: { leagueId } })}
        />
      ) : (
        runs.map((run) => {
          const mineInRun = run.rows.some((row) => row.myTeamId !== null);
          return (
            <Stack key={run.cycleId} gap="sm">
              <RunSectionHeader label={runLabel(run.cycleType)} closesAt={run.closesAt} />
              {!mineInRun && (
                <NoBidsCard
                  title="You haven't bid in this run"
                  onBrowse={() =>
                    void navigate({ to: "/league/$leagueId/players", params: { leagueId } })
                  }
                />
              )}
              {SECTIONS.map(({ category, title, color }) => {
                const sectionRows = run.rows.filter((row) => row.category === category);
                if (sectionRows.length === 0) return null;
                return (
                  <Stack key={category} gap={CARD_GAP}>
                    <span className={glass.sectionLabel} {...(color ? { style: { color } } : {})}>
                      {title}
                    </span>
                    {sectionRows.map((row) => {
                      const { note, noteWarning } = auctionNote({
                        leadingTeamName: row.leadingTeamName,
                        onWaiver: row.onWaiver,
                        leaderShortDrop: row.leaderShortDrop,
                        category: row.myTeamId !== null ? row.category : null,
                        myMaxBid: row.myMaxBid,
                        myTie: row.myTie,
                        cycleType: row.cycleType,
                        closesAt: row.closesAt,
                        showRun: false,
                      });
                      const invalid = invalidKeys.has(`${row.cycleId}:${row.fpid}`);
                      const onBid = canBid ? () => openBidModal(row) : undefined;
                      return (
                        <Stack key={`${row.cycleId}:${row.fpid}`} gap={6}>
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
                              price: `$${row.currentPrice}`,
                              priceColor:
                                row.category === "winning"
                                  ? "green"
                                  : row.category === "outbid"
                                    ? "red"
                                    : undefined,
                              bidLine: bidCountLabel(row.bidCount),
                              note,
                              noteWarning,
                              highlight:
                                row.category === "winning"
                                  ? "win"
                                  : row.category === "outbid"
                                    ? "out"
                                    : undefined,
                              badge: invalid ? { label: "Fix", color: "yellow" } : undefined,
                            }}
                            onBid={onBid}
                          />
                          {invalid && (
                            <InvalidBidWarning
                              playerName={row.name}
                              closesAt={row.closesAt}
                              onAddDrop={onBid}
                            />
                          )}
                        </Stack>
                      );
                    })}
                  </Stack>
                );
              })}
            </Stack>
          );
        })
      )}

      <BidModal
        seasonId={seasonId}
        target={bidTarget}
        onClose={closeBid}
        teams={participation.teams}
        minIncrement={settings.minIncrement}
        antiSnipeMinutes={settings.antiSnipeMinutes}
      />
    </Stack>
  );
}

function NoBidsCard({ title, onBrowse }: { title: string; onBrowse: () => void }) {
  const isDesktop = useIsDesktop();
  return (
    <Card padding="md" radius="md">
      <Stack gap="xs" align="flex-start">
        <Text fw={700}>{title}</Text>
        <Text size="sm" c="dimmed">
          {isDesktop ? "Pick" : "Tap"} a player on the Players tab to bid. Bidding starts at $0.
        </Text>
        <Button size="xs" variant="light" onClick={onBrowse}>
          Browse players
        </Button>
      </Stack>
    </Card>
  );
}
