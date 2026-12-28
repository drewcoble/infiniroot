import { useMemo, type CSSProperties } from "react";
import { Anchor, Group, Popover, Stack, Text, Tooltip } from "@mantine/core";
import { GlassSlotChip } from "@shared/league/components/cards/GlassMatchupCard";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { CircleAlert, CircleCheck, RotateCcw } from "lucide-react";
import type { SlotDescriptor } from "../../lib/rosterSlots";
import { categoryForSlot } from "../../lib/budgetCategories";
import { CATEGORY_COLORS } from "../../constants/budget";
import { positionColorOrDefault } from "@shared/positionColors";
import { useHoldRepeat } from "@shared/useHoldRepeat";
import { useRookieFpids } from "../../hooks/useRookieFpids";
import { RookieBadge } from "@shared/RookieBadge";
import type { DraftValueRow, Position } from "../../types";

// How many closest-priced players the popover shows - "3-5" was the ask;
// always showing the max of that range gives the fullest comparison.
const CLOSEST_PLAYERS_COUNT = 5;

// A slot's position filter, with an optional fallback tier - e.g. SFLEX
// prefers QB, but if there aren't enough QBs to fill the list, the popover
// tops it up with the league's regular FLEX-eligible positions instead of
// showing a half-empty list. Every other slot just has an empty fallback
// (see BudgetTab.tsx's eligiblePositionsForSlot).
export interface SlotPositionPreference {
  primary: readonly Position[];
  fallback: readonly Position[];
}

// The player actually occupying a filled slot (a live pick or a keeper -
// see BudgetTab's filledSlotPlayers), not just its price - lets the popover
// show who's there instead of the closest-available list, which only makes
// sense for an open slot.
export interface FilledSlotPlayer {
  fpid: number;
  name: string;
  position: Position;
  price: number;
}

interface SlotRowProps {
  slot: SlotDescriptor;
  amount: number;
  maxAmount: number;
  onChange: (amount: number) => void;
  isOverridden?: boolean;
  onRevert?: () => void;
  // Undefined while the slot's still open. Drives the mismatch check (price
  // vs. `amount`, the budgeted amount) and swaps the popover's content from
  // the closest-available list to this player - the controls stay live
  // either way, since correcting a filled slot's number is still valid.
  filledPlayer?: FilledSlotPlayer;
  // Every still-available (not drafted, not kept) player across every
  // position - BudgetTab.tsx filters getDraftValues' output once and shares
  // this same array across every row rather than each row re-deriving it.
  availablePlayers: DraftValueRow[];
  // See BudgetTab.tsx's eligiblePositionsForSlot.
  eligiblePositions: SlotPositionPreference;
  onSelectPlayer: (fpid: number) => void;
}

