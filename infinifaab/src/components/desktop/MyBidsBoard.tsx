import { useEffect, type ReactNode } from "react";
import type { GenericId as Id } from "convex/values";
import { Button, Card, Group, Stack, Table, Text, UnstyledButton } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault } from "@shared/positionColors";
import { formatCountdown } from "@shared-core/countdown";
import type { MyDropList } from "@shared-core/useBidSheet";
import type { BidBoardRow } from "@shared-core/useBidsBoard";
import { BidModal, type BidModalTarget } from "../BidModal";
import { closingSoon, formatCloseTime, groupByRun, plural, runLabel } from "../../lib/auctionRuns";
import { DOCKED_PANEL_WIDTH, useDocked } from "../../lib/desktop";
import {
  bidDrops,
  dropsByBid,
  plannedDropLabel,
  splitMyBids,
  type NeedReason,
  type NeedYouRow,
} from "../../lib/myBids";
import { formatCloseShort } from "../../lib/playersBoard";
import highlight from "../cards/auctionHighlight.module.css";
import { BidPanel } from "./BidPanel";

const WIN_COLOR = "light-dark(var(--mantine-color-green-7), var(--mantine-color-green-4))";
const OUT_COLOR = "light-dark(var(--mantine-color-red-7), var(--mantine-color-red-4))";
const WARN_COLOR = "light-dark(var(--mantine-color-yellow-8), var(--mantine-color-yellow-4))";

// Story 104 (design: story 100): the Bids tab on a desktop-width window.
// For each open run, your bids in two tables: "Need you" (an invalid bid,
// a tie you're not winning, or an outbid) and "Winning" (with what each
// would drop if bidding closed now). Selecting a bid opens the same bid
// sheet the Players board does: docked beside the tables on wide windows,
// a pop-up otherwise. Everyone else's bids are on the Players board.
//
// Only your own teams' bids and maxes - never another team's.
export interface MyBidsBoardProps {
  seasonId: Id<"seasons">;
  rows: BidBoardRow[];
  dropLists: MyDropList[];
  teams: Array<{ teamId: string; name: string }>;
  rookieFpids: Set<number>;
  minIncrement: number;
  antiSnipeMinutes: number;
  target: BidModalTarget | null;
  onOpen: ((row: BidBoardRow) => void) | undefined;
  onClose: () => void;
  // Shown in place of the tables when you have no open bids.
  empty: ReactNode;
}

