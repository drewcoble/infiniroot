import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { GenericId as Id } from "convex/values";
import { Card, Group, Kbd, Stack, Table, Text, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownUp } from "lucide-react";
import { GlassPositionFilter } from "@shared/glass/GlassPositionFilter";
import { GlassSearch } from "@shared/glass/GlassSearch";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { injuryColor } from "@shared/injuryColor";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import { SortArrow, type SortDir } from "@shared/SortArrow";
import type { AuctionBoardRow } from "@shared-core/useAuctionBoardState";
import type { BidBoardRow } from "@shared-core/useBidsBoard";
import {
  boardKey,
  FIRST_DIR,
  formatCloseShort,
  sortBoardRows,
  type BoardRow,
  type SortKey,
} from "../../lib/playersBoard";
import type { MyBidRow } from "@shared-core/useMyBids";
import type { WaiverPlayerRow } from "@shared-core/useWaiverEligiblePlayers";
import type { CycleType } from "@shared-core/CycleType";
import { BidModal, type BidModalTarget } from "../BidModal";
import { BidPanel } from "./BidPanel";

// Story 103 (design: story 100, approved Dec 15): the Players tab on a
// desktop-width window. A wide, sortable table of every waiver player in
// place of the phone's card list. Opening a player docks the bid sheet
// beside the table on windows DOCK_QUERY wide and up; narrower desktop
// windows open the same sheet in BidModal, as phones do.
//
// What the table shows is the public board only (price, leader, bid count,
// close time) plus your own status and max on the players you've bid on.
// Never another team's max or drop list.

const DOCK_QUERY = "(min-width: 1440px)";

const POSITIONS: readonly Position[] = ["QB", "RB", "WR", "TE", "K", "DST"];

// Every row is the same two-line height, so the window virtualizer can use
// a fixed size instead of measuring each row.
const ROW_HEIGHT = 56;
const COLUMN_COUNT = 7;

const CYCLE_TYPE_LABEL: Record<CycleType, string | null> = {
  weekly: null,
  daily: "Daily run",
  playerDrop: "Drop window",
  manual: "Commissioner cycle",
};

type Show = "all" | "mine";

