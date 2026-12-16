import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import { Alert, Anchor, Button, Card, Divider, Group, Loader, Stack, Text } from "@mantine/core";
import { ArrowRight } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { positionColorOrDefault } from "@shared/positionColors";
import { formatCountdown } from "@shared-core/countdown";
import { useAuctionBoardState, type AuctionCycle } from "@shared-core/useAuctionBoardState";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { useMyDropList, type MyDropList } from "@shared-core/useBidSheet";
import { useBidsBoard, type BidBoardRow } from "@shared-core/useBidsBoard";
import { formatCloseTime, runLabel, soonestOpenRun } from "../../lib/auctionRuns";
import { RAIL_WIDTH } from "../../lib/desktop";
import { bidDrops, dropsByBid, plannedDropLabel, splitMyBids } from "../../lib/myBids";
import { formatCloseTime as formatClockTime, weekdayName } from "../../lib/schedule";

const WIN_COLOR = "light-dark(var(--mantine-color-green-7), var(--mantine-color-green-4))";
const OUT_COLOR = "light-dark(var(--mantine-color-red-7), var(--mantine-color-red-4))";

// Story 104 (design: story 100): the FAAB rail on the left of every league
// tab on a desktop-width window. Your own team only - FAAB left, what your
// winning maxes hold, bidding power, the players you're winning and not
// winning (tied or outbid), what a close would drop, and when bidding
// closes next (the soonest open run, whether or not you have a bid in it -
// story 427). getMyDropList and
// getBidsBoard only ever return your own teams' maxes and drop lists; the
// commissioner, who may bid for any team, sees just their own team here.
//
// A player opens its bid on the Bids tab (?player=), the same link an
// outbid alert uses.
export function FaabRail({ seasonId }: { seasonId: Id<"seasons"> }) {
  const teams = useMyDropList(seasonId);
  const rows = useBidsBoard(seasonId);
  const settings = useAuctionSettings(seasonId);
  // The public list of open runs - the same query the Players tab uses.
  const board = useAuctionBoardState(seasonId);

  return (
    <Stack
      component="aside"
      aria-label="Your FAAB"
      gap="md"
      w={RAIL_WIDTH}
      style={{
        position: "sticky",
        top: 16,
        maxHeight: "calc(100vh - 32px)",
        overflowY: "auto",
        // Room for the cards' shadows inside the scroll box.
        padding: 2,
        margin: -2,
      }}
    >
      {teams === undefined || rows === undefined ? (
        <Card padding="md">
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        </Card>
      ) : (
        <>
          {teams.length === 0 && (
            <Card padding="md">
              <Text size="sm" c="dimmed">
                You don&apos;t manage a team in this league, so there&apos;s no FAAB to show.
              </Text>
            </Card>
          )}
          {teams.map((team) => (
            <TeamRail
              key={team.teamId}
              seasonId={seasonId}
              team={team}
              rows={rows.filter((row) => row.myTeamId === team.teamId)}
              showTeamName={teams.length > 1}
            />
          ))}
          {board !== undefined && (
            <NextCloseCard run={soonestOpenRun(board.openCycles)} settings={settings} />
          )}
        </>
      )}
    </Stack>
  );
}

