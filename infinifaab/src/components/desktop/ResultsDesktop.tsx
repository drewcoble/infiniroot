import { useState, type ReactNode } from "react";
import { Card, Group, Select, Stack, Table, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";
import type { AuctionRunReport } from "@shared-core/useAuctionRunReports";
import { formatRunDate, plural, resultWinner, runLabel, sortResults } from "../../lib/auctionRuns";
import { SIDE_COLUMN_WIDTH, useSideColumn } from "../../lib/desktop";
import { MyRunResultsCard } from "../bidding/RunResults";

const WIN_COLOR = "light-dark(var(--mantine-color-green-7), var(--mantine-color-green-4))";

export interface ResultsRun {
  cycleId: string;
  closesAt: number;
  rows: AuctionResultRow[];
}

// Story 104 (design: story 100): the Results tab on a desktop-width
// window. One closed run at a time, picked from a list (newest first): a
// table of every player in it, with your own run and the waiver order
// beside it. Prices are what each winner pays; only your own max shows
// (in "Your results"), never another team's. The commissioner's tools for
// the run (move checks, corrections, warnings) come in as `extras`.
export function ResultsDesktop({
  runs,
  reportByCycle,
  extras,
}: {
  runs: ResultsRun[];
  reportByCycle: Map<string, AuctionRunReport>;
  extras: (run: ResultsRun) => ReactNode;
}) {
  const side = useSideColumn();
  const [picked, setPicked] = useState<string | null>(null);
  const run = runs.find((r) => r.cycleId === picked) ?? runs[0];
  if (!run) return null;
  const report = reportByCycle.get(run.cycleId);

  const runName = (r: ResultsRun) =>
    `${runLabel(r.rows[0]?.cycleType ?? "weekly")} · closed ${formatRunDate(r.closesAt)}`;

  const sideCards = (
    <Stack gap="md">
      <MyRunResultsCard rows={run.rows} />
      {report?.waiverOrderAfter && report.waiverOrderAfter.length > 0 && (
        <Card padding="md">
          <Stack gap={6}>
            <span className={glass.sectionLabel}>Waiver order after this run</span>
            {report.waiverOrderAfter.map((team, index) => (
              <Group key={team} gap="xs" wrap="nowrap">
                <Text
                  size="sm"
                  c="dimmed"
                  w={20}
                  ta="right"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {index + 1}
                </Text>
                <Text size="sm" truncate>
                  {team}
                </Text>
              </Group>
            ))}
            <Text size="xs" c="dimmed">
              Only a win on waiver moves the order.
            </Text>
          </Stack>
        </Card>
      )}
    </Stack>
  );

  const table = (
    <Card padding={0}>
      <Table
        verticalSpacing="xs"
        horizontalSpacing="md"
        aria-label={`Results: ${runName(run)}`}
        style={{ tableLayout: "fixed" }}
      >
        <Table.Thead>
          <Table.Tr>
            {[
              ["Player", "32%"],
              ["Winner", "28%"],
              ["Price", "10%"],
              ["Dropped", "20%"],
              ["Bids", "10%"],
            ].map(([label, w]) => (
              <Table.Th
                key={label}
                w={w}
                ta={label === "Price" || label === "Bids" ? "right" : undefined}
              >
                <Text size="sm" fw={600} c="dimmed">
                  {label}
                </Text>
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {sortResults(run.rows).map((row) => (
            <ResultTableRow key={`${run.cycleId}:${row.fpid}`} row={row} />
          ))}
        </Table.Tbody>
      </Table>
    </Card>
  );

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end" gap="md">
        <Select
          label="Run"
          w={300}
          allowDeselect={false}
          value={run.cycleId}
          onChange={setPicked}
          data={runs.map((r) => ({ value: r.cycleId, label: runName(r) }))}
        />
        <Text size="sm" c="dimmed">
          {plural(run.rows.length, "player", "players")} ·{" "}
          {plural(
            run.rows.filter((row) => row.winnerTeamName !== null).length,
            "winner",
            "winners",
          )}
        </Text>
      </Group>
      {side ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `minmax(0, 1fr) ${SIDE_COLUMN_WIDTH}px`,
            gap: 24,
            alignItems: "start",
          }}
        >
          <Stack gap="md" style={{ minWidth: 0 }}>
            {table}
            {extras(run)}
          </Stack>
          {sideCards}
        </div>
      ) : (
        <Stack gap="md">
          {sideCards}
          {table}
          {extras(run)}
        </Stack>
      )}
      <Text size="xs" c="dimmed">
        Prices are what each winner pays. Max bids stay private, even after the run closes.
      </Text>
    </Stack>
  );
}

function ResultTableRow({ row }: { row: AuctionResultRow }) {
  const { winner, note } = resultWinner(row);
  const won = row.mine?.outcome === "won";
  const position = row.position as Position | null;
  const dropped = row.usedOpenSpot ? "Empty spot" : row.dropPlayerName;
  return (
    <Table.Tr>
      <Table.Td>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="sm" fw={600} truncate>
            {row.playerName ?? `Player #${row.fpid}`}
          </Text>
          {position && (
            <span
              className={`${glass.pill} ${glass.nameBadge}`}
              style={pillStyle(positionColorOrDefault(position))}
            >
              {position}
            </span>
          )}
        </Group>
      </Table.Td>
      <Table.Td>
        {winner ? (
          <Text
            size="sm"
            truncate
            fw={won ? 650 : undefined}
            {...(won ? { style: { color: WIN_COLOR } } : {})}
          >
            {won ? "You" : winner}
          </Text>
        ) : (
          <Text size="sm" c="dimmed">
            No winner
          </Text>
        )}
        {note && (
          <Text size="xs" c="dimmed" truncate>
            {note}
          </Text>
        )}
      </Table.Td>
      <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
        {winner && row.price !== null ? (
          <Text span size="sm" fw={600}>
            ${row.price}
          </Text>
        ) : (
          <Text span size="sm" c="dimmed">
            —
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Text size="sm" truncate {...(dropped ? {} : { c: "dimmed" })}>
          {dropped ?? "—"}
        </Text>
      </Table.Td>
      <Table.Td ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
        <Text span size="sm">
          {row.bidCount}
        </Text>
      </Table.Td>
    </Table.Tr>
  );
}
