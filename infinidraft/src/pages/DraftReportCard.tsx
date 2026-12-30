import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  Anchor,
  Button,
  Card,
  Center,
  Group,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { RadarChart } from "@mantine/charts";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { formatSignedNumber } from "../lib/keeperValue";
import {
  buildLeagueSummary,
  buildTeamSummary,
  rankDescriptor,
  type PickRow,
  type RosterAward,
  type TeamCard,
} from "../lib/reportCardSummary";
import { PlayerDetailModal } from "../components/PlayerDetailModal";
import { StatGroups } from "@shared/glass/StatGroups";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import {
  GlassDraftPlayerRow,
  type GlassDraftPlayerRowData,
} from "../components/cards/GlassDraftPlayerRow";
import { scoringConfigFromSeason } from "@shared/relevantPlayers";
import { WEEK } from "../constants/general";
import { useRookieFpids } from "../hooks/useRookieFpids";
import { InfiniLeagueCard } from "../components/InfiniLeagueCard";
import { YourGradeCard } from "../components/YourGradeCard";
import { ReportRecap } from "../components/ReportRecap";
import { Share2 } from "lucide-react";
import { CARD_GAP } from "@shared/glass/GlassSlot";

interface DraftReportCardProps {
  seasonId: Id<"seasons">;
  // Story 493: the signed-in Draft tab shows this same report card, plus a
  // Share button (the shareable link for league mates) and the InfiniLeague
  // card. The shareable page leaves both out.
  inApp?: boolean;
}