export interface PlayersBoardProps {
  seasonId: Id<"seasons">;
  players: WaiverPlayerRow[];
  boardRows: AuctionBoardRow[];
  myBids: MyBidRow[];
  bidsBoard: BidBoardRow[];
  teams: Array<{ teamId: string; name: string }>;
  rookieFpids: Set<number>;
  startingBid: number;
  minIncrement: number;
  antiSnipeMinutes: number;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

function SortHeader({
  label,
  column,
  sort,
  onSort,
  align,
  width,
}: {
  label: string;
  column: SortKey;
  sort: { key: SortKey; dir: SortDir };
  onSort: (key: SortKey) => void;
  align?: "right";
  width: string;
}) {
  const active = sort.key === column;
  return (
    <Table.Th
      w={width}
      ta={align}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <UnstyledButton
        onClick={() => onSort(column)}
        fz="sm"
        fw={600}
        {...(active ? {} : { c: "dimmed" })}
        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
      >
        {label}
        {active ? (
          <SortArrow dir={sort.dir} />
        ) : (
          <ArrowDownUp size={12} aria-hidden style={{ opacity: 0.5 }} />
        )}
      </UnstyledButton>
    </Table.Th>
  );
}

function Dim({ children }: { children: ReactNode }) {
  return (
    <Text span size="sm" c="dimmed">
      {children}
    </Text>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return (
    <Text size="xs" c="dimmed" lh={1.3} truncate>
      {children}
    </Text>
  );
}

const WIN_COLOR = "light-dark(var(--mantine-color-green-7), var(--mantine-color-green-4))";
const OUT_COLOR = "light-dark(var(--mantine-color-red-7), var(--mantine-color-red-4))";

export function PlayersBoard({
  seasonId,
  players,
  boardRows,
  myBids,
  bidsBoard,
  teams,
  rookieFpids,
  startingBid,
  minIncrement,
  antiSnipeMinutes,
}: PlayersBoardProps) {
  const docked = useMediaQuery(DOCK_QUERY, false, { getInitialValueInEffect: false });

  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [positions, setPositions] = useState<Position[]>([...POSITIONS]);
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "rank", dir: "asc" });
  const [target, setTarget] = useState<BidModalTarget | null>(null);
  // The open player's row, by fpid (the panel's header and the row's
  // highlight), and the row keyboard focus is on.
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const pendingFocus = useRef<number | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());

  const rows = useMemo(() => {
    const boardByKey = new Map(boardRows.map((r) => [boardKey(r.cycleId, r.fpid), r]));
    // Your own team's row for each player you've bid on (getBidsBoard
    // compares by teamId, so "winning" is your team's lead, never a
    // same-named team's).
    const mineByKey = new Map(
      bidsBoard.filter((r) => r.myTeamId !== null).map((r) => [boardKey(r.cycleId, r.fpid), r]),
    );
    const myMaxByKey = new Map<string, number>();
    for (const bid of myBids) {
      const key = boardKey(bid.cycleId, bid.fpid);
      if (!myMaxByKey.has(key)) myMaxByKey.set(key, bid.maxBid);
    }
    return players.map((player): BoardRow => {
      const key = player.cycleId ? boardKey(player.cycleId, player.fpid) : null;
      return {
        player,
        board: key ? boardByKey.get(key) : undefined,
        mine: key ? mineByKey.get(key) : undefined,
        myMax: key ? myMaxByKey.get(key) : undefined,
        canBid: !!player.cycleId && teams.length > 0,
      };
    });
  }, [players, boardRows, bidsBoard, myBids, teams.length]);

  const query = search.trim().toLowerCase();
  const visible = useMemo(() => {
    const allPositions = POSITIONS.every((p) => positions.includes(p));
    const filtered = rows.filter(
      (row) =>
        (query ? row.player.name.toLowerCase().includes(query) : true) &&
        (allPositions || positions.includes(row.player.position)) &&
        (show === "all" || row.myMax !== undefined || row.mine !== undefined),
    );
    return sortBoardRows(filtered, sort.key, sort.dir, startingBid);
  }, [rows, query, positions, show, sort, startingBid]);

  // The table's distance from the top of the page, for the window
  // virtualizer. Content above it (alerts, the commissioner's tools) can
  // change height, so it's re-read after every render and only stored
  // when it moved.
  const [scrollMargin, setScrollMargin] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every render, by design (see above)
  useLayoutEffect(() => {
    const el = tbodyRef.current;
    if (!el) return;
    const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
    if (top !== scrollMargin) setScrollMargin(top);
  });

  const virtualizer = useWindowVirtualizer({
    count: visible.length,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    scrollMargin,
  });

  // Keyboard focus follows the arrow keys even onto rows the virtualizer
  // hasn't mounted yet: scroll there first, then focus once it renders.
  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    const button = rowButtons.current.get(index);
    if (button) {
      button.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  });

  const moveFocus = (index: number) => {
    if (visible.length === 0) return;
    const next = Math.max(0, Math.min(visible.length - 1, index));
    setFocusIndex(next);
    virtualizer.scrollToIndex(next, { align: "auto" });
    const button = rowButtons.current.get(next);
    if (button) {
      button.focus({ preventScroll: true });
      pendingFocus.current = null;
    } else {
      pendingFocus.current = next;
    }
  };

  // A filter or sort change can leave the focused index past the end.
  const tabIndexRow = Math.min(focusIndex, Math.max(0, visible.length - 1));

  const open = (row: BoardRow, index: number) => {
    setFocusIndex(index);
    if (!row.canBid) return;
    const mine = row.mine;
    const tieTeamId =
      mine?.myTie && !mine.myTie.leading && mine.myTeamId ? mine.myTeamId : undefined;
    const ownBid = myBids.find(
      (bid) => bid.fpid === row.player.fpid && bid.cycleId === row.player.cycleId,
    );
    const teamId = mine?.myTeamId ?? ownBid?.teamId;
    setSelectedFpid(row.player.fpid);
    setTarget({
      fpid: row.player.fpid,
      name: row.player.name,
      ...(teamId ? { teamId } : {}),
      ...(tieTeamId ? { tieTeamId } : {}),
    });
  };

  const close = () => {
    setTarget(null);
    setSelectedFpid(null);
  };

  // "/" jumps to search from anywhere on the page. Esc closes the docked
  // panel (the pop-up closes itself) and puts focus back on the player's
  // row - unless something inside the panel (an open dropdown) used it.
  const panelOpen = docked && target !== null;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/" && !isTypingTarget(event.target)) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "Escape" && panelOpen) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.getAttribute("aria-expanded") === "true") {
          return;
        }
        event.preventDefault();
        close();
        const index = visible.findIndex((row) => row.player.fpid === selectedFpid);
        if (index >= 0) moveFocus(index);
      }
    };
    // Capture phase, so an open dropdown in the panel is still marked open
    // (aria-expanded) when Esc arrives - its own handler then closes just
    // the dropdown.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  });

  const onRowKeyDown = (event: ReactKeyboardEvent, index: number) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(0);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(visible.length - 1);
    }
  };

  const onSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: FIRST_DIR[key] },
    );

  const selectedRow =
    selectedFpid !== null ? rows.find((row) => row.player.fpid === selectedFpid) : undefined;

  const items = virtualizer.getVirtualItems();
  const padTop = items.length > 0 ? items[0]!.start - scrollMargin : 0;
  const padBottom =
    items.length > 0 ? virtualizer.getTotalSize() - (items[items.length - 1]!.end - scrollMargin) : 0;

  const sheetProps = {
    seasonId,
    onClose: close,
    teams,
    minIncrement,
    antiSnipeMinutes,
  };

  const board = (
    <Stack gap="md" style={{ minWidth: 0 }}>
      <Group gap="md" wrap="nowrap" align="center">
        <div style={{ flex: 1, minWidth: 0 }}>
          <GlassSearch
            inputRef={searchRef}
            placeholder="Search players"
            label="Search players"
            value={search}
            onChange={setSearch}
          />
        </div>
        <div style={{ width: 240, flexShrink: 0 }}>
          <GlassSegmented<Show>
            label="Show"
            value={show}
            onChange={setShow}
            options={[
              { value: "all", label: "All players" },
              { value: "mine", label: "My bids" },
            ]}
          />
        </div>
      </Group>
      <GlassPositionFilter
        positions={POSITIONS}
        selected={positions}
        onChange={setPositions}
        sticky={false}
      />

      {visible.length === 0 ? (
        <Stack gap="xs" py="xl" align="center">
          <Text c="dimmed">
            {players.length === 0
              ? "No players are currently on waivers."
              : show === "mine" && !query
                ? "You haven't bid on anyone yet."
                : "No players match your search."}
          </Text>
        </Stack>
      ) : (
        <Card padding={0}>
          <Table
            highlightOnHover
            verticalSpacing={0}
            horizontalSpacing="md"
            aria-label="Waiver players"
            aria-rowcount={visible.length + 1}
            style={{ tableLayout: "fixed" }}
          >
            <Table.Thead>
              <Table.Tr>
                <SortHeader label="Player" column="player" sort={sort} onSort={onSort} width="31%" />
                <SortHeader label="Rank" column="rank" sort={sort} onSort={onSort} width="9%" />
                <SortHeader label="Price" column="price" sort={sort} onSort={onSort} width="9%" align="right" />
                <SortHeader label="Leader" column="leader" sort={sort} onSort={onSort} width="16%" />
                <SortHeader label="Bids" column="bids" sort={sort} onSort={onSort} width="8%" align="right" />
                <SortHeader label="Closes" column="closes" sort={sort} onSort={onSort} width="14%" />
                <Table.Th w="13%">
                  <Text size="sm" fw={600} c="dimmed">
                    You
                  </Text>
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody ref={tbodyRef}>
              {padTop > 0 && (
                <tr aria-hidden style={{ height: padTop }}>
                  <td colSpan={COLUMN_COUNT} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
              {items.map((item) => {
                const row = visible[item.index];
                if (!row) return null;
                return (
                  <PlayerTableRow
                    key={row.player.fpid}
                    row={row}
                    index={item.index}
                    isRookie={rookieFpids.has(row.player.fpid)}
                    singleTeam={teams.length === 1}
                    startingBid={startingBid}
                    selected={row.player.fpid === selectedFpid && target !== null}
                    tabbable={item.index === tabIndexRow}
                    buttonRef={(el) => {
                      if (el) rowButtons.current.set(item.index, el);
                      else rowButtons.current.delete(item.index);
                    }}
                    onOpen={() => open(row, item.index)}
                    onKeyDown={(event) => onRowKeyDown(event, item.index)}
                  />
                );
              })}
              {padBottom > 0 && (
                <tr aria-hidden style={{ height: padBottom }}>
                  <td colSpan={COLUMN_COUNT} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
            </Table.Tbody>
          </Table>
        </Card>
      )}

      {visible.length > 0 && (
        <Group gap={6} wrap="wrap">
          <Text size="xs" c="dimmed">
            {visible.length === rows.length
              ? `${rows.length} waiver ${rows.length === 1 ? "player" : "players"}.`
              : `Showing ${visible.length} of ${rows.length} waiver players.`}
          </Text>
          <Kbd size="xs">/</Kbd>
          <Text size="xs" c="dimmed">
            searches,
          </Text>
          <Kbd size="xs">↑</Kbd>
          <Kbd size="xs">↓</Kbd>
          <Text size="xs" c="dimmed">
            move through players,
          </Text>
          <Kbd size="xs">Enter</Kbd>
          <Text size="xs" c="dimmed">
            {docked ? "opens one," : "opens one."}
          </Text>
          {docked && (
            <>
              <Kbd size="xs">Esc</Kbd>
              <Text size="xs" c="dimmed">
                closes the panel.
              </Text>
            </>
          )}
        </Group>
      )}
    </Stack>
  );

  if (!docked) {
    return (
      <>
        {board}
        <BidModal {...sheetProps} target={target} />
      </>
    );
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: panelOpen ? "minmax(0, 1fr) 400px" : "minmax(0, 1fr)",
        gap: 24,
        alignItems: "start",
      }}
    >
      {board}
      {panelOpen && target && (
        <BidPanel
          {...sheetProps}
          target={target}
          player={{
            name: target.name,
            position: selectedRow?.player.position ?? "QB",
            positionRank: selectedRow?.player.positionRank ?? 0,
            team: selectedRow?.player.team ?? null,
            isRookie: rookieFpids.has(target.fpid),
            injury: selectedRow?.player.injury,
          }}
        />
      )}
    </div>
  );
}

function PlayerTableRow({
  row,
  index,
  isRookie,
  singleTeam,
  startingBid,
  selected,
  tabbable,
  buttonRef,
  onOpen,
  onKeyDown,
}: {
  row: BoardRow;
  index: number;
  isRookie: boolean;
  singleTeam: boolean;
  startingBid: number;
  selected: boolean;
  tabbable: boolean;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onOpen: () => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
}) {
  const { player, board, mine, myMax } = row;
  const category = mine?.category;
  const tie = mine?.myTie ?? null;
  const cycleLabel = CYCLE_TYPE_LABEL[player.cycleType];

  let leader: ReactNode = <Dim>No bids</Dim>;
  if (board?.leadingTeamName) {
    leader =
      category === "winning" ? (
        <Text span size="sm" fw={650} style={{ color: WIN_COLOR }}>
          {singleTeam ? "You" : board.leadingTeamName}
        </Text>
      ) : (
        <Text span size="sm" truncate>
          {board.leadingTeamName}
        </Text>
      );
  }

  let you: ReactNode = <Dim>—</Dim>;
  if (category === "winning") {
    you = (
      <Text span size="sm" fw={600} style={{ color: WIN_COLOR }}>
        Winning
      </Text>
    );
  } else if (tie && !tie.leading) {
    you = (
      <Text span size="sm" fw={600} style={{ color: OUT_COLOR }}>
        Tied, not winning
      </Text>
    );
  } else if (category === "outbid") {
    you = (
      <Text span size="sm" fw={600} style={{ color: OUT_COLOR }}>
        Outbid
      </Text>
    );
  }

  const label = [player.name, player.team, `${player.position}${player.positionRank || ""}`]
    .filter(Boolean)
    .join(", ");

  return (
    <Table.Tr
      aria-rowindex={index + 2}
      onClick={row.canBid ? onOpen : undefined}
      style={{
        height: ROW_HEIGHT,
        cursor: row.canBid ? "pointer" : "default",
        ...(selected
          ? { background: "light-dark(var(--mantine-color-gray-1), rgb(255 255 255 / 0.07))" }
          : {}),
      }}
    >
      <Table.Td>
        <UnstyledButton
          ref={buttonRef}
          tabIndex={tabbable ? 0 : -1}
          aria-label={label}
          aria-current={selected ? "true" : undefined}
          aria-disabled={!row.canBid || undefined}
          aria-description={row.canBid ? "Bid" : "Not open for bids right now"}
          onClick={(event) => {
            // The row's own click handler opens it too.
            event.stopPropagation();
            onOpen();
          }}
          onKeyDown={onKeyDown}
          style={{ display: "block", width: "100%", minWidth: 0, borderRadius: 6 }}
        >
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} truncate>
              {player.name}
            </Text>
            <span
              className={`${glass.pill} ${glass.nameBadge}`}
              style={pillStyle(positionColorOrDefault(player.position))}
            >
              {player.position}
            </span>
            {isRookie && (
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
          </Group>
          <Sub>{player.team ?? "No NFL team"}</Sub>
        </UnstyledButton>
      </Table.Td>
      <Table.Td style={{ fontVariantNumeric: "tabular-nums" }}>
        {player.positionRank > 0 ? `${player.position}${player.positionRank}` : <Dim>—</Dim>}
      </Table.Td>
      <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
        {board ? (
          <Text span size="sm" fw={600}>
            ${board.currentPrice}
          </Text>
        ) : (
          <Dim>${startingBid}</Dim>
        )}
      </Table.Td>
      <Table.Td>
        {leader}
        {board?.onWaiver && <Sub>On waiver</Sub>}
      </Table.Td>
      <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
        {board?.bidCount ?? 0}
      </Table.Td>
      <Table.Td>
        {player.closesAt !== undefined ? (
          <Text span size="sm">
            {formatCloseShort(player.closesAt)}
          </Text>
        ) : (
          <Dim>Not open</Dim>
        )}
        {cycleLabel && <Sub>{cycleLabel}</Sub>}
      </Table.Td>
      <Table.Td>
        {you}
        {myMax !== undefined && <Sub>Max ${myMax}</Sub>}
      </Table.Td>
    </Table.Tr>
  );
}
