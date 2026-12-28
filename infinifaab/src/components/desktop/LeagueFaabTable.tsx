import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Button, Card, Group, Progress, Stack, Table, Text, UnstyledButton } from "@mantine/core";
import { ArrowDownUp } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { SortArrow, type SortDir } from "@shared/SortArrow";
import type { AuctionDashboardRow } from "@shared-core/useAuctionDashboard";
import { useMyDropList } from "@shared-core/useBidSheet";
import { useBidsBoard } from "@shared-core/useBidsBoard";
import { formatCloseTime, plural } from "../../lib/auctionRuns";
import { SIDE_COLUMN_WIDTH, useSideColumn } from "../../lib/desktop";
import { nextClose } from "../../lib/myBids";
import { sortLeagueFaab, type LeagueFaabSortKey } from "../../lib/leagueFaab";

// Story 104 (design: story 100): the Dashboard on a desktop-width window.
// Every team's FAAB in one sortable table: FAAB left, spent, how many
// players it's winning right now, and its waiver spot. None of it moves
// with a bid's max: FAAB left is the ledger's number (never less a team's
// winning maxes) and the winning count is public on every board already.
// Max bids and drop lists stay private.

const FIRST_DIR: Record<LeagueFaabSortKey, SortDir> = {
  team: "asc",
  remaining: "desc",
  spent: "desc",
  winning: "desc",
  waiver: "asc",
};

export function LeagueFaabTable({
  seasonId,
  rows,
}: {
  seasonId: Id<"seasons">;
  rows: AuctionDashboardRow[];
}) {
  const side = useSideColumn();
  const [sort, setSort] = useState<{ key: LeagueFaabSortKey; dir: SortDir }>({
    key: "remaining",
    dir: "desc",
  });
  // Your own team(s) - never the commissioner's "Bidding as" teams.
  const myTeams = useMyDropList(seasonId);
  const mine = new Set((myTeams ?? []).map((team) => team.teamId));
  const top = Math.max(1, ...rows.map((row) => row.faabRemaining));
  const sorted = sortLeagueFaab(rows, sort.key, sort.dir);

  const onSort = (key: LeagueFaabSortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: FIRST_DIR[key] },
    );

  const header = (label: string, key: LeagueFaabSortKey, w: string, right?: boolean) => {
    const active = sort.key === key;
    return (
      <Table.Th
        w={w}
        ta={right ? "right" : undefined}
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      >
        <UnstyledButton
          onClick={() => onSort(key)}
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
  };

  const table = (
    <Stack gap={8} style={{ minWidth: 0 }}>
      <span className={glass.sectionLabel}>
        League FAAB · {plural(rows.length, "team", "teams")}
      </span>
      <Card padding={0}>
        <Table
          verticalSpacing="xs"
          horizontalSpacing="md"
          aria-label="League FAAB"
          style={{ tableLayout: "fixed" }}
        >
          <Table.Thead>
            <Table.Tr>
              {header("Team", "team", "34%")}
              {header("FAAB left", "remaining", "26%")}
              {header("Spent", "spent", "13%", true)}
              {header("Winning", "winning", "14%", true)}
              {header("Waiver", "waiver", "13%", true)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {sorted.map((row) => {
              const isMine = mine.has(row.teamId);
              return (
                <Table.Tr
                  key={row.teamId}
                  {...(isMine
                    ? {
                        style: {
                          background:
                            "light-dark(var(--mantine-color-gray-1), rgb(255 255 255 / 0.05))",
                        },
                      }
                    : {})}
                >
                  <Table.Td>
                    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                      <Text size="sm" fw={isMine ? 700 : 600} truncate>
                        {row.teamName}
                      </Text>
                      {isMine && (
                        <span className={glass.pill} style={pillStyle("blue")}>
                          You
                        </span>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    <Group gap="sm" wrap="nowrap">
                      <Text
                        size="sm"
                        fw={600}
                        w={44}
                        style={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        ${row.faabRemaining}
                      </Text>
                      <Progress
                        value={(Math.max(0, row.faabRemaining) / top) * 100}
                        size="sm"
                        color="green"
                        style={{ flex: 1 }}
                        aria-hidden
                      />
                    </Group>
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text span size="sm">
                      ${row.faabSpent}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {row.activeWinningBids > 0 ? (
                      <span className={glass.pill} style={pillStyle("green")}>
                        {row.activeWinningBids}
                      </span>
                    ) : (
                      <Text span size="sm" c="dimmed">
                        0
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Text span size="sm" {...(row.waiverPosition === null ? { c: "dimmed" } : {})}>
                      {row.waiverPosition === null ? "—" : `#${row.waiverPosition}`}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Card>
      <Text size="xs" c="dimmed">
        Winning counts how many players each team leads right now. Max bids and drop lists stay
        private.
      </Text>
    </Stack>
  );

  if (!side) {
    return (
      <Stack gap="md">
        {table}
        <ThisWeekCard seasonId={seasonId} />
      </Stack>
    );
  }
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `minmax(0, 1fr) ${SIDE_COLUMN_WIDTH}px`,
        gap: 24,
        alignItems: "start",
      }}
    >
      {table}
      <ThisWeekCard seasonId={seasonId} />
    </div>
  );
}

// The open runs at a glance: when the next one closes and how many
// players have bids - the same public numbers the Players board shows.
function ThisWeekCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const navigate = useNavigate();
  const rows = useBidsBoard(seasonId);
  if (rows === undefined) return null;
  const closesAt = nextClose(rows);
  const players = new Set(rows.map((row) => `${row.cycleId}:${row.fpid}`)).size;
  return (
    <Card padding="md">
      <Stack gap="xs">
        <span className={glass.sectionLabel}>Bidding now</span>
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Next close
          </Text>
          <Text size="sm" fw={600} ta="right">
            {closesAt === null ? "No open bids" : formatCloseTime(closesAt)}
          </Text>
        </Group>
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Players with bids
          </Text>
          <Text size="sm" fw={600}>
            {players}
          </Text>
        </Group>
        <Button
          variant="light"
          size="xs"
          mt={4}
          onClick={() =>
            void navigate({ to: "/league/$leagueId/players", params: { leagueId: seasonId } })
          }
        >
          Go to Players
        </Button>
      </Stack>
    </Card>
  );
}