// Opens the phone's share sheet where there is one, and copies the link
// otherwise.
function ShareReportCardButton({ seasonId }: { seasonId: string }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = `${window.location.origin}/reportCard/${seasonId}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Draft report card", url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    await navigator.clipboard.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Button
      variant="default"
      size="xs"
      // Never squeezed by a long league name (it showed as "Sha" on phones).
      style={{ flexShrink: 0 }}
      leftSection={<Share2 size={14} aria-hidden="true" />}
      onClick={() => void share()}
    >
      {copied ? "Link copied" : "Share"}
    </Button>
  );
}

function formatSigned(amount: number): string {
  return amount >= 0 ? `+$${amount.toFixed(0)}` : `-$${Math.abs(amount).toFixed(0)}`;
}

// Only three bands, reusing colors already in the theme (green/gold/red -
// see theme.ts) rather than inventing a new ramp for a one-page feature:
// green for the top half of grades, gold for the middle, red for the
// bottom - mirrors the same green/red "beat the market" convention
// DraftTopBar's Budget +/- stat already uses.
function gradeColor(gradeScore: number): string {
  if (gradeScore >= 70) return "green";
  if (gradeScore >= 40) return "gold";
  return "red";
}

// A report card pick as a glass player card - the price (auction) or pick
// number (snake) big, its value against the market small and tinted, who
// it is on the detail line. Read-only: tap for the player's detail.
function pickCardData(
  pick: PickRow,
  isAuction: boolean,
  rookieFpids: Set<number>,
  value: number | null,
  surplus: number | null,
  detailText?: string,
): GlassDraftPlayerRowData {
  return {
    fpid: pick.fpid,
    rank: undefined,
    name: pick.name,
    position: pick.position,
    positionRank: undefined,
    team: pick.team,
    tierLabel: undefined,
    detailText:
      detailText ??
      [pick.team, isAuction ? (value == null ? null : `Value $${value.toFixed(0)}`) : value == null ? null : `ADP ${value.toFixed(1)}`]
        .filter(Boolean)
        .join(" · "),
    isRookie: rookieFpids.has(pick.fpid),
    injury: undefined,
    tag: undefined,
    valueGap: undefined,
    consistency: pick.consistencyLabel ?? undefined,
    keeperLabel: pick.isKeeper ? "Keeper" : undefined,
    value: isAuction ? `$${pick.price}` : `Pick ${pick.slot}`,
    versus:
      surplus == null
        ? undefined
        : {
            label: isAuction ? formatSigned(surplus) : `${formatSignedNumber(surplus)} vs ADP`,
            diff: surplus,
          },
  };
}

// Shareable, no-sign-in-required page (see src/routes/reportCard/
// $leagueId.tsx and __root.tsx's isPublicRoute exemption) - same "anyone
// with the link" convention as the TV board (DraftBoard.tsx). Everything
// read here uses *Public Convex queries with no ownership check. The AI "Regenerate" action stays
// owner-only: `report.isOwner` (server-derived, not just a client guess)
// gates rendering that control, and the mutations it calls still enforce
// requireDraftOwner server-side regardless of what the UI shows.
export function DraftReportCard({ seasonId, inApp = false }: DraftReportCardProps) {
  const settings = useQuery(api.leagues.getSeasonPublic, { seasonId });
  const report = useQuery(
    api.infinidraft.draft.reportCard.getDraftReportCardPublic,
    settings
      ? { seasonId, week: WEEK, scoringConfig: scoringConfigFromSeason(settings) }
      : "skip",
  );
  const [expandedTeamIds, setExpandedTeamIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  const rookieFpids = useRookieFpids();

  const isOwner = report?.status === "ok" && report.isOwner;

  const ensureSummaryGenerated = useMutation(
    api.infinidraft.draft.reportCard.ensureReportSummaryGenerated,
  );
  const regenerateSummary = useMutation(
    api.infinidraft.draft.reportCard.regenerateReportSummary,
  );
  const [isRegenerating, setIsRegenerating] = useState(false);
  // Backfills the AI recap for a draft that completed while the owner was
  // still free-tier (convex/draft/status.ts only ever schedules generation
  // once, at the moment the draft completes) - fires once per page view
  // whenever there's no cached recap yet; the mutation itself is a no-op if
  // one's already cached or already being generated, so this is safe to
  // call again on remount. Owner-only: the mutation requires it server-side
  // anyway, so a non-owner viewer calling it would just fail.
  const requestedSummaryRef = useRef(false);
  useEffect(() => {
    if (
      isOwner &&
      report?.status === "ok" &&
      report.data.aiSummary === null &&
      !requestedSummaryRef.current &&
      settings
    ) {
      requestedSummaryRef.current = true;
      void ensureSummaryGenerated({
        seasonId,
        week: WEEK,
        scoringConfig: scoringConfigFromSeason(settings),
      });
    }
  }, [report, isOwner, settings, seasonId, ensureSummaryGenerated]);

  const ensureSnapshot = useMutation(
    api.infinidraft.draft.reportCard.ensureReportCardSnapshotted,
  );
  // Backfills the frozen numbers snapshot (see draftReportCardSnapshots'
  // schema comment) for a draft that completed before this existed, or the
  // rare case where convex/draft/status.ts's scheduled snapshotReportCard
  // hasn't landed yet - fires once per page view; idempotent no-op if a
  // snapshot already exists. Owner-only, same reasoning as above.
  const requestedSnapshotRef = useRef(false);
  useEffect(() => {
    if (
      isOwner &&
      report?.status === "ok" &&
      !requestedSnapshotRef.current &&
      settings
    ) {
      requestedSnapshotRef.current = true;
      void ensureSnapshot({
        seasonId,
        week: WEEK,
        scoringConfig: scoringConfigFromSeason(settings),
      });
    }
  }, [report, isOwner, settings, seasonId, ensureSnapshot]);

  const handleRegenerate = async () => {
    if (!settings) return;
    setIsRegenerating(true);
    try {
      await regenerateSummary({
        seasonId,
        week: WEEK,
        scoringConfig: scoringConfigFromSeason(settings),
      });
    } finally {
      setIsRegenerating(false);
    }
  };

  const toggleExpanded = (teamId: string) => {
    setExpandedTeamIds((current) => {
      const next = new Set(current);
      if (next.has(teamId)) next.delete(teamId);
      else next.add(teamId);
      return next;
    });
  };

  if (settings === undefined || (settings && report === undefined)) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  if (!settings) {
    return (
      <Center py="xl">
        <Text c="dimmed">League not found.</Text>
      </Center>
    );
  }

  if (!report) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  if (report.status === "not_ready") {
    return (
      <Center py="xl">
        <Text c="dimmed">
          Report card will be available once the draft is complete.
        </Text>
      </Center>
    );
  }

  const data = report.data;
  const isAuction = data.isAuction;
  const teams = [...data.teams].sort((a, b) => b.gradeScore - a.gradeScore);

  const selfTeam = data.teams.find((team) => team.isSelf);
  const synced = Boolean(
    settings.sleeperLeagueId || settings.yahooLeagueKey || settings.espnLeagueId,
  );

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
        <Title order={2} style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {settings.name} Report Card
        </Title>
        {inApp && <ShareReportCardButton seasonId={seasonId} />}
      </Group>
      {inApp && selfTeam && (
        <YourGradeCard
          team={selfTeam}
          rank={teams.indexOf(selfTeam) + 1}
          totalTeams={teams.length}
          isAuction={isAuction}
        />
      )}
      {inApp && (
        <InfiniLeagueCard
          seasonId={seasonId}
          leagueName={settings.name}
          selfLetter={selfTeam?.letter}
          synced={synced}
        />
      )}
      <Card padding="md">
        <Stack gap={8}>
          <Title order={4}>Recap</Title>
          <ReportRecap
            recap={data.aiRecap}
            text={data.aiSummary ?? buildLeagueSummary(data)}
          />
          {data.aiSummary && (
            <Group gap={6}>
              <Text size="xs" c="dimmed">
                AI-written recap
              </Text>
              {isOwner && (
                <Anchor
                  size="xs"
                  c="dimmed"
                  onClick={handleRegenerate}
                  style={{ pointerEvents: isRegenerating ? "none" : undefined }}
                >
                  {isRegenerating ? "Regenerating…" : "Regenerate"}
                </Anchor>
              )}
            </Group>
          )}
        </Stack>
      </Card>

      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <PickCallouts
          title="Biggest Steals"
          emptyText={data.hasCalloutData ? "No steals in this draft." : NO_CALLOUT_DATA}
          picks={data.leagueSteals}
          onSelectPlayer={setSelectedFpid}
          isAuction={isAuction}
          rookieFpids={rookieFpids}
        />
        <PickCallouts
          title="Biggest Reaches"
          emptyText={data.hasCalloutData ? "No reaches in this draft." : NO_CALLOUT_DATA}
          picks={data.leagueReaches}
          onSelectPlayer={setSelectedFpid}
          isAuction={isAuction}
          rookieFpids={rookieFpids}
        />
      </SimpleGrid>

      {(data.leagueBestKeepers.length > 0 ||
        data.leagueWorstKeepers.length > 0) && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <PickCallouts
            title="Best Keeper Value"
            emptyText={data.hasCalloutData ? "No keeper beat their cost." : NO_CALLOUT_DATA}
            picks={data.leagueBestKeepers}
            onSelectPlayer={setSelectedFpid}
            isAuction={isAuction}
            getValue={isAuction ? (pick) => pick.keeperEstimatedValue : undefined}
            getSurplus={isAuction ? (pick) => pick.keeperSurplus : undefined}
            rookieFpids={rookieFpids}
          />
          <PickCallouts
            title="Worst Keeper Value"
            emptyText={data.hasCalloutData ? "No keeper cost more than their value." : NO_CALLOUT_DATA}
            picks={data.leagueWorstKeepers}
            onSelectPlayer={setSelectedFpid}
            isAuction={isAuction}
            getValue={isAuction ? (pick) => pick.keeperEstimatedValue : undefined}
            getSurplus={isAuction ? (pick) => pick.keeperSurplus : undefined}
            rookieFpids={rookieFpids}
          />
        </SimpleGrid>
      )}

      {(data.mostReliableRoster || data.mostVolatileRoster) && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <RosterAwardCard
            title="Most Reliable Roster"
            subtitle="high, steady scorers from last season"
            award={data.mostReliableRoster}
            color="green"
          />
          <RosterAwardCard
            title="Most Volatile Roster"
            subtitle="highest-upside boom/bust scorers from last season"
            award={data.mostVolatileRoster}
            color="orange"
          />
        </SimpleGrid>
      )}

      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
        {teams.map((team) => (
          <TeamReportCard
            key={team.teamId}
            team={team}
            totalTeams={teams.length}
            isAuction={isAuction}
            expanded={expandedTeamIds.has(team.teamId)}
            onToggle={() => toggleExpanded(team.teamId)}
            onSelectPlayer={setSelectedFpid}
            rookieFpids={rookieFpids}
          />
        ))}
      </SimpleGrid>

      <PlayerDetailModal
        fpid={selectedFpid}
        onClose={() => setSelectedFpid(null)}
        week={WEEK}
        scoringConfig={scoringConfigFromSeason(settings)}
        season={settings.year}
        seasonId={undefined}
      />
    </Stack>
  );
}

// A finished draft with no ADP or value data to judge picks by (story 530).
const NO_CALLOUT_DATA = "Not enough data yet.";

function PickCallouts({
  title,
  emptyText,
  picks,
  onSelectPlayer,
  isAuction,
  getValue,
  getSurplus,
  rookieFpids,
}: {
  title: string;
  // Story 530: steals only list plus picks and reaches minus ones, so a
  // section can be empty in a finished draft.
  emptyText: string;
  picks: PickRow[];
  onSelectPlayer: (fpid: number) => void;
  isAuction: boolean;
  // Defaults to real auction dollarValue/surplus, or snake/linear's blended
  // market ADP/adpSurplus - overridden for auction's keeper-value callouts,
  // which have no real market value and instead compare price against an
  // interpolated keeperEstimatedValue (snake/linear needs no such override:
  // ADP is real market data available for a kept player exactly like
  // anyone else - see convex/draft/reportCard.ts's ResolvedPick.adpSurplus).
  // Deliberately ADP-based, not the value-implied-round model the team-level
  // "Surplus vs expected round" stat uses - see adpSurplus's own comment.
  getValue?: ((pick: PickRow) => number | null) | undefined;
  getSurplus?: ((pick: PickRow) => number | null) | undefined;
  rookieFpids: Set<number>;
}) {
  const resolveValue = getValue ?? ((pick) => (isAuction ? pick.dollarValue : pick.adp));
  const resolveSurplus =
    getSurplus ?? ((pick) => (isAuction ? pick.surplus : pick.adpSurplus));
  return (
    <Card padding="md">
      <Stack gap={CARD_GAP}>
        <span className={glass.sectionLabel}>{title}</span>
        {picks.length === 0 && (
          <Text size="sm" c="dimmed">
            {emptyText}
          </Text>
        )}
        {picks.map((pick) => (
          <GlassDraftPlayerRow
            key={pick.pickId}
            data={pickCardData(pick, isAuction, rookieFpids, resolveValue(pick), resolveSurplus(pick))}
            stats={() => []}
            actions={[]}
            onSelect={onSelectPlayer}
          />
        ))}
      </Stack>
    </Card>
  );
}

function RosterAwardCard({
  title,
  subtitle,
  award,
  color,
}: {
  title: string;
  subtitle: string;
  award: RosterAward | null;
  color: string;
}) {
  return (
    <Card padding="md">
      <Stack gap={4}>
        <Title order={5}>{title}</Title>
        <Text size="xs" c="dimmed">
          {subtitle}
        </Text>
        {award ? (
          <Group justify="space-between" mt={4}>
            <Text fw={700}>{award.teamName}</Text>
            <span className={glass.pill} style={{ ...pillStyle(color), fontSize: 14, height: 26 }}>
              {award.count}
            </span>
          </Group>
        ) : (
          <Text size="sm" c="dimmed" mt={4}>
            Not enough prior-season data yet.
          </Text>
        )}
      </Stack>
    </Card>
  );
}

// Per-team positional strength, starters only (no bench) - each axis is a
// league-wide 1-indexed rank (1 = best) for that category's starters, so
// the polygon's shape shows where a team is strong/weak relative to the
// rest of the league rather than an absolute point total. QB folds in
// SUPERFLEX and FLEX stays its own axis - see StarterCategory in
// convex/draft/lineupOptimizer.ts for why.
function PositionalRadarChart({
  team,
  totalTeams,
}: {
  team: TeamCard;
  totalTeams: number;
}) {
  // Nothing to rank against with 0-1 other teams.
  if (totalTeams <= 1 || team.positionalRanks.length === 0) return null;

  const data = team.positionalRanks.map(({ category, rank }) => ({
    category,
    rank,
  }));

  return (
    <RadarChart
      h={200}
      data={data}
      dataKey="category"
      series={[{ name: "rank", color: gradeColor(team.gradeScore) }]}
      withPolarRadiusAxis
      polarRadiusAxisProps={{
        domain: [1, totalTeams],
        reversed: true,
        tick: false,
        axisLine: false,
        tickLine: false,
      }}
      withTooltip
      tooltipProps={{
        content: (props) => {
          const entry = props.active ? props.payload?.[0] : undefined;
          if (!entry) return null;
          const point = entry.payload as {
            category: string;
            rank: number;
          };
          return (
            <Paper shadow="sm" p="xs">
              <Text size="sm" fw={700}>
                {point.category}
              </Text>
              <Text size="xs" c="dimmed">
                {rankDescriptor(point.rank, totalTeams)} in the league
              </Text>
            </Paper>
          );
        },
      }}
    />
  );
}

function TeamReportCard({
  team,
  totalTeams,
  isAuction,
  expanded,
  onToggle,
  onSelectPlayer,
  rookieFpids,
}: {
  team: TeamCard;
  totalTeams: number;
  isAuction: boolean;
  expanded: boolean;
  onToggle: () => void;
  onSelectPlayer: (fpid: number) => void;
  rookieFpids: Set<number>;
}) {
  // Best/worst pick & keeper use ADP-based adpSurplus, NOT the value-
  // implied-round model the team-level "Surplus vs expected round" stat
  // below uses - see ResolvedPick.adpSurplus's comment for why individual
  // picks are deliberately ADP-based. Snake/linear reuses adpSurplus for
  // both best/worst pick AND best/worst keeper - unlike auction, ADP needs
  // no separate keeper interpolation.
  const pickSurplus = (pick: PickRow) =>
    isAuction ? pick.surplus : pick.adpSurplus;
  const keeperSurplus = (pick: PickRow) =>
    isAuction ? pick.keeperSurplus : pick.adpSurplus;
  const formatValue = isAuction ? formatSigned : formatSignedNumber;
  return (
    <Card
      padding="md"
      onClick={onToggle}
      style={{ cursor: "pointer" }}
    >
      <Stack gap={6}>
        <Group justify="space-between">
          <Text fw={700}>
            {team.teamName}
            {team.isSelf ? " (you)" : ""}
          </Text>
          <span className={glass.pill} style={{ ...pillStyle(gradeColor(team.gradeScore)), fontSize: 14, height: 26 }}>
            {team.letter}
          </span>
        </Group>
        <Text size="sm">
          {team.aiSummary ?? buildTeamSummary(team, totalTeams, isAuction)}
        </Text>
        <PositionalRadarChart team={team} totalTeams={totalTeams} />
        <StatGroups
          groups={[
            {
              label: "Draft",
              items: [
                {
                  label: isAuction ? "Value surplus" : "Vs expected round",
                  value: formatValue(team.surplusTotal),
                },
                { label: "Pts above repl.", value: team.vorTotal.toFixed(0) },
                ...(isAuction
                  ? [
                      {
                        label: "$ / VOR pt",
                        value:
                          team.efficiencyDollarsPerVor === null
                            ? "—"
                            : `$${team.efficiencyDollarsPerVor.toFixed(2)}`,
                      },
                    ]
                  : []),
              ],
            },
          ]}
        />
        {team.bestPick && (
          <Text size="xs" c="dimmed">
            Best pick: {team.bestPick.name} ({formatValue(pickSurplus(team.bestPick) ?? 0)})
          </Text>
        )}
        {team.worstPick && (
          <Text size="xs" c="dimmed">
            Worst pick: {team.worstPick.name} ({formatValue(pickSurplus(team.worstPick) ?? 0)})
          </Text>
        )}
        {team.bestKeeper && (
          <Text size="xs" c="dimmed">
            Best keeper: {team.bestKeeper.name} (
            {formatValue(keeperSurplus(team.bestKeeper) ?? 0)})
          </Text>
        )}
        {team.worstKeeper && (
          <Text size="xs" c="dimmed">
            Worst keeper: {team.worstKeeper.name} (
            {formatValue(keeperSurplus(team.worstKeeper) ?? 0)})
          </Text>
        )}

        {expanded && (
          <Stack gap={CARD_GAP} mt="xs" onClick={(e) => e.stopPropagation()}>
            {[...team.picks]
              .sort((a, b) => a.sequence - b.sequence)
              .map((pick) => {
                // Keepers have no real dollarValue - fall back to the
                // interpolated keeper estimate so they aren't just dashes.
                // Snake/linear's adp/adpSurplus are already set for keepers.
                const value = isAuction
                  ? (pick.dollarValue ?? pick.keeperEstimatedValue)
                  : pick.adp;
                const surplus = isAuction ? (pick.surplus ?? pick.keeperSurplus) : pick.adpSurplus;
                return (
                  <GlassDraftPlayerRow
                    key={pick.pickId}
                    data={pickCardData(pick, isAuction, rookieFpids, value, surplus)}
                    stats={() => []}
                    actions={[]}
                    onSelect={onSelectPlayer}
                  />
                );
              })}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