export function MyBidsBoard({
  seasonId,
  rows,
  dropLists,
  teams,
  rookieFpids,
  minIncrement,
  antiSnipeMinutes,
  target,
  onOpen,
  onClose,
  empty,
}: MyBidsBoardProps) {
  const docked = useDocked();
  const mine = rows.filter((row) => row.myTeamId !== null);
  const drops = dropsByBid(dropLists);
  const rosterNameByTeam = new Map(
    dropLists.map((team) => [team.teamId, new Map(team.roster.map((p) => [p.fpid, p.name]))]),
  );
  const multiTeam = dropLists.length > 1;
  const runs = groupByRun(mine);
  const panelOpen = docked && target !== null;

  // Esc closes the docked panel, unless a dropdown inside it is open.
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.getAttribute("aria-expanded") === "true") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [panelOpen, onClose]);

  const isSelected = (row: BidBoardRow) =>
    target !== null &&
    target.fpid === row.fpid &&
    (!target.teamId || target.teamId === row.myTeamId);

  const tables =
    runs.length === 0 ? (
      empty
    ) : (
      <Stack gap="xl" style={{ minWidth: 0 }}>
        {runs.map((run) => {
          const split = splitMyBids(run.rows, drops);
          return (
            <Stack key={run.cycleId} gap="md">
              <RunBar
                label={runLabel(run.cycleType)}
                closesAt={run.closesAt}
                counts={split.counts}
              />
              {split.needYou.length > 0 && (
                <NeedYouTable
                  rows={split.needYou}
                  multiTeam={multiTeam}
                  rookieFpids={rookieFpids}
                  isSelected={isSelected}
                  onOpen={onOpen}
                />
              )}
              {split.winning.length > 0 && (
                <WinningTable
                  rows={split.winning}
                  committed={split.committed}
                  invalidCount={split.counts.invalid}
                  multiTeam={multiTeam}
                  rookieFpids={rookieFpids}
                  dropFor={(row) => {
                    const names = row.myTeamId ? rosterNameByTeam.get(row.myTeamId) : undefined;
                    return plannedDropLabel(bidDrops(drops, row)?.plannedDrop, names ?? new Map());
                  }}
                  isSelected={isSelected}
                  onOpen={onOpen}
                />
              )}
            </Stack>
          );
        })}
        <Text size="xs" c="dimmed">
          Select a bid to raise it or change its drop list. Max bids and drop lists stay private.
        </Text>
      </Stack>
    );

  const sheetProps = { seasonId, onClose, teams, minIncrement, antiSnipeMinutes };

  if (!docked) {
    return (
      <>
        {tables}
        <BidModal {...sheetProps} target={target} />
      </>
    );
  }

  const selected = target ? rows.find((row) => isSelected(row)) : undefined;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: panelOpen
          ? `minmax(0, 1fr) ${DOCKED_PANEL_WIDTH}px`
          : "minmax(0, 1fr)",
        gap: 24,
        alignItems: "start",
      }}
    >
      {tables}
      {panelOpen && target && (
        <BidPanel
          {...sheetProps}
          target={target}
          player={{
            name: target.name,
            position: selected?.position ?? "QB",
            positionRank: selected?.positionRank ?? 0,
            team: selected?.team ?? null,
            isRookie: rookieFpids.has(target.fpid),
            injury: selected?.injury,
          }}
        />
      )}
    </div>
  );
}

function RunBar({
  label,
  closesAt,
  counts,
}: {
  label: string;
  closesAt: number;
  counts: { winning: number; outbid: number; tied: number; invalid: number };
}) {
  return (
    <Card padding="md">
      <Group justify="space-between" align="center" gap="sm">
        <Stack gap={2}>
          <Text fw={700}>Your bids · {label.toLowerCase()}</Text>
          <Text
            size="xs"
            {...(closingSoon(closesAt) ? { className: highlight.warnText ?? "" } : { c: "dimmed" })}
          >
            Closes {formatCloseTime(closesAt)} · in {formatCountdown(closesAt)}
          </Text>
        </Stack>
        <Group gap={6}>
          {counts.winning - counts.invalid > 0 && (
            <span className={glass.pill} style={pillStyle("green")}>
              {counts.winning - counts.invalid} winning
            </span>
          )}
          {counts.invalid > 0 && (
            <span className={glass.pill} style={pillStyle("red")}>
              {counts.invalid} invalid
            </span>
          )}
          {counts.outbid > 0 && (
            <span className={glass.pill} style={pillStyle("red")}>
              {counts.outbid} outbid
            </span>
          )}
          {counts.tied > 0 && (
            <span className={glass.pill} style={pillStyle("yellow")}>
              {counts.tied} tied
            </span>
          )}
        </Group>
      </Group>
    </Card>
  );
}

function SectionTitle({ title, color }: { title: string; color: string }) {
  return (
    <span className={glass.sectionLabel} style={{ color }}>
      {title}
    </span>
  );
}

// Column widths for both tables (story 427). The number, close and button
// columns get fixed widths just wide enough for their header and values on
// one line ("Your max", "Wed 10:30 PM", "Bid again", in Barlow plus 32px of
// cell padding), so they don't wrap beside the docked bid panel (about
// 680px of table at 1440px wide) or next to the rail at 992px (about
// 656px). Leader and Drop take a small share and truncate; the player
// column takes the rest, about 165-190px at those widths.
const COL = { price: 72, max: 92, closes: 120 } as const;

function Th({
  children,
  w,
  right,
  wrap,
}: {
  children?: ReactNode;
  w?: string | number;
  right?: boolean;
  // Only a long header that can't fit at every width may wrap.
  wrap?: boolean;
}) {
  return (
    <Table.Th w={w} ta={right ? "right" : undefined}>
      <Text size="sm" fw={600} c="dimmed" {...(wrap ? {} : { style: { whiteSpace: "nowrap" } })}>
        {children}
      </Text>
    </Table.Th>
  );
}

