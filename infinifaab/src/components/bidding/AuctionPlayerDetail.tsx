import { useState } from "react";
import { Button, Collapse, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { PlayerHeadshot } from "@shared/league/components/cards/PlayerHeadshot";
import { formatCountdown } from "@shared-core/countdown";
import { bidCountLabel, formatCloseTime, plural, runLabel } from "../../lib/auctionRuns";
import type { CycleType } from "@shared-core/CycleType";

export interface AuctionPlayerDetailData {
  fpid: number;
  name: string;
  position: Position;
  positionRank: number;
  team: string | null;
  rosRank: number;
  cycleType: CycleType;
  closesAt: number | null;
  // Public board: null price when nobody has bid.
  price: number | null;
  bidCount: number;
  leadingTeamName: string | null;
  leaderShortDrop: boolean;
  // Your own bid, if you have one (never another team's).
  mine: {
    teamName: string;
    maxBid: number;
    winning: boolean;
    // Your bid's own drop list, first choice first, and the open roster
    // spots that would be used before any of it.
    drops: string[];
    openSpots: number;
  } | null;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Group justify="space-between" gap="xs" wrap="nowrap">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text size="sm" fw={600} ta="right">
        {value}
      </Text>
    </Group>
  );
}

// "If you win, you'll drop:" - the order a win would use: open spots
// first, then the bid's own list. Collapsed until tapped.
function IfYouWinDrops({ openSpots, drops }: { openSpots: number; drops: string[] }) {
  const [open, setOpen] = useState(false);
  const steps = [
    ...(openSpots > 0
      ? [{ name: `Nobody (${plural(openSpots, "empty slot", "empty slots")})`, note: "Used first" }]
      : []),
    ...drops.map((name, index) => ({
      name,
      note:
        index === 0 && openSpots > 0
          ? "If the empty slot is already used"
          : index > 0
            ? "If the ones above are already used"
            : null,
    })),
  ];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Stack gap={6}>
      <UnstyledButton onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <Group gap={6} wrap="nowrap">
          <Chevron size={16} aria-hidden />
          <Text size="sm" fw={600}>
            If you win, you&apos;ll drop:
          </Text>
        </Group>
      </UnstyledButton>
      <Collapse in={open}>
        {steps.length === 0 ? (
          <Text size="sm" c="red">
            No one yet. Add a player to this bid&apos;s drop list.
          </Text>
        ) : (
          <Stack component="ol" gap={4} m={0} pl="md">
            {steps.map((step) => (
              <li key={step.name}>
                <Text size="sm" span>
                  {step.name}
                </Text>
                {step.note && (
                  <Text size="xs" c="dimmed">
                    {step.note}
                  </Text>
                )}
              </li>
            ))}
          </Stack>
        )}
      </Collapse>
    </Stack>
  );
}

// The Players tab's press-and-hold detail card (story 102): the public
// board for the player, plus your own max and drop order when you've bid.
export function AuctionPlayerDetail({
  data,
  titleId,
  onClose,
  onBid,
}: {
  data: AuctionPlayerDetailData;
  titleId: string;
  onClose: () => void;
  onBid?: (() => void) | undefined;
}) {
  const mine = data.mine;
  const leader = mine?.winning ? `You (${mine.teamName})` : data.leadingTeamName;
  const openBid = () => {
    onClose();
    onBid?.();
  };
  return (
    <>
      <div className={classes.expandedHeader}>
        <PlayerHeadshot fpid={data.fpid} position={data.position} team={data.team} />
        <div style={{ minWidth: 0 }}>
          <span id={titleId} className={classes.expandedName}>
            {data.name}
          </span>
          <div className={classes.gameLine}>
            <span className={classes.gameLineText}>
              {[data.team ?? "FA", data.rosRank > 0 ? `ROS rank ${data.rosRank}` : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        </div>
        <button type="button" className={classes.closeButton} onClick={onClose} aria-label="Close">
          <X size={16} strokeWidth={2.5} />
        </button>
      </div>

      <Group justify="space-between" align="flex-end">
        <Stack gap={0}>
          <Text fw={700} fz={24} {...(mine ? { c: mine.winning ? "green" : "red" } : {})}>
            {data.price === null ? "No bids" : `$${data.price}`}
          </Text>
          {data.price !== null && (
            <Text size="xs" c="dimmed">
              current price
            </Text>
          )}
        </Stack>
        <div className={classes.pills}>
          <span className={classes.pill} style={pillStyle(positionColorOrDefault(data.position))}>
            {data.position}
            {data.positionRank > 0 ? data.positionRank : ""}
          </span>
          {mine && (
            <span className={classes.pill} style={pillStyle(mine.winning ? "green" : "red")}>
              {mine.winning ? "You lead" : "Outbid"}
            </span>
          )}
          {data.bidCount > 0 && (
            <span className={classes.pill} style={pillStyle("gray")}>
              {bidCountLabel(data.bidCount)}
            </span>
          )}
          <span className={classes.pill} style={pillStyle("gray")}>
            {runLabel(data.cycleType)}
          </span>
        </div>
      </Group>

      <Stack gap={4}>
        {leader && (
          <Fact label="Leader" value={`${leader}${data.leaderShortDrop ? " (flagged)" : ""}`} />
        )}
        {mine && <Fact label="Your max" value={`$${mine.maxBid}`} />}
        {data.closesAt !== null && (
          <Fact
            label="Closes"
            value={`${formatCloseTime(data.closesAt)} · in ${formatCountdown(data.closesAt)}`}
          />
        )}
      </Stack>

      {mine && <IfYouWinDrops openSpots={mine.openSpots} drops={mine.drops} />}

      {onBid && (
        <Group grow gap="xs">
          {mine ? (
            <>
              <Button variant="default" onClick={openBid}>
                Edit order
              </Button>
              <Button onClick={openBid}>Raise max</Button>
            </>
          ) : (
            <Button onClick={openBid}>Bid</Button>
          )}
        </Group>
      )}
    </>
  );
}
