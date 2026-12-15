import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Center, Group, Loader, Paper, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { BidModal, type BidModalTarget } from "../../../components/BidModal";
import { GlassAuctionPlayerRow } from "../../../components/cards/GlassAuctionPlayerRow";
import { formatCountdown } from "@shared-core/countdown";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { useMyDropList, type MyDropList } from "@shared-core/useBidSheet";
import { useBidsBoard, type BidBoardRow } from "@shared-core/useBidsBoard";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { useRookieFpids } from "@shared-core/useRookieFpids";
import type { CycleType } from "@shared-core/CycleType";

// `player` opens that player's bid sheet - where an outbid or invalid-bid
// alert takes you (story 106). It's cleared once the sheet opens.
export const Route = createFileRoute("/league/$leagueId/myBids")({
  component: BidsTab,
  validateSearch: (search: Record<string, unknown>): { player?: number } => {
    const player = Number(search.player);
    return Number.isInteger(player) && player > 0 ? { player } : {};
  },
});

const SECTIONS: Array<{ category: BidBoardRow["category"]; title: string }> = [
  { category: "winning", title: "Winning" },
  { category: "outbid", title: "Outbid" },
  { category: "other", title: "Other Bids" },
];

// Several cycles (the weekly one plus any number of drop-triggered/
// commissioner ones) can be open at once now, each closing independently -
// this labels which kind a row belongs to so "closes in X" is legible
// without implying every row shares the same weekly close time.
const CYCLE_TYPE_LABEL: Record<CycleType, string | null> = {
  weekly: null,
  daily: "Daily run",
  playerDrop: "Drop window",
  manual: "Commissioner cycle",
};

// Every active bid this cycle, across every team in the league - not just
// the signed-in user's own (see api.infinileague.auction.bids.getBidsBoard,
// which already returns rows pre-grouped winning/outbid/other and pre-
// sorted by price then rank within each group - this just renders them in
// the three sections). Same glass player cards as the Players tab - tap one
// to bid or raise your max. "Other" rows only ever
// carry the same public currentPrice/leadingTeamName data the Players tab's
// board shows - never another team's real max bid.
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

  const [bidTarget, setBidTarget] = useState<BidModalTarget | null>(null);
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
    if (row && participation.teams.length > 0) openBidModal(row);
  }

  const rowByFpid = new Map(rows.map((row) => [row.fpid, row]));
  const nameOf = (fpid: number) => rowByFpid.get(fpid)?.name ?? `Player #${fpid}`;
  const invalid = (dropLists ?? []).flatMap((team) =>
    team.bids
      .filter((bid) => bid.shortDrop)
      .map((bid) => ({ teamId: team.teamId, fpid: bid.fpid })),
  );

  return (
    <Stack gap="lg">
      {invalid.map(({ teamId, fpid }) => (
        <Alert key={`${teamId}:${fpid}`} color="red" variant="light" title="Invalid bid">
          <Group justify="space-between" gap="xs">
            <Text size="sm" style={{ flex: 1 }}>
              Your bid on {nameOf(fpid)} doesn&apos;t have enough players on its drop list for the
              bids you&apos;re winning. If it isn&apos;t fixed before bidding closes, the move will
              fail and {nameOf(fpid)} will go into the next bid cycle.
            </Text>
            {participation.teams.length > 0 && (
              <Button
                size="xs"
                variant="light"
                color="red"
                onClick={() => setBidTarget({ fpid, name: nameOf(fpid), teamId })}
              >
                Add a drop
              </Button>
            )}
          </Group>
        </Alert>
      ))}
      {(dropLists ?? [])
        .filter((team) => team.bids.some((bid) => bid.leading))
        .map((team) => (
          <ClosePlan
            key={team.teamId}
            team={team}
            showTeamName={(dropLists ?? []).length > 1}
            nameOf={nameOf}
          />
        ))}
      {rows.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">No active bids this cycle.</Text>
        </Stack>
      ) : (
        SECTIONS.map(({ category, title }) => {
          const sectionRows = rows.filter((row) => row.category === category);
          if (sectionRows.length === 0) return null;
          return (
            <Stack key={category} gap={8}>
              <span className={glass.sectionLabel}>{title}</span>
              {sectionRows.map((row) => {
                const cycleLabel = CYCLE_TYPE_LABEL[row.cycleType];
                const tie = row.myTie;
                const note = [
                  row.leadingTeamName
                    ? `${row.leadingTeamName} leads${row.onWaiver ? " on waiver" : ""}`
                    : null,
                  tie && !tie.leading ? `tied at $${tie.price}, not winning` : null,
                  tie?.leading && tie.myWaiverApplied && tie.myWaiverPosition !== null
                    ? `your waiver #${tie.myWaiverPosition}`
                    : null,
                  row.myMaxBid !== null ? `your max $${row.myMaxBid}` : null,
                  cycleLabel,
                  `closes in ${formatCountdown(row.closesAt)}`,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <GlassAuctionPlayerRow
                    key={row.fpid}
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
                      bidLine: `${row.bidCount} bid${row.bidCount === 1 ? "" : "s"}`,
                      note,
                    }}
                    onBid={
                      participation.teams.length > 0 ? () => openBidModal(row) : undefined
                    }
                  />
                );
              })}
            </Stack>
          );
        })
      )}

      <BidModal
        seasonId={seasonId}
        target={bidTarget}
        onClose={() => setBidTarget(null)}
        teams={participation.teams}
        minIncrement={settings.minIncrement}
        antiSnipeMinutes={settings.antiSnipeMinutes}
      />
    </Stack>
  );
}

// "If bidding closed now": what each of your winning bids would drop -
// an empty roster spot, a player from its list, or nothing (that win
// would fail). Your own teams only.
function ClosePlan({
  team,
  showTeamName,
  nameOf,
}: {
  team: MyDropList;
  showTeamName: boolean;
  nameOf: (fpid: number) => string;
}) {
  const rosterName = new Map(team.roster.map((player) => [player.fpid, player.name]));
  return (
    <Stack gap={8}>
      <span className={glass.sectionLabel}>
        If bidding closed now{showTeamName ? ` · ${team.teamName}` : ""}
      </span>
      <Paper withBorder radius="md" p="sm">
        <Stack gap={4}>
          {team.bids
            .filter((bid) => bid.leading)
            .map((bid) => {
              const plan = bid.plannedDrop;
              const outcome =
                plan === null
                  ? "No drop left, so this move would fail"
                  : "openSpot" in plan
                    ? "Uses an empty roster spot"
                    : `Drops ${rosterName.get(plan.dropFpid) ?? `Player #${plan.dropFpid}`}`;
              return (
                <Group key={`${bid.cycleId}:${bid.fpid}`} justify="space-between" gap="xs" wrap="nowrap">
                  <Text size="sm" fw={600} truncate>
                    {nameOf(bid.fpid)}
                  </Text>
                  <Text size="sm" c={plan === null ? "red" : "dimmed"} ta="right">
                    {outcome}
                  </Text>
                </Group>
              );
            })}
        </Stack>
      </Paper>
    </Stack>
  );
}
