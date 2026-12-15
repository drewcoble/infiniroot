import { useState } from "react";
import { Alert, Button, Card, CloseButton, Divider, Group, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { positionColorOrDefault, type Position } from "@shared/positionColors";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";
import { bidCountLabel, formatCloseTime, plural, runLabel } from "../../lib/auctionRuns";

// Results for one closed run, as shown on the Results tab and in the
// Players tab's "run closed" card (story 102). Only ever the viewer's own
// max - AuctionResultRow.mine is their own team's bid, never another's.

function playerName(row: AuctionResultRow): string {
  return row.playerName ?? `Player #${row.fpid}`;
}

// The roster move a win used: "Dropped nobody (empty slot)", "Drop: X".
function moveLine(row: AuctionResultRow): string | null {
  if (row.usedOpenSpot) return "Dropped nobody (empty slot)";
  if (row.dropPlayerName) return `Drop: ${row.dropPlayerName}`;
  return null;
}

// The same, for the Players tab's short summary: "dropped nobody (empty
// slot)", "drop: X".
function shortMoveLine(row: AuctionResultRow): string | null {
  if (row.usedOpenSpot) return "dropped nobody (empty slot)";
  if (row.dropPlayerName) return `drop: ${row.dropPlayerName}`;
  return null;
}

// What happened to a player someone else got (or no one did), from the
// viewer's side.
function otherOutcome(row: AuctionResultRow): string {
  if (row.winnerTeamName) return `${row.winnerTeamName} won at $${row.price}`;
  if (row.failedTeamName) return "The winning move failed, so the player is back in the next run";
  if (row.voidedTeamName) return "The commissioner voided the win";
  if (row.clearedEarly) return "The player cleared waivers before bidding closed";
  return "No one won";
}

interface ResultLine {
  title: string;
  status: string;
  tone: "win" | "out";
  details: string[];
}

function resultLine(row: AuctionResultRow): ResultLine | null {
  const mine = row.mine;
  if (!mine) return null;
  const name = playerName(row);
  switch (mine.outcome) {
    case "won":
      return {
        title: name,
        status: `Won $${row.price}`,
        tone: "win",
        details: [
          moveLine(row),
          `Your max was $${mine.maxBid} · ${bidCountLabel(row.bidCount)}`,
        ].filter((line): line is string => line !== null),
      };
    case "failed":
      return {
        title: name,
        status: "Win failed",
        tone: "out",
        details: [
          row.failure === "noDrop"
            ? "Your drop list had no one left for this win when bidding closed, so the move failed."
            : "This move failed when bidding closed.",
          `${name} goes into the next bid cycle. No FAAB was spent.`,
        ],
      };
    case "voided":
      return {
        title: name,
        status: "Win voided",
        tone: "out",
        details: [`The commissioner voided this win. Your max was $${mine.maxBid}.`],
      };
    case "lost":
      return {
        title: name,
        status: "Lost",
        tone: "out",
        details: [`${otherOutcome(row)} · your max was $${mine.maxBid}`],
      };
  }
}

function toneColor(tone: "win" | "out"): string {
  return tone === "win" ? "green" : "red";
}

// "Your results" for one run: your own wins, losses and failed wins first.
export function MyRunResultsCard({ rows }: { rows: AuctionResultRow[] }) {
  const mine = rows.filter((row) => row.mine !== null);
  if (mine.length === 0) return null;
  const teamNames = [...new Set(mine.map((row) => row.mine!.teamName))];
  const anyFailed = mine.some((row) => row.mine!.outcome === "failed" && row.failure === "noDrop");
  return (
    <Stack gap="sm">
      <Card padding="md" radius="md">
        <Stack gap={0}>
          <Group justify="space-between" align="baseline" pb={8}>
            <Text fw={700}>Your results</Text>
            <Text size="xs" c="dimmed">
              {teamNames.join(", ")}
            </Text>
          </Group>
          {mine.map((row) => {
            const line = resultLine(row)!;
            return (
              <Stack key={row.fpid} gap={4} py={10}>
                <Divider mt={-10} mb={6} />
                <Group justify="space-between" gap="xs" wrap="nowrap">
                  <Text fw={650} truncate>
                    {line.title}
                  </Text>
                  <Text fw={600} c={toneColor(line.tone)} style={{ flexShrink: 0 }}>
                    {line.status}
                  </Text>
                </Group>
                {line.details.map((detail) => (
                  <Text key={detail} size="sm" c="dimmed">
                    {detail}
                  </Text>
                ))}
              </Stack>
            );
          })}
        </Stack>
      </Card>
      {anyFailed && (
        <Alert color="yellow" variant="light" title="Next time">
          Keep one more player on your drop list than the bids you&apos;re winning, in case a
          listed player is traded away.
        </Alert>
      )}
    </Stack>
  );
}

function howWonNote(row: AuctionResultRow): string | null {
  if (row.howWon === "tieWaiver") {
    return row.waiverPosition !== null ? `tie, waiver #${row.waiverPosition}` : "tie, waiver";
  }
  if (row.howWon === "tieBidFirst") return "tie, bid first";
  return null;
}

// One line of "All results": price, player, position, then winner and bid
// count (or why there's no winner).
export function ResultRow({ row }: { row: AuctionResultRow }) {
  const detail = row.winnerTeamName
    ? [row.winnerTeamName, howWonNote(row), bidCountLabel(row.bidCount)].filter(Boolean).join(" · ")
    : row.voidedTeamName
      ? `No winner - the commissioner voided ${row.voidedTeamName}'s win`
      : row.failedTeamName
        ? "Move failed · back in the next run"
        : row.clearedEarly
          ? "No winner - cleared waivers before close"
          : `No winner · ${bidCountLabel(row.bidCount)}`;
  const position = row.position as Position | null;
  return (
    <div className={`${glass.card} ${glass.wide} ${glass.playerRow}`}>
      <div className={`${glass.wideName} ${glass.teamCardName}`}>
        <span className={glass.name}>{playerName(row)}</span>
      </div>
      <div className={`${glass.widePoints} ${glass.points}`}>
        {row.winnerTeamName ? `$${row.price}` : ""}
      </div>
      <div className={`${glass.wideDetail} ${glass.teamCardSecondary}`}>
        {position && (
          <span className={glass.pill} style={pillStyle(positionColorOrDefault(position))}>
            {position}
          </span>
        )}
        <Text span inherit truncate>
          {detail}
        </Text>
      </div>
    </div>
  );
}

const DISMISSED_KEY = "infinifaab:dismissedRunCard";
// How long after a run closes the Players tab still shows its card.
const CARD_DAYS = 3;

function dismissedRuns(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

// The Players tab's card after a run you bid in closes: what you won and
// lost, until you dismiss it (or a few days pass).
export function RunClosedCard({
  results,
  onSeeAll,
}: {
  results: AuctionResultRow[];
  onSeeAll: () => void;
}) {
  const [dismissed, setDismissed] = useState<string[]>(dismissedRuns);
  const latest = results[0];
  if (!latest || Date.now() - latest.closesAt > CARD_DAYS * 24 * 60 * 60 * 1000) return null;
  if (dismissed.includes(latest.cycleId)) return null;
  const mine = results.filter((row) => row.cycleId === latest.cycleId && row.mine !== null);
  if (mine.length === 0) return null;
  const wins = mine.filter((row) => row.mine!.outcome === "won");

  const dismiss = () => {
    const next = [...dismissed, latest.cycleId].slice(-20);
    setDismissed(next);
    try {
      window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Private mode: it just comes back next visit.
    }
  };

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="nowrap">
          <span className={glass.sectionLabel}>
            {runLabel(latest.cycleType)} closed {formatCloseTime(latest.closesAt)}
          </span>
          <CloseButton size="sm" aria-label="Dismiss" onClick={dismiss} />
        </Group>
        <Text fw={700} fz="lg">
          {wins.length === 0
            ? "You didn't win any players"
            : `You won ${plural(wins.length, "player", "players")}`}
        </Text>
        <Stack gap={6}>
          {mine.map((row) => {
            const line = resultLine(row)!;
            const summary =
              row.mine!.outcome === "won"
                ? [`$${row.price}`, shortMoveLine(row)].filter(Boolean).join(" · ")
                : row.mine!.outcome === "lost" && row.price !== null && row.winnerTeamName
                  ? `Lost at $${row.price} · your max $${row.mine!.maxBid}`
                  : line.status;
            return (
              <Group key={row.fpid} justify="space-between" gap="xs" wrap="nowrap">
                <Text size="sm" truncate>
                  {line.title}
                </Text>
                <Text
                  size="sm"
                  ta="right"
                  {...(row.mine!.outcome === "won" ? { c: "green" } : {})}
                  style={{ flexShrink: 0 }}
                >
                  {summary}
                </Text>
              </Group>
            );
          })}
        </Stack>
        {wins.length > 0 && (
          <Text size="xs" c="dimmed">
            Your commissioner makes the moves on your league&apos;s platform. Until then the
            players stay on its waivers.
          </Text>
        )}
        <Button variant="light" fullWidth onClick={onSeeAll}>
          See all results
        </Button>
      </Stack>
    </Card>
  );
}
