import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  Alert,
  Anchor,
  Button,
  Group,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { ArrowRight, ExternalLink } from "lucide-react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { positionColorOrDefault } from "@shared/positionColors";
import { scoringConfigFromSeason } from "@shared/relevantPlayers";
import { GlassSkeletonList } from "../../components/cards/GlassSkeletonList";
import { WEEK } from "../../constants/general";
import {
  buildLeagueSummary,
  buildTeamSummary,
  type PickRow,
  type TeamCard,
} from "../../lib/reportCardSummary";

// Where "Connect InfiniLeague" goes: this league in InfiniLeague's own app
// (same seasons, same account).
const INFINILEAGUE_URL = "https://league.infinifantasy.com";

// The InfiniLeague card's headline, by the viewer's grade (Drew, Dec 23:
// A = "Continue your dominance"). The B and C lines are the ones proposed
// on the design and still waiting on Drew's OK (story 74), so they live
// here, in one place, to change easily.
const INFINILEAGUE_HEADLINE = {
  A: "Continue your dominance",
  B: "Solid draft. Let's turn it into a title run.",
  C: "Drafts don't win titles. Waivers and trades do. Let's get to work.",
} as const;

function headlineFor(letter: string | undefined): string {
  // A viewer with no team in the draft gets a neutral line.
  if (letter === undefined) return "Take your league into the season";
  if (letter.startsWith("A")) return INFINILEAGUE_HEADLINE.A;
  if (letter.startsWith("B")) return INFINILEAGUE_HEADLINE.B;
  return INFINILEAGUE_HEADLINE.C;
}

// A pick counts as a steal or a reach only past the same thresholds the
// recap uses (reportCardSummary.ts): $1 for auction, 3 spots of ADP for
// snake/linear.
const ADP_SURPLUS_THRESHOLD = 3;
function pickSurplus(pick: PickRow, isAuction: boolean): number | null {
  return isAuction ? pick.surplus : pick.adpSurplus;
}
function isSteal(
  pick: PickRow | undefined,
  isAuction: boolean,
): pick is PickRow {
  const value = pick ? pickSurplus(pick, isAuction) : null;
  return value != null && value >= (isAuction ? 1 : ADP_SURPLUS_THRESHOLD);
}
function isReach(
  pick: PickRow | undefined,
  isAuction: boolean,
): pick is PickRow {
  const value = pick ? pickSurplus(pick, isAuction) : null;
  return value != null && value <= -(isAuction ? 1 : ADP_SURPLUS_THRESHOLD);
}

// The one line under the grade: the AI blurb, or the templated summary's
// first point after the grade sentence.
function summaryLine(
  team: TeamCard,
  totalTeams: number,
  isAuction: boolean,
): string {
  if (team.aiSummary) return team.aiSummary;
  const sentences = buildTeamSummary(team, totalTeams, isAuction).split(
    /(?<=[.!?])\s+/,
  );
  return sentences[1] ?? sentences[0] ?? "";
}

// Same three bands as the full report card (DraftReportCard.tsx).
function gradeColor(gradeScore: number): string {
  if (gradeScore >= 70) return "green";
  if (gradeScore >= 40) return "gold";
  return "red";
}

// "Best of 10", "2nd best of 10", ... (no "worst": the grade says enough).
function standing(rank: number, total: number): string {
  if (rank === 1) return `Best of ${total}`;
  const rem100 = rank % 100;
  const suffix =
    rem100 >= 11 && rem100 <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][rank % 10] ?? "th");
  return `${rank}${suffix} best of ${total}`;
}

const DRAFT_TYPE_LABEL = {
  auction: "Auction",
  snake: "Snake",
  linear: "Linear",
} as const;

export interface DraftEndSeason {
  _id: Id<"seasons">;
  name: string;
  draftType?: "auction" | "snake" | "linear";
  draftEndedAt?: number;
  sleeperLeagueId?: string;
  yahooLeagueKey?: string;
  espnLeagueId?: string;
}