export function SlotRow({
  slot,
  amount,
  maxAmount,
  onChange,
  isOverridden,
  onRevert,
  filledPlayer,
  availablePlayers,
  eligiblePositions,
  onSelectPlayer,
}: SlotRowProps) {
  const rookieFpids = useRookieFpids();
  const color = CATEGORY_COLORS[categoryForSlot(slot)];
  const isFilled = filledPlayer !== undefined;
  // Exact match, not "close enough" - the budgeted amount should equal what
  // was actually spent once a slot's filled; any difference means the plan
  // is now stale for this slot and worth fixing.
  const mismatch = filledPlayer !== undefined && filledPlayer.price !== amount;

  const decrementHold = useHoldRepeat(() => onChange(Math.max(amount - 1, 0)));
  const incrementHold = useHoldRepeat(() => onChange(amount + 1));

  // Recomputed on every amount change (a lot cheaper than it looks - the
  // pool BudgetTab hands down is already drafted/kept-filtered, so this is
  // just a position filter + sort over what's usually a few dozen rows).
  // Primary-position matches always come first (closest-priced among
  // themselves); the fallback tier only fills in whatever's left over if
  // primary alone can't reach CLOSEST_PLAYERS_COUNT - see SFLEX's
  // preference (QB, falling back to FLEX-eligible positions) in
  // BudgetTab.tsx's eligiblePositionsForSlot. Skipped entirely once the
  // slot's filled - the popover shows the assigned player instead, so
  // there's nothing to rank.
  const closestPlayers = useMemo(() => {
    if (isFilled) return [];

    const byCloseness = (a: DraftValueRow, b: DraftValueRow) =>
      Math.abs(a.dollarValue - amount) - Math.abs(b.dollarValue - amount);

    const primaryPool = availablePlayers
      .filter((row) => eligiblePositions.primary.includes(row.position))
      .sort(byCloseness);

    if (
      primaryPool.length >= CLOSEST_PLAYERS_COUNT ||
      eligiblePositions.fallback.length === 0
    ) {
      return primaryPool.slice(0, CLOSEST_PLAYERS_COUNT);
    }

    const fallbackPool = availablePlayers
      .filter((row) => eligiblePositions.fallback.includes(row.position))
      .sort(byCloseness);

    return [...primaryPool, ...fallbackPool].slice(0, CLOSEST_PLAYERS_COUNT);
  }, [availablePlayers, eligiblePositions, amount, isFilled]);

  // Filled slots read as green-tinted glass, a price that doesn't match
  // the budget as orange - the card itself carries the state, like
  // infinileague's live cards.
  const tint = mismatch ? "251, 146, 60" : isFilled ? "74, 222, 128" : null;
  const fillPct = maxAmount > 0 ? Math.min((amount / maxAmount) * 100, 100) : 0;

  return (
    <div className={glass.rosterRow}>
      <GlassSlotChip label={slot.label} />
      <div
        className={glass.card}
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          padding: "8px 8px 8px 12px",
          ...(tint
            ? {
                background: `linear-gradient(150deg, rgba(${tint}, 0.16) 0%, rgba(${tint}, 0.06) 100%)`,
              }
            : {}),
        }}
      >
        {mismatch && filledPlayer ? (
          <Tooltip
            label={`Spent $${filledPlayer.price} vs. $${amount} budgeted - update the amount to match`}
            withArrow
          >
            <CircleAlert size={15} color="light-dark(var(--mantine-color-orange-7), var(--mantine-color-orange-4))" aria-label="Budget mismatch" />
          </Tooltip>
        ) : (
          isFilled && (
            <CircleCheck size={15} color="light-dark(var(--mantine-color-green-7), var(--mantine-color-green-4))" aria-label="Slot filled" />
          )
        )}
        <Popover withArrow shadow="md" width={260} position="bottom" withinPortal>
          <Popover.Target>
            <button
              type="button"
              className={glass.meter}
              aria-label={filledPlayer ? `${slot.label}: ${filledPlayer.name}` : `Players near $${amount}`}
              style={{ flex: 1, margin: 0, height: 8, border: "none", padding: 0, cursor: "pointer" }}
            >
              <span
                className={glass.meterFill}
                style={{
                  width: `${fillPct}%`,
                  background: mismatch
                    ? "var(--mantine-color-orange-4)"
                    : isFilled
                      ? "var(--mantine-color-green-4)"
                      : `var(--mantine-color-${color}-5)`,
                }}
              />
            </button>
          </Popover.Target>
          <Popover.Dropdown>
            <Stack gap={6}>
              <Text size="xs" fw={600} c="dimmed">
                {filledPlayer ? "Assigned" : `Closest to $${amount}`}
              </Text>
              {filledPlayer ? (
                <PlayerLine
                  fpid={filledPlayer.fpid}
                  name={filledPlayer.name}
                  position={filledPlayer.position}
                  isRookie={rookieFpids.has(filledPlayer.fpid)}
                  right={`$${filledPlayer.price}`}
                  onSelectPlayer={onSelectPlayer}
                />
              ) : closestPlayers.length === 0 ? (
                <Text size="xs" c="dimmed">
                  No available players found.
                </Text>
              ) : (
                closestPlayers.map((player) => (
                  <PlayerLine
                    key={player.fpid}
                    fpid={player.fpid}
                    name={player.name}
                    position={player.position}
                    isRookie={rookieFpids.has(player.fpid)}
                    detail={`${player.points.toFixed(1)} pts`}
                    right={`$${Math.round(player.dollarValue)}`}
                    onSelectPlayer={onSelectPlayer}
                  />
                ))
              )}
            </Stack>
          </Popover.Dropdown>
        </Popover>
        <button
          type="button"
          className={glass.actionButton}
          style={{ flex: "0 0 36px", height: 36, padding: 0, fontSize: 18 }}
          aria-label={`Lower ${slot.label} budget`}
          onClick={() => onChange(Math.max(amount - 1, 0))}
          {...decrementHold}
        >
          −
        </button>
        <span className="num" style={{ width: 38, textAlign: "center", fontSize: 15 }}>
          ${amount}
        </span>
        <button
          type="button"
          className={glass.actionButton}
          style={{ flex: "0 0 36px", height: 36, padding: 0, fontSize: 18 }}
          aria-label={`Raise ${slot.label} budget`}
          onClick={() => onChange(amount + 1)}
          {...incrementHold}
        >
          +
        </button>
        {onRevert && (
          <button
            type="button"
            className={`${glass.actionButton} ${isOverridden ? glass.actionButtonTinted : ""}`}
            style={
              {
                flex: "0 0 36px",
                height: 36,
                padding: 0,
                "--pill-tint": "var(--mantine-color-orange-6)",
              } as CSSProperties
            }
            disabled={!isOverridden}
            onClick={onRevert}
            aria-label={isOverridden ? "Revert to original amount" : "Following original budget"}
            title={isOverridden ? "Revert to original amount" : "Following original budget"}
          >
            <RotateCcw size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function PlayerLine({
  fpid,
  name,
  position,
  isRookie,
  detail,
  right,
  onSelectPlayer,
}: {
  fpid: number;
  name: string;
  position: Position;
  isRookie: boolean;
  detail?: string;
  right: string;
  onSelectPlayer: (fpid: number) => void;
}) {
  return (
    <Group justify="space-between" wrap="nowrap" gap={8}>
      <Group gap={6} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        <span className={`${glass.pill} ${glass.nameBadge}`} style={pillStyle(positionColorOrDefault(position))}>
          {position}
        </span>
        <Anchor
          component="button"
          type="button"
          size="xs"
          truncate
          style={{ flex: 1, minWidth: 0, textAlign: "left" }}
          onClick={() => onSelectPlayer(fpid)}
        >
          {name}
        </Anchor>
        {isRookie && <RookieBadge />}
      </Group>
      {detail && (
        <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
          {detail}
        </Text>
      )}
      <Text size="xs" fw={600} style={{ whiteSpace: "nowrap" }}>
        {right}
      </Text>
    </Group>
  );
}