function Sub({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <Text size="xs" lh={1.3} truncate {...(color ? { style: { color } } : { c: "dimmed" })}>
      {children}
    </Text>
  );
}

function PlayerCell({
  row,
  isRookie,
  multiTeam,
  sub,
  subColor,
}: {
  row: BidBoardRow;
  isRookie: boolean;
  multiTeam: boolean;
  sub?: string;
  subColor?: string;
}) {
  const line =
    sub ??
    [row.team ?? "No NFL team", multiTeam ? row.myTeamName : null].filter(Boolean).join(" · ");
  return (
    <>
      <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
        <Text size="sm" fw={600} truncate>
          {row.name}
        </Text>
        <span
          className={`${glass.pill} ${glass.nameBadge}`}
          style={pillStyle(positionColorOrDefault(row.position))}
        >
          {row.position}
        </span>
        {isRookie && (
          <span className={`${glass.pill} ${glass.nameBadge}`} style={pillStyle("grape")}>
            R
          </span>
        )}
        {row.injury && (
          <span
            className={`${glass.pill} ${glass.nameBadge}`}
            style={pillStyle(injuryColor(row.injury.status))}
            title={row.injury.status}
          >
            {row.injury.statusShort}
          </span>
        )}
      </Group>
      <Sub {...(subColor ? { color: subColor } : {})}>{line}</Sub>
    </>
  );
}

const SELECTED_BG = "light-dark(var(--mantine-color-gray-1), rgb(255 255 255 / 0.07))";

function rowStyle(selected: boolean, clickable: boolean) {
  return {
    cursor: clickable ? "pointer" : "default",
    ...(selected ? { background: SELECTED_BG } : {}),
  };
}

const REASON: Record<NeedReason, { sub: string; action: string; color: string }> = {
  invalid: { sub: "Invalid: one player short on its drop list", action: "Fix", color: WARN_COLOR },
  tied: { sub: "Tied, not winning", action: "Choose", color: WARN_COLOR },
  outbid: { sub: "Outbid", action: "Bid again", color: OUT_COLOR },
};