// Story 493 (designs D21/X03): what the Draft tab shows once the draft is
// over (every spot filled, or the commissioner's End draft). One board: the
// viewer's grade, InfiniLeague right under it (the hand-off to the season),
// then how every team graded, the steal and the reach, and the recap. The
// full report card stays at its shareable link. Reads the same report card
// query (and frozen snapshot) as that page; nothing new.
export function DraftEndScreen({
  season,
  scoringSource,
}: {
  season: DraftEndSeason;
  scoringSource: Parameters<typeof scoringConfigFromSeason>[0];
}) {
  const seasonId = season._id;
  const scoringConfig = scoringConfigFromSeason(scoringSource);
  const report = useQuery(
    api.infinidraft.draft.reportCard.getDraftReportCardPublic,
    {
      seasonId,
      week: WEEK,
      scoringConfig,
    },
  );
  const isOwner = report?.status === "ok" && report.isOwner;
  const ended = season.draftEndedAt !== undefined;
  const preview = useQuery(
    api.infinidraft.draft.lifecycle.getEndDraftPreview,
    ended && isOwner ? { seasonId } : "skip",
  );
  const reopenDraft = useMutation(api.infinidraft.draft.lifecycle.reopenDraft);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);

  // Same owner-only backfill as the full report card: makes sure the
  // frozen snapshot exists (a no-op once it does).
  const ensureSnapshot = useMutation(
    api.infinidraft.draft.reportCard.ensureReportCardSnapshotted,
  );
  const requestedSnapshot = useRef(false);
  useEffect(() => {
    if (isOwner && !requestedSnapshot.current) {
      requestedSnapshot.current = true;
      void ensureSnapshot({ seasonId, week: WEEK, scoringConfig });
    }
  }, [isOwner, ensureSnapshot, seasonId, scoringConfig]);

  if (report === undefined) return <GlassSkeletonList />;
  if (report.status !== "ok") {
    return (
      <Text c="dimmed" size="sm">
        The report card is on its way.
      </Text>
    );
  }

  const data = report.data;
  const isAuction = data.isAuction;
  const teams = [...data.teams].sort((a, b) => b.gradeScore - a.gradeScore);
  const self = teams.find((team) => team.isSelf);
  const selfRank = self ? teams.indexOf(self) + 1 : null;
  const teamName = (teamId: string) =>
    teams.find((team) => team.teamId === teamId)?.teamName ?? "";
  const syncedFrom = season.sleeperLeagueId
    ? "Sleeper"
    : season.yahooLeagueKey
      ? "Yahoo"
      : season.espnLeagueId
        ? "ESPN"
        : null;

  const reopen = async () => {
    setReopening(true);
    setReopenError(null);
    try {
      await reopenDraft({ seasonId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setReopenError(
        message.replace(/^[\s\S]*Uncaught Error:\s*/, "").split("\n")[0] ??
          message,
      );
    } finally {
      setReopening(false);
    }
  };

  const connectButton = (variant: "filled" | "light") => (
    <Button
      component="a"
      href={`${INFINILEAGUE_URL}/league/${seasonId}`}
      target="_blank"
      rel="noopener noreferrer"
      variant={variant}
      color={variant === "filled" ? "saddlebrown" : "gray"}
      rightSection={<ExternalLink size={14} aria-hidden="true" />}
      aria-label="Connect InfiniLeague (opens in a new tab)"
      fullWidth
    >
      Connect InfiniLeague
    </Button>
  );
  const steal = isSteal(data.leagueSteals[0], isAuction)
    ? data.leagueSteals[0]
    : undefined;
  const reachPick = data.leagueReaches[0];
  const reach =
    isReach(reachPick, isAuction) && reachPick.pickId !== steal?.pickId
      ? reachPick
      : undefined;

  return (
    <Stack gap="md">
      <Stack gap={0}>
        <Title order={2}>Draft report card</Title>
        <Text size="sm" c="dimmed">
          {season.name} · {DRAFT_TYPE_LABEL[season.draftType ?? "auction"]}
        </Text>
      </Stack>
      {ended && isOwner && preview && (
        <div className={glass.card} style={{ padding: 14 }}>
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Text size="sm">
              You ended the draft at {preview.filled} of {preview.total} spots.
            </Text>
            <Button
              size="xs"
              variant="default"
              loading={reopening}
              onClick={() => void reopen()}
            >
              Reopen
            </Button>
          </Group>
          {reopenError && (
            <Alert color="red" variant="light" mt="xs">
              {reopenError}
            </Alert>
          )}
        </div>
      )}

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" verticalSpacing="md">
        <Stack gap="md">
          <div className={glass.card} style={{ padding: 16 }}>
            <Stack gap={8}>
              <span className={glass.sectionLabel}>Your grade</span>
              {self && selfRank !== null ? (
                <Group gap="md" wrap="nowrap" align="center">
                  <Text
                    fz={56}
                    fw={800}
                    lh={1}
                    c={`${gradeColor(self.gradeScore)}.7`}
                    aria-label={`Grade ${self.letter}`}
                  >
                    {self.letter}
                  </Text>
                  <Stack gap={0}>
                    <Text fw={700}>{self.teamName}</Text>
                    <Text size="sm" c="dimmed">
                      {standing(selfRank, teams.length)}
                    </Text>
                  </Stack>
                </Group>
              ) : (
                <Text size="sm" c="dimmed">
                  Every team's grade is below.
                </Text>
              )}
              {self && (
                <Text size="sm">
                  {summaryLine(self, teams.length, isAuction)}
                </Text>
              )}
            </Stack>
          </div>

          <div className={glass.card} style={{ padding: 16 }}>
            <Stack gap={10}>
              <Group gap={8} wrap="nowrap">
                <Wordmark suffix="draft" />
                <ArrowRight
                  size={16}
                  color="var(--mantine-color-dimmed)"
                  aria-hidden="true"
                />
                <Wordmark suffix="league" />
              </Group>
              <Text fw={700} fz="lg" lh={1.25}>
                {headlineFor(self?.letter)}
              </Text>
              <Text size="sm" c="dimmed">
                Lineups, matchups and trades for {season.name}
                {syncedFrom ? `, already synced from ${syncedFrom}.` : "."}
              </Text>
              {connectButton("filled")}
            </Stack>
          </div>
        </Stack>
        <Stack gap="md">
          <Stack gap={8}>
            <span className={glass.sectionLabel} style={{ marginLeft: 4 }}>
              Every team
            </span>
            <div className={glass.card} style={{ padding: "6px 14px" }}>
              {teams.map((team, index) => (
                <TeamGradeRow key={team.teamId} team={team} rank={index + 1} />
              ))}
            </div>
          </Stack>

          {(steal || reach) && (
            <Stack gap="md">
              {steal && (
                <PickCallout
                  title="Steal of the draft"
                  pick={steal}
                  owner={teamName(steal.teamId)}
                  isAuction={isAuction}
                />
              )}
              {reach && (
                <PickCallout
                  title="Biggest reach"
                  pick={reach}
                  owner={teamName(reach.teamId)}
                  isAuction={isAuction}
                />
              )}
            </Stack>
          )}

          <div className={glass.card} style={{ padding: 16 }}>
            <Stack gap={6}>
              <span className={glass.sectionLabel}>Recap</span>
              <Text size="sm">
                {data.aiSummary ?? buildLeagueSummary(data)}
              </Text>
            </Stack>
          </div>
        </Stack>
      </SimpleGrid>

      <Stack gap="sm" align="center">
        {connectButton("light")}
        <Link
          to="/reportCard/$leagueId"
          params={{ leagueId: seasonId }}
          target="_blank"
        >
          <Anchor component="span" size="sm">
            Full report card
          </Anchor>
        </Link>
      </Stack>
    </Stack>
  );
}

function Wordmark({ suffix }: { suffix: string }) {
  return (
    <Text fw={700} size="sm" component="span">
      <Text component="span" inherit c="saddlebrown.7">
        infini
      </Text>
      {suffix}
    </Text>
  );
}

function TeamGradeRow({ team, rank }: { team: TeamCard; rank: number }) {
  return (
    <Group justify="space-between" wrap="nowrap" py={8} gap="sm">
      <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
        <Text size="sm" c="dimmed" w={18} ta="right">
          {rank}
        </Text>
        <Text size="sm" fw={team.isSelf ? 700 : 400} truncate>
          {team.teamName}
          {team.isSelf ? " (you)" : ""}
        </Text>
      </Group>
      <span
        className={glass.pill}
        style={{ ...pillStyle(gradeColor(team.gradeScore)), minWidth: 34 }}
      >
        {team.letter}
      </span>
    </Group>
  );
}

// One player callout: the price (auction) or pick (snake/linear), who took
// them, and what the market had them at, in that draft type's own terms.
function PickCallout({
  title,
  pick,
  owner,
  isAuction,
}: {
  title: string;
  pick: PickRow;
  owner: string;
  isAuction: boolean;
}) {
  const market = isAuction
    ? pick.dollarValue == null
      ? null
      : `worth $${pick.dollarValue.toFixed(0)}`
    : pick.adp == null
      ? null
      : `ADP ${pick.adp.toFixed(1)}`;
  const surplus = pickSurplus(pick, isAuction) ?? 0;
  return (
    <div className={glass.card} style={{ padding: 14 }}>
      <Stack gap={6}>
        <span className={glass.sectionLabel}>{title}</span>
        <Group gap={6} wrap="nowrap">
          <span
            className={glass.pill}
            style={pillStyle(positionColorOrDefault(pick.position))}
          >
            {pick.position}
          </span>
          <Text size="sm" fw={700} truncate>
            {pick.name}
          </Text>
        </Group>
        <Text size="sm">
          {isAuction ? `$${pick.price}` : `Pick ${pick.slot}`}
        </Text>
        <Text size="xs" c="dimmed">
          {owner}
          {market && (
            <>
              {" · "}
              <Text
                component="span"
                inherit
                c={surplus >= 0 ? "green.7" : "red.7"}
              >
                {market}
              </Text>
            </>
          )}
        </Text>
      </Stack>
    </div>
  );
}
