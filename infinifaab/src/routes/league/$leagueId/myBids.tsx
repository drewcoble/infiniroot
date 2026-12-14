import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Center, Loader, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { BidModal, type BidModalTarget } from "../../../components/BidModal";
import { GlassAuctionPlayerRow } from "../../../components/cards/GlassAuctionPlayerRow";
import { formatCountdown } from "@shared-core/countdown";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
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
    const initialAmount =
      row.myMaxBid !== null ? row.myMaxBid + settings.minIncrement : row.currentPrice;
    setBidTarget({
      fpid: row.fpid,
      name: row.name,
      initialAmount,
      ...(row.myMaxBid === 0 && row.myTeamId ? { cancelableTeamId: row.myTeamId } : {}),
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

  return (
    <Stack gap="lg">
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