function NeedYouTable({
  rows,
  multiTeam,
  rookieFpids,
  isSelected,
  onOpen,
}: {
  rows: NeedYouRow[];
  multiTeam: boolean;
  rookieFpids: Set<number>;
  isSelected: (row: BidBoardRow) => boolean;
  onOpen: ((row: BidBoardRow) => void) | undefined;
}) {
  return (
    <Stack gap={8}>
      <SectionTitle title={`Need you · ${rows.length}`} color={OUT_COLOR} />
      <Card padding={0}>
        <Table
          highlightOnHover
          verticalSpacing="xs"
          horizontalSpacing="md"
          aria-label="Bids that need you"
          style={{ tableLayout: "fixed" }}
        >
          <Table.Thead>
            <Table.Tr>
              <Th>Player</Th>
              <Th w={COL.price} right>
                Price
              </Th>
              <Th w={COL.max} right>
                Your max
              </Th>
              <Th w="15%">Leader</Th>
              <Th w={COL.closes}>Closes</Th>
              <Th w={108} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map(({ row, reason }) => {
              const info = REASON[reason];
              const leader =
                reason === "invalid"
                  ? multiTeam
                    ? (row.myTeamName ?? "You")
                    : "You"
                  : (row.leadingTeamName ?? "No one");
              const leaderSub =
                reason === "tied" && row.myTie
                  ? row.myTie.rivalOnWaiver
                    ? "tied, on waiver"
                    : "tied, bid first"
                  : reason === "outbid"
                    ? "leads"
                    : "winning";
              return (
                <Table.Tr
                  key={`${row.cycleId}:${row.fpid}`}
                  onClick={onOpen ? () => onOpen(row) : undefined}
                  style={rowStyle(isSelected(row), !!onOpen)}
                >
                  <Table.Td>
                    <PlayerCell
                      row={row}
                      isRookie={rookieFpids.has(row.fpid)}
                      multiTeam={multiTeam}
                      sub={info.sub}
                      subColor={info.color}
                    />
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text
                      span
                      size="sm"
                      fw={600}
                      style={{ color: reason === "invalid" ? WIN_COLOR : OUT_COLOR }}
                    >
                      ${row.currentPrice}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text span size="sm">
                      ${row.myMaxBid ?? 0}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" truncate>
                      {leader}
                    </Text>
                    <Sub>{leaderSub}</Sub>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" style={{ whiteSpace: "nowrap" }}>
                      {formatCloseShort(row.closesAt)}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    {onOpen && (
                      <Button
                        size="xs"
                        variant="light"
                        color={reason === "outbid" ? "red" : "yellow"}
                        aria-label={`${info.action}: ${row.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpen(row);
                        }}
                      >
                        {info.action}
                      </Button>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Card>
    </Stack>
  );
}

function WinningTable({
  rows,
  committed,
  invalidCount,
  multiTeam,
  rookieFpids,
  dropFor,
  isSelected,
  onOpen,
}: {
  rows: BidBoardRow[];
  // Includes the max of each invalid bid, which stays held until close.
  committed: number;
  invalidCount: number;
  multiTeam: boolean;
  rookieFpids: Set<number>;
  dropFor: (row: BidBoardRow) => { text: string; fails: boolean };
  isSelected: (row: BidBoardRow) => boolean;
  onOpen: ((row: BidBoardRow) => void) | undefined;
}) {
  return (
    <Stack gap={8}>
      <SectionTitle title={`Winning · ${rows.length}`} color={WIN_COLOR} />
      <Card padding={0}>
        <Table
          highlightOnHover
          verticalSpacing="xs"
          horizontalSpacing="md"
          aria-label="Bids you're winning"
          style={{ tableLayout: "fixed" }}
        >
          <Table.Thead>
            <Table.Tr>
              <Th>Player</Th>
              <Th w={COL.price} right>
                Price
              </Th>
              <Th w={COL.max} right>
                Your max
              </Th>
              <Th w="20%" wrap>
                Drop if it closed now
              </Th>
              <Th w={COL.closes}>Closes</Th>
              <Th w={72} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((row) => {
              const drop = dropFor(row);
              return (
                <Table.Tr
                  key={`${row.cycleId}:${row.fpid}`}
                  onClick={onOpen ? () => onOpen(row) : undefined}
                  style={rowStyle(isSelected(row), !!onOpen)}
                >
                  <Table.Td>
                    <PlayerCell
                      row={row}
                      isRookie={rookieFpids.has(row.fpid)}
                      multiTeam={multiTeam}
                    />
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text span size="sm" fw={600} style={{ color: WIN_COLOR }}>
                      ${row.currentPrice}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text span size="sm">
                      ${row.myMaxBid ?? 0}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text
                      size="sm"
                      truncate
                      {...(drop.fails ? { style: { color: OUT_COLOR } } : {})}
                    >
                      {drop.text}
                    </Text>
                    {row.onWaiver && <Sub>On waiver</Sub>}
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" style={{ whiteSpace: "nowrap" }}>
                      {formatCloseShort(row.closesAt)}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    {onOpen && (
                      <UnstyledButton
                        fz="sm"
                        c="dimmed"
                        aria-label={`Edit your ${row.name} bid`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpen(row);
                        }}
                      >
                        Edit
                      </UnstyledButton>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Td colSpan={6}>
                <Group justify="space-between">
                  <Text size="sm" c="dimmed">
                    {invalidCount > 0
                      ? `Committed in this run, with ${plural(invalidCount, "invalid bid", "invalid bids")} still held`
                      : `Committed to ${plural(rows.length, "winning bid", "winning bids")} in this run`}
                  </Text>
                  <Text size="sm" fw={600}>
                    ${committed}
                  </Text>
                </Group>
              </Table.Td>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Card>
    </Stack>
  );
}
