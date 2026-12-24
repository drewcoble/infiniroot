import { Button, Group, Stack, Text } from "@mantine/core";
import { ArrowRight, ExternalLink } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";

// Where "Connect InfiniLeague" goes: this league in InfiniLeague's own app
// (same seasons, same account).
const INFINILEAGUE_URL = "https://league.infinifantasy.com";

// The headline, by the viewer's grade (Drew, Dec 23: A = "Continue your
// dominance"). The B and C lines are the ones proposed on the design and
// still waiting on Drew's OK (story 74), so they live here, in one place,
// to change easily.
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

// Story 493 (designs D21/X03): the hand-off from the draft to the season,
// on the signed-in report card only (never the shareable page).
export function InfiniLeagueCard({
  seasonId,
  leagueName,
  selfLetter,
  syncedFrom,
}: {
  seasonId: string;
  leagueName: string;
  selfLetter: string | undefined;
  syncedFrom: string | null;
}) {
  return (
    <div className={glass.card} style={{ padding: 16 }}>
      <Stack gap={10}>
        <Group gap={8} wrap="nowrap">
          <Wordmark suffix="draft" />
          <ArrowRight size={16} color="var(--mantine-color-dimmed)" aria-hidden="true" />
          <Wordmark suffix="league" />
        </Group>
        <Text fw={700} fz="lg" lh={1.25}>
          {headlineFor(selfLetter)}
        </Text>
        <Text size="sm" c="dimmed">
          Lineups, matchups and trades for {leagueName}
          {syncedFrom ? `, already synced from ${syncedFrom}.` : "."}
        </Text>
        <Button
          component="a"
          href={`${INFINILEAGUE_URL}/league/${seasonId}`}
          target="_blank"
          rel="noopener noreferrer"
          color="saddlebrown"
          rightSection={<ExternalLink size={14} aria-hidden="true" />}
          aria-label="Connect InfiniLeague (opens in a new tab)"
          fullWidth
        >
          Connect InfiniLeague
        </Button>
      </Stack>
    </div>
  );
}
