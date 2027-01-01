import { Fragment, useEffect, useRef, useState, type CSSProperties } from "react";
import { useBidDraft } from "./nominationPrice";
import {
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { CircleSlash, Crosshair } from "lucide-react";
import type { Doc, Id } from "@infinidata/dataModel";
import type { Position, PlayerTag, ValueGap } from "../../../types";
import type { PlanSlotMatch } from "../../../lib/planRecommendation";
import type { StandardValueRow } from "../../../lib/standardValues";
import type { ConsistencyLabel } from "../../../lib/consistency";
import { positionColorOrDefault } from "@shared/positionColors";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import { formatSignedDollar, keeperValueColor } from "../../../lib/keeperValue";
import { useHoldRepeat } from "@shared/useHoldRepeat";
import { GlassSearch } from "@shared/glass/GlassSearch";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { GlassDraftPlayerRow } from "../../../components/cards/GlassDraftPlayerRow";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export interface SearchResult {
  fpid: number;
  name: string;
  position: Position;
  team: string | null;
  // DraftTopBar.tsx populates these on every row regardless of which panel
  // renders them, but SearchBody only ever displays them on touchFriendly
  // (MobileNomination's) rows - desktop's NominationPanel card has no room
  // for them.
  tag?: PlayerTag;
  valueGap?: ValueGap;
  consistency?: ConsistencyLabel;
  onCycleTag?: () => void;
}


interface NominationPanelProps {
  nextPickNumber: number;
  totalPicks: number;
  teams: Doc<"seasonTeams">[];
  // Turn selector - only rendered while nothing's on the block yet (once
  // bidding starts, "who nominates next" isn't actionable) and only when the
  // league has a configured nomination order to begin with.
  nominationOrderEnabled: boolean;
  turnTeamId: Id<"seasonTeams"> | null | undefined;
  onSetTurnTeam: (teamId: Id<"seasonTeams"> | null) => void;

  activeNomination: Doc<"draftNominations"> | undefined;
  nominatedPlayer: { name: string; team: string | null } | undefined;
  nominatedValue: { dollarValue: number } | undefined;
  nominatedStandardValue: StandardValueRow | undefined;
  planMatch: PlanSlotMatch | undefined;
  winnerTeamId: string | null;
  onWinnerTeamIdChange: (id: string | null) => void;
  onBumpBid: (delta: number) => void;
  onSetBid: (amount: number) => void;
  // The price in the box (story 562).
  onLogWin: (price: number) => void;
  onLogWinner: (price: number) => void;
  onPass: () => void;

  search: string;
  onSearchChange: (value: string) => void;
  searchResults: SearchResult[];
  activePositions: Position[];
  draftValueByFpid: Map<number, { dollarValue: number }>;
  onNominate: (fpid: number) => void;
  onAddCustomPlayer: (name: string, position: Position) => void;

  actionError: string | null;
  onSelectPlayer: (fpid: number) => void;
}

// Everything needed to run the auction lives in one condensed card, docked
// to the left of the budget stat tiles at the top of every Draft Room tab -
// search + nominate the next player, watch/bump the bid, and log who won,
// all without leaving whichever tab you're on. Swaps between two bodies
// depending on whether a nomination is currently on the block.
export function NominationPanel({
  nextPickNumber,
  totalPicks,
  teams,
  nominationOrderEnabled,
  turnTeamId,
  onSetTurnTeam,
  activeNomination,
  nominatedPlayer,
  nominatedValue,
  nominatedStandardValue,
  planMatch,
  winnerTeamId,
  onWinnerTeamIdChange,
  onBumpBid,
  onSetBid,
  onLogWin,
  onLogWinner,
  onPass,
  search,
  onSearchChange,
  searchResults,
  activePositions,
  draftValueByFpid,
  onNominate,
  onAddCustomPlayer,
  actionError,
  onSelectPlayer,
}: NominationPanelProps) {
  const nominatingTeam = activeNomination
    ? teams.find((team) => team._id === activeNomination.nominatingTeamId)
    : undefined;

  return (
    <div className={glass.card} style={{ padding: 12 }}>
      <Stack gap={8}>
        <Group justify="space-between" gap="xs" wrap="wrap">
          <Group gap={4} wrap="nowrap">
            <span className={glass.sectionLabel} style={{ whiteSpace: "nowrap" }}>
              Pick {nextPickNumber} of {totalPicks}
            </span>
          </Group>
          {activeNomination
            ? nominatingTeam && (
                <span className={glass.sectionLabel} style={{ whiteSpace: "nowrap" }}>
                  Nominated by {nominatingTeam.name}
                </span>
              )
            : nominationOrderEnabled && (
                <Group gap={6} wrap="nowrap">
                  <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                    Nominating team
                  </Text>
                  <Select
                    size="xs"
                    w={120}
                    placeholder="Set turn..."
                    data={[
                      { value: "__manual__", label: "— Manual —" },
                      ...teams.map((team) => ({
                        value: team._id,
                        label: team.name,
                      })),
                    ]}
                    value={turnTeamId ?? "__manual__"}
                    onChange={(value) =>
                      onSetTurnTeam(
                        !value || value === "__manual__"
                          ? null
                          : (value as Id<"seasonTeams">),
                      )
                    }
                    allowDeselect={false}
                  />
                </Group>
              )}
        </Group>

        {actionError && (
          <Text c="red" size="xs">
            {actionError}
          </Text>
        )}

        {activeNomination ? (
          <ActiveNominationBody
            key={activeNomination._id}
            activeNomination={activeNomination}
            nominatedPlayer={nominatedPlayer}
            nominatedValue={nominatedValue}
            nominatedStandardValue={nominatedStandardValue}
            planMatch={planMatch}
            teams={teams}
            winnerTeamId={winnerTeamId}
            onWinnerTeamIdChange={onWinnerTeamIdChange}
            onBumpBid={onBumpBid}
            onSetBid={onSetBid}
            onLogWin={onLogWin}
            onLogWinner={onLogWinner}
            onPass={onPass}
            onSelectPlayer={onSelectPlayer}
          />
        ) : (
          <SearchBody
            search={search}
            onSearchChange={onSearchChange}
            searchResults={searchResults}
            activePositions={activePositions}
            draftValueByFpid={draftValueByFpid}
            onNominate={onNominate}
            onAddCustomPlayer={onAddCustomPlayer}
            onSelectPlayer={onSelectPlayer}
          />
        )}
      </Stack>
    </div>
  );
}

interface ActiveNominationBodyProps {
  activeNomination: Doc<"draftNominations">;
  nominatedPlayer: { name: string; team: string | null } | undefined;
  nominatedValue: { dollarValue: number } | undefined;
  nominatedStandardValue: StandardValueRow | undefined;
  planMatch: PlanSlotMatch | undefined;
  teams: Doc<"seasonTeams">[];
  winnerTeamId: string | null;
  onWinnerTeamIdChange: (id: string | null) => void;
  onBumpBid: (delta: number) => void;
  onSetBid: (amount: number) => void;
  // The price in the box (story 562).
  onLogWin: (price: number) => void;
  onLogWinner: (price: number) => void;
  onPass: () => void;
  onSelectPlayer: (fpid: number) => void;
}

function ActiveNominationBody({
  activeNomination,
  nominatedPlayer,
  nominatedValue,
  nominatedStandardValue,
  planMatch,
  teams,
  winnerTeamId,
  onWinnerTeamIdChange,
  onBumpBid,
  onSetBid,
  onLogWin,
  onLogWinner,
  onPass,
  onSelectPlayer,
}: ActiveNominationBodyProps) {
  // The price box's draft, and the price "I won" and "Log winner" record:
  // what's in the box, even before it's saved (story 562).
  const { bidDraft, setBidDraft, price, bump, inputProps } = useBidDraft(
    activeNomination,
    onSetBid,
    onBumpBid,
  );

  const decrementBidHold = useHoldRepeat(() => bump(-1));
  const incrementBidHold = useHoldRepeat(() => bump(1));

  // The two market-value figures read as a short dotted sentence rather
  // than competing separately-labeled tags - only ever 0-2 short fragments,
  // so a plain join reads cleaner here than another row of badges.
  const marketDiff =
    nominatedValue && nominatedStandardValue
      ? Math.round(nominatedValue.dollarValue) -
        Math.round(nominatedStandardValue.auctionValue)
      : null;
  const valueParts = [
    nominatedValue ? `Fair ~$${Math.round(nominatedValue.dollarValue)}` : null,
    marketDiff !== null ? (
      <Text
        key="market"
        component="span"
        inherit
        fw={600}
        c={keeperValueColor(marketDiff)}
      >
        vs. market {formatSignedDollar(marketDiff)}
      </Text>
    ) : null,
    planMatch
      ? `${planMatch.slotLabel} ~$${Math.round(planMatch.amount)}`
      : null,
  ].filter((part) => part !== null);

  return (
    <Stack gap={6}>
      <Group justify="space-between" align="center" wrap="nowrap">
        <Group gap={6} align="center" wrap="nowrap" style={{ minWidth: 0 }}>
          <button
            type="button"
            className={glass.name}
            style={{ all: "unset", cursor: "pointer", fontWeight: 650, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            onClick={() => onSelectPlayer(activeNomination.fpid)}
          >
            {nominatedPlayer?.name ?? `Player #${activeNomination.fpid}`}
          </button>
          <span
            className={`${glass.pill} ${glass.nameBadge}`}
            style={pillStyle(positionColorOrDefault(activeNomination.position))}
          >
            {activeNomination.position}
          </span>
          {nominatedPlayer?.team && (
            <span className={`${glass.pill} ${glass.nameBadge}`} style={rankPillStyle(false)}>
              {nominatedPlayer.team}
            </span>
          )}
        </Group>
        <Group gap={4} align="center" wrap="nowrap">
          <button
            type="button"
            className={glass.actionButton}
            style={{ flex: "0 0 28px", height: 30, padding: 0 }}
            aria-label="Lower price"
            onClick={() => bump(-1)}
            {...decrementBidHold}
          >
            −
          </button>
          <label className={glass.search} style={{ height: 32, padding: "0 6px", width: 72 }}>
          <NumberInput
            hideControls
            min={1}
            allowDecimal={false}
            allowNegative={false}
            value={bidDraft}
            onChange={setBidDraft}
            {...inputProps}
            prefix="$"
            aria-label="Price"
            variant="unstyled"
            size="sm"
            styles={{
              input: {
                fontFamily: "var(--font-numeric)",
                fontWeight: 700,
                textAlign: "center",
                color: "light-dark(var(--mantine-color-saddlebrown-7), var(--mantine-color-saddlebrown-3))",
              },
            }}
          />
          </label>
          <button
            type="button"
            className={glass.actionButton}
            style={{ flex: "0 0 28px", height: 30, padding: 0 }}
            aria-label="Raise price"
            onClick={() => bump(1)}
            {...incrementBidHold}
          >
            +
          </button>
        </Group>
      </Group>
      {valueParts.length > 0 && (
        <Text size="xs" c="dimmed">
          {valueParts.map((part, index) => (
            <Fragment key={index}>
              {index > 0 && "  ·  "}
              {part}
            </Fragment>
          ))}
        </Text>
      )}
      <Group gap={6} wrap="wrap">
        <button
          type="button"
          className={`${glass.actionButton} ${glass.actionButtonTinted}`}
          style={{ flex: "0 0 auto", height: 30, fontSize: 13, "--pill-tint": "var(--mantine-color-saddlebrown-6)" } as CSSProperties}
          disabled={price === null}
          onClick={() => {
            if (price !== null) onLogWin(price);
          }}
        >
          {price === null ? "Enter a price" : `I won @ $${price}`}
        </button>
        <Select
          size="xs"
          placeholder="Someone else won..."
          data={teams
            .filter((team) => !team.isSelf)
            .map((team) => ({ value: team._id, label: team.name }))}
          value={winnerTeamId}
          onChange={onWinnerTeamIdChange}
          w={150}
        />
        <button
          type="button"
          className={glass.actionButton}
          style={{ flex: "0 0 auto", height: 30, fontSize: 13 }}
          disabled={!winnerTeamId || price === null}
          onClick={() => {
            if (price !== null) onLogWinner(price);
          }}
        >
          Log winner
        </button>
        <button
          type="button"
          className={glass.actionButton}
          style={{ flex: "0 0 auto", height: 30, fontSize: 13 }}
          onClick={onPass}
        >
          Pass
        </button>
      </Group>
    </Stack>
  );
}

export interface SearchBodyProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchResults: SearchResult[];
  activePositions: Position[];
  draftValueByFpid: Map<number, { dollarValue: number }>;
  onNominate: (fpid: number) => void;
  // Escape hatch for a real player the app has no data for (too recent a
  // signing/trade, or outside the relevant-players cutoff) - search comes up
  // empty even though the player is real. Lets the host type any name, pick
  // a position, and nominate it directly - see DraftTopBar.tsx's
  // onAddCustomPlayer and convex/draft/customPlayers.ts.
  onAddCustomPlayer: (name: string, position: Position) => void;
  onSelectPlayer: (fpid: number) => void;
  // Bigger inputs/rows for MobileNomination's popover, where a finger (not
  // a precise mouse pointer) is doing the tapping - off by default for the
  // desktop NominationPanel card, which has more room and doesn't need it.
  touchFriendly?: boolean;
}

export function SearchBody({
  search,
  onSearchChange,
  searchResults,
  activePositions,
  draftValueByFpid,
  onNominate,
  onAddCustomPlayer,
  onSelectPlayer,
  touchFriendly = false,
}: SearchBodyProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [addPosition, setAddPosition] = useState<Position | null>(null);
  const blurInput = () => inputRef.current?.blur();

  useEffect(() => {
    setAddPosition(null);
  }, [search]);

  return (
    <Stack gap={touchFriendly ? 10 : 8}>
      <GlassSearch
        inputRef={inputRef}
        value={search}
        onChange={onSearchChange}
        placeholder="Search a player to nominate"
        label="Search a player to nominate"
      />
      {/* Glass player cards - tap one to nominate him (undo is one tap on
          the sheet), long-press for his detail card. */}
      {searchResults.length > 0 && (
        <Stack gap={CARD_GAP} mah={touchFriendly ? 360 : 260} style={{ overflowY: "auto" }}>
          {searchResults.map((row) => {
            const dollarValue = draftValueByFpid.get(row.fpid)?.dollarValue;
            return (
              <GlassDraftPlayerRow
                key={row.fpid}
                data={{
                  fpid: row.fpid,
                  rank: undefined,
                  name: row.name,
                  position: row.position,
                  positionRank: undefined,
                  team: row.team,
                  tierLabel: undefined,
                  isRookie: false,
                  injury: undefined,
                  tag: row.tag,
                  valueGap: row.valueGap,
                  consistency: row.consistency,
                  keeperLabel: undefined,
                  value: dollarValue !== undefined ? `$${Math.round(dollarValue)}` : "",
                  versus: { label: "Tap to nominate", diff: 0 },
                }}
                stats={() => [
                  {
                    label: "Value",
                    items: [
                      {
                        label: "Est.",
                        value: dollarValue !== undefined ? `$${Math.round(dollarValue)}` : "—",
                      },
                    ],
                  },
                ]}
                actions={[
                  ...(row.onCycleTag
                    ? [
                        {
                          key: "tag",
                          label:
                            row.tag === "target" ? "Target" : row.tag === "avoid" ? "Avoid" : "Tag",
                          icon: row.tag === "avoid" ? CircleSlash : Crosshair,
                          color: row.tag === "avoid" ? "red" : "green",
                          tinted: !!row.tag,
                          keepOpen: true,
                          onClick: row.onCycleTag,
                        },
                      ]
                    : []),
                  {
                    key: "detail",
                    label: "Details",
                    color: "gray",
                    onClick: () => onSelectPlayer(row.fpid),
                  },
                  {
                    key: "nominate",
                    label: "Nominate",
                    color: "saddlebrown",
                    tinted: true,
                    onClick: () => {
                      blurInput();
                      onNominate(row.fpid);
                    },
                  },
                ]}
                onSelect={(fpid) => {
                  blurInput();
                  onNominate(fpid);
                }}
              />
            );
          })}
        </Stack>
      )}
      {/* Escape hatch for a real player search can't find (see
          onAddCustomPlayer's own comment) - only once there's an actual
          query to seed the name from, same threshold DraftTopBar uses to
          run the search itself. */}
      {search.trim().length >= 2 && (
        <Group gap={6} wrap="nowrap" align="center">
          <Text size={touchFriendly ? "sm" : "xs"} c="dimmed" style={{ whiteSpace: "nowrap" }}>
            Can&apos;t find them?
          </Text>
          <Select
            size={touchFriendly ? "sm" : "xs"}
            placeholder="Position"
            data={activePositions.map((position) => ({ value: position, label: position }))}
            value={addPosition}
            onChange={(value) => setAddPosition(value as Position | null)}
            w={90}
            allowDeselect={false}
          />
          <button
            type="button"
            className={glass.actionButton}
            style={{ height: touchFriendly ? 36 : 30, fontSize: touchFriendly ? 14 : 12 }}
            disabled={!addPosition}
            onClick={() => {
              if (!addPosition) return;
              blurInput();
              onAddCustomPlayer(search.trim(), addPosition);
              setAddPosition(null);
            }}
          >
            Add &amp; nominate
          </button>
        </Group>
      )}
    </Stack>
  );
}
