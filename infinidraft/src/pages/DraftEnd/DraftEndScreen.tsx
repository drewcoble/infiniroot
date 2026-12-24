import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Alert, Anchor, Button, Group, Stack, Text } from "@mantine/core";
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

// Where "Connect InfiniLeague" goes: InfiniLeague's own app.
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
  if (letter?.startsWith("A")) return INFINILEAGUE_HEADLINE.A;
  if (letter?.startsWith("B")) return INFINILEAGUE_HEADLINE.B;
  if (letter === undefined) return INFINILEAGUE_HEADLINE.A;
  return INFINILEAGUE_HEADLINE.C;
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
    rem100 >= 11 && rem100 <= 13 ? "th" : (["th", "st", "nd", "rd"][rank % 10] ?? "th");
  return `${rank}${suffix} best of ${total}`;
}

const DRAFT_TYPE_LABEL = { auction: "Auction", snake: "Snake", linear: "Linear" } as const;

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
  const report = useQuery(api.infinidraft.draft.reportCard.getDraftReportCardPublic, {
    seasonId,
    week: WEEK,
    scoringConfig,
  });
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
  const ensureSnapshot = useMutation(api.infinidraft.draft.reportCard.ensureReportCardSnapshotted);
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
  const teamName = (teamId: string) => teams.find((team) => team.teamId === teamId)?.teamName ?? "";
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
      setReopenError(message.replace(/^[\s\S]*Uncaught Error:\s*/, "").split("\n")[0] ?? message);
    } finally {
      setReopening(false);
    }
  };

  const connectButton = (variant: "filled" | "subtle") => (
    <Button
      component="a"
      href={INFINILEAGUE_URL}
      target="_blank"
      rel="noopener noreferrer"
      variant={variant}
      color={variant === "filled" ? "saddlebrown" : "gray"}
      rightSection={<ExternalLink size={14} />}
      fullWidth={variant === "filled"}
    >
      Connect InfiniLeague
    </Button>
  );

  return (
    <Stack gap="md">
      {ended && isOwner && (
        <div className={glass.card} style={{ padding: 14 }}>
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Text size="sm">
              {preview
                ? `You ended the draft at ${preview.filled} of ${preview.total} spots.`
                : "You ended the draft early."}
            </Text>
            <Button size="xs" variant="default" loading={reopening} onClick={() => void reopen()}>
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

      <div className={glass.card} style={{ padding: 16 }}>
        <Stack gap={8}>
          <Group justify="space-between">
            <span className={glass.sectionLabel}>Draft report card</span>
            <Text size="xs" c="dimmed">
              {DRAFT_TYPE_LABEL[season.draftType ?? "auction"]}
            </Text>
          </Group>
          {self && selfRank !== null ? (
            <Group gap="md" wrap="nowrap" align="center">
              <Text fz={56} fw={800} lh={1} c={`${gradeColor(self.gradeScore)}.7`}>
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
            <Text size="sm">{self.aiSummary ?? buildTeamSummary(self, teams.length, isAuction)}</Text>
          )}
        </Stack>
      </div>

      <div className={glass.card} style={{ padding: 16 }}>
        <Stack gap={10}>
          <Group gap={8} wrap="nowrap" aria-label="infinidraft to infinileague">
            <Wordmark suffix="draft" />
            <ArrowRight size={16} color="var(--mantine-color-dimmed)" aria-hidden="true" />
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

      <Group grow align="stretch" gap="md">
        {data.leagueSteals[0] && (
          <PickCallout
            title="Steal of the draft"
            pick={data.leagueSteals[0]}
            owner={teamName(data.leagueSteals[0].teamId)}
            isAuction={isAuction}
          />
        )}
        {data.leagueReaches[0] && (
          <PickCallout
            title="Biggest reach"
            pick={data.leagueReaches[0]}
            owner={teamName(data.leagueReaches[0].teamId)}
            isAuction={isAuction}
          />
        )}
      </Group>

      <div className={glass.card} style={{ padding: 16 }}>
        <Stack gap={6}>
          <span className={glass.sectionLabel}>Recap</span>
          <Text size="sm">{data.aiSummary ?? buildLeagueSummary(data)}</Text>
        </Stack>
      </div>

      <Group justify="space-between" wrap="wrap" gap="sm">
        <Link to="/reportCard/$leagueId" params={{ leagueId: seasonId }} target="_blank">
          <Anchor component="span" size="sm">
            Full report card
          </Anchor>
        </Link>
        {connectButton("subtle")}
      </Group>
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
      <span className={glass.pill} style={{ ...pillStyle(gradeColor(team.gradeScore)), minWidth: 34 }}>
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
  return (
    <div className={glass.card} style={{ padding: 14 }}>
      <Stack gap={6}>
        <span className={glass.sectionLabel}>{title}</span>
        <Group gap={6} wrap="nowrap">
          <span className={glass.pill} style={pillStyle(positionColorOrDefault(pick.position))}>
            {pick.position}
          </span>
          <Text size="sm" fw={700} truncate>
            {pick.name}
          </Text>
        </Group>
        <Text size="sm">{isAuction ? `$${pick.price}` : `Pick ${pick.slot}`}</Text>
        <Text size="xs" c="dimmed">
          {[owner, market].filter(Boolean).join(" · ")}
        </Text>
      </Stack>
    </div>
  );
}
