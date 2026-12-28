import { Card, CloseButton, Group, Stack, Text } from "@mantine/core";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { BidSheetBody, type BidSheetBodyProps } from "../BidModal";

export interface BidPanelPlayer {
  name: string;
  position: Position;
  positionRank: number;
  team: string | null;
  isRookie: boolean;
  injury?: { status: string; statusShort: string } | undefined;
}

// Story 103: the bid sheet docked beside the desktop Players board, on
// windows 1440px and wider (narrower windows open the same sheet in
// BidModal). It's the same BidSheetBody the pop-up holds, in a glass card
// that stays in view while the list scrolls under it. `target` is never
// null here: the board only renders the panel while a player is open.
export function BidPanel({
  player,
  ...sheet
}: BidSheetBodyProps & { player: BidPanelPlayer }) {
  const rankLine = [
    player.team,
    player.positionRank > 0 ? `${player.position}${player.positionRank}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card
      component="aside"
      aria-label={`Bid on ${player.name}`}
      padding="lg"
      style={{
        position: "sticky",
        top: 16,
        maxHeight: "calc(100vh - 32px)",
        overflowY: "auto",
      }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Stack gap={4} style={{ minWidth: 0 }}>
            <Text fz={20} fw={700} lh={1.2}>
              {player.name}
            </Text>
            <Group gap={6} wrap="wrap">
              <span
                className={`${glass.pill} ${glass.nameBadge}`}
                style={pillStyle(positionColorOrDefault(player.position))}
              >
                {player.position}
              </span>
              {player.isRookie && (
                <span className={`${glass.pill} ${glass.nameBadge}`} style={pillStyle("grape")}>
                  R
                </span>
              )}
              {player.injury && (
                <span
                  className={`${glass.pill} ${glass.nameBadge}`}
                  style={pillStyle(injuryColor(player.injury.status))}
                  title={player.injury.status}
                >
                  {player.injury.statusShort}
                </span>
              )}
              {rankLine && (
                <Text size="sm" c="dimmed">
                  {rankLine}
                </Text>
              )}
            </Group>
          </Stack>
          <CloseButton aria-label="Close bid panel" onClick={sheet.onClose} />
        </Group>
        {/* Keyed by player: unlike the pop-up, the panel stays mounted while
            another row is clicked, so a fresh sheet per player keeps a bid
            still in flight for the last one from finishing on this one. */}
        <BidSheetBody key={sheet.target?.fpid} {...sheet} />
      </Stack>
    </Card>
  );
}
