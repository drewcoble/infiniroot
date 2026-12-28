import { Button, Group, List, Stack, Text } from "@mantine/core";
import { ArrowRight, ExternalLink } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";

// Where "Continue on InfiniLeague" goes: this league in InfiniLeague's own app
// (same seasons, same account).
const INFINILEAGUE_URL = "https://league.infinifantasy.com";

// The headline, by the viewer's grade (Drew, Dec 24). Light on purpose:
// the body under it says what InfiniLeague is for.
const INFINILEAGUE_HEADLINE = {
  A: "Let's gooooooo",
  B: "Not too shabby",
  C: "It's all uphill from here.",
  D: "Maybe the other teams will get hurt?",
  F: "yikes.",
} as const;

function headlineFor(letter: string | undefined): string {
  // A viewer with no team in the draft gets a neutral line.
  if (letter === undefined) return "Take your league into the season";
  if (letter.startsWith("A")) return INFINILEAGUE_HEADLINE.A;
  if (letter.startsWith("B")) return INFINILEAGUE_HEADLINE.B;
  if (letter.startsWith("C")) return INFINILEAGUE_HEADLINE.C;
  if (letter.startsWith("D")) return INFINILEAGUE_HEADLINE.D;
  return INFINILEAGUE_HEADLINE.F;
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
  synced,
}: {
  seasonId: string;
  leagueName: string;
  selfLetter: string | undefined;
  synced: boolean;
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
        <Stack gap={4}>
          <Text size="sm" c="dimmed">
            Continue on InfiniLeague for in-season tools.
          </Text>
          <List size="sm" c="dimmed">
            <List.Item>Lineups</List.Item>
            <List.Item>Matchups</List.Item>
            <List.Item>Trades</List.Item>
            <List.Item>Waivers/FAAB</List.Item>
          </List>
          {synced && (
            <Text size="sm" c="dimmed">
              {leagueName} is already synced
            </Text>
          )}
        </Stack>
        <Button
          component="a"
          href={`${INFINILEAGUE_URL}/league/${seasonId}`}
          target="_blank"
          rel="noopener noreferrer"
          color="saddlebrown"
          rightSection={<ExternalLink size={14} aria-hidden="true" />}
          aria-label="Continue on InfiniLeague (opens in a new tab)"
          fullWidth
        >
          Continue on InfiniLeague
        </Button>
      </Stack>
    </div>
  );
}