function TeamRail({
  seasonId,
  team,
  rows,
  showTeamName,
}: {
  seasonId: Id<"seasons">;
  team: MyDropList;
  rows: BidBoardRow[];
  showTeamName: boolean;
}) {
  const drops = dropsByBid([team]);
  const { needYou, winning, counts } = splitMyBids(rows, drops);
  const invalid = needYou.filter((n) => n.reason === "invalid").map((n) => n.row);
  // Tied-not-winning and outbid bids: neither is winning right now.
  const notWinning = needYou.filter((n) => n.reason !== "invalid").map((n) => n.row);
  const leading = [...invalid, ...winning];
  const power = Math.max(0, team.faabRemaining - team.winningMaxTotal);
  const rosterName = new Map(team.roster.map((player) => [player.fpid, player.name]));

  return (
    <Stack gap="md">
      {invalid.map((row) => (
        <Alert key={`${row.cycleId}:${row.fpid}`} color="yellow" variant="light" p="sm">
          <Stack gap={6} align="flex-start">
            <Text size="sm" fw={700}>
              Your {row.name} bid is invalid
            </Text>
            <Text size="xs">
              Its drop list is one player short for the bids you&apos;re winning. If it isn&apos;t
              fixed before bidding closes {formatCloseTime(row.closesAt)}, the move fails and{" "}
              {row.name} goes into the next bid cycle. Your ${row.myMaxBid ?? 0} stays held until
              then.
            </Text>
            <PlayerLink seasonId={seasonId} fpid={row.fpid}>
              <Button component="span" size="xs" color="yellow" variant="light">
                Add a drop
              </Button>
            </PlayerLink>
          </Stack>
        </Alert>
      ))}

      <Card padding="md">
        <Stack gap="sm">
          <span className={glass.sectionLabel}>
            {showTeamName ? `${team.teamName} · FAAB` : "Your FAAB"}
          </span>
          <Group gap={6} align="baseline">
            <Text fw={700} fz={28} lh={1}>
              ${team.faabRemaining}
            </Text>
            <Text size="sm" c="dimmed">
              left
            </Text>
          </Group>
          <Group justify="space-between" gap="xs" wrap="nowrap">
            <Text size="sm" c="dimmed">
              Committed to winning bids
            </Text>
            <Text size="sm" fw={600}>
              ${team.winningMaxTotal}
            </Text>
          </Group>
          {team.flaggedMaxTotal > 0 && (
            <Text size="xs" c="dimmed">
              That includes ${team.flaggedMaxTotal} on{" "}
              {counts.invalid === 1 ? "an invalid bid" : "invalid bids"}, held until bidding closes.
            </Text>
          )}
          <Divider />
          <Group justify="space-between" gap="xs" wrap="nowrap">
            <Text size="sm" fw={600}>
              Bidding power
            </Text>
            <Text size="sm" fw={700} style={{ color: WIN_COLOR }}>
              ${power}
            </Text>
          </Group>
          <Text size="xs" c="dimmed">
            The most you can put on a new max bid right now.
          </Text>
        </Stack>
      </Card>

      <BidList
        seasonId={seasonId}
        title={`Winning · ${leading.length}`}
        color={WIN_COLOR}
        empty="You aren't winning any players."
        rows={leading}
        invalid={new Set(invalid.map((row) => `${row.cycleId}:${row.fpid}`))}
        price={(row) => (
          <>
            <Text size="sm" fw={600} style={{ color: WIN_COLOR }}>
              ${row.currentPrice}
            </Text>
            <Text size="xs" c="dimmed">
              max ${row.myMaxBid ?? 0}
            </Text>
          </>
        )}
      />

      {notWinning.length > 0 && (
        <BidList
          seasonId={seasonId}
          title={`Not winning · ${notWinning.length}`}
          color={OUT_COLOR}
          rows={notWinning}
          price={(row) => (
            <>
              <Text size="sm" fw={600} style={{ color: OUT_COLOR }}>
                ${row.currentPrice}
              </Text>
              <Text size="xs" c="dimmed" truncate maw={110}>
                {row.myTie && !row.myTie.leading
                  ? "tied, not winning"
                  : `${row.leadingTeamName ?? "Another team"} leads`}
              </Text>
            </>
          )}
        />
      )}

      {leading.length > 0 && (
        <Card padding="md">
          <Stack gap="xs">
            <span className={glass.sectionLabel}>Drops if bidding closed now</span>
            {leading.map((row) => {
              const drop = plannedDropLabel(bidDrops(drops, row)?.plannedDrop, rosterName);
              return (
                <PlayerLink key={`${row.cycleId}:${row.fpid}`} seasonId={seasonId} fpid={row.fpid}>
                  <Group justify="space-between" gap="xs" wrap="nowrap">
                    <Text size="sm" fw={600} truncate>
                      {row.name}
                    </Text>
                    <Group gap={4} wrap="nowrap" style={{ flexShrink: 0, maxWidth: "55%" }}>
                      {!drop.fails && <ArrowRight size={12} aria-hidden />}
                      <Text
                        size="sm"
                        truncate
                        {...(drop.fails ? { style: { color: OUT_COLOR } } : {})}
                      >
                        {drop.text}
                      </Text>
                    </Group>
                  </Group>
                </PlayerLink>
              );
            })}
            <Text size="xs" c="dimmed">
              Each winning bid uses its own drop list. Open a bid to change its list.
            </Text>
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

function BidList({
  seasonId,
  title,
  color,
  empty,
  rows,
  invalid,
  price,
}: {
  seasonId: Id<"seasons">;
  title: string;
  color: string;
  empty?: string;
  rows: BidBoardRow[];
  invalid?: Set<string>;
  price: (row: BidBoardRow) => ReactNode;
}) {
  return (
    <Card padding="md">
      <Stack gap="xs">
        <Group justify="space-between" align="baseline">
          <span className={glass.sectionLabel} style={{ color }}>
            {title}
          </span>
          <Link to="/league/$leagueId/myBids" params={{ leagueId: seasonId }}>
            <Anchor component="span" size="xs">
              All bids
            </Anchor>
          </Link>
        </Group>
        {rows.length === 0 && empty && (
          <Text size="sm" c="dimmed">
            {empty}
          </Text>
        )}
        {rows.map((row) => (
          <PlayerLink key={`${row.cycleId}:${row.fpid}`} seasonId={seasonId} fpid={row.fpid}>
            <Group justify="space-between" gap="xs" wrap="nowrap">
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
                {invalid?.has(`${row.cycleId}:${row.fpid}`) && (
                  <span className={`${glass.pill} ${glass.nameBadge}`} style={pillStyle("yellow")}>
                    Invalid
                  </span>
                )}
              </Group>
              <Stack gap={0} align="flex-end" style={{ flexShrink: 0 }}>
                {price(row)}
              </Stack>
            </Group>
          </PlayerLink>
        ))}
      </Stack>
    </Card>
  );
}

// Opens the player's bid on the Bids tab.
function PlayerLink({
  seasonId,
  fpid,
  children,
}: {
  seasonId: Id<"seasons">;
  fpid: number;
  children: ReactNode;
}) {
  return (
    <Link
      to="/league/$leagueId/myBids"
      params={{ leagueId: seasonId }}
      search={{ player: fpid }}
      style={{ color: "inherit", textDecoration: "none", display: "block", borderRadius: 6 }}
    >
      {children}
    </Link>
  );
}

function NextCloseCard({
  run,
  settings,
}: {
  run: AuctionCycle | null;
  settings: ReturnType<typeof useAuctionSettings>;
}) {
  // With no run open, the weekly close from the league's settings.
  const line =
    run !== null
      ? `${runLabel(run.type ?? "weekly")} closes ${formatCloseTime(run.closesAt)}`
      : settings
        ? `Weekly bidding closes ${weekdayName(settings.closeWeekday)} ${formatClockTime(
            settings.closeHour,
            settings.closeMinute,
          )} ET`
        : null;
  if (line === null) return null;
  return (
    <Card padding="md">
      <Stack gap={4}>
        <span className={glass.sectionLabel}>Next close</span>
        <Text size="sm" fw={600}>
          {line}
        </Text>
        {run !== null && (
          <Text size="xs" c="dimmed">
            {countdownLine(run.closesAt)}
          </Text>
        )}
        {settings && settings.antiSnipeMinutes > 0 && (
          <Text size="xs" c="dimmed">
            A new leading bid in the last {settings.antiSnipeMinutes} minutes moves the close to{" "}
            {settings.antiSnipeMinutes} minutes from then.
          </Text>
        )}
      </Stack>
    </Card>
  );
}

// "in 2h 5m", or "Closing now" once the close time has passed.
function countdownLine(closesAt: number): string {
  const left = formatCountdown(closesAt);
  return left === "closing now" ? "Closing now" : `in ${left}`;
}
