import { Group, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { formatSignedNumber } from "../lib/keeperValue";
import { rankDescriptor, type TeamCard } from "../lib/reportCardSummary";

// One short line on why: the best buy (auction) or pick (snake) when it beat
// the market, else where the starters rank.
function gradeReason(team: TeamCard, totalTeams: number, isAuction: boolean): string {
  const best = team.bestPick;
  if (isAuction && best && (best.surplus ?? 0) >= 1) {
    return `Best buy: ${best.name} at $${best.price}, $${(best.surplus ?? 0).toFixed(0)} under value.`;
  }
  if (!isAuction && best && (best.adpSurplus ?? 0) >= 3) {
    return `Best pick: ${best.name} at #${best.slot}, ${formatSignedNumber(best.adpSurplus ?? 0)} vs ADP.`;
  }
  return `The ${rankDescriptor(team.startersRank, totalTeams)} starters in the league.`;
}

// Story 493 (designs D21/X03): your grade up top, on the signed-in report
// card only (never the shareable page).
export function YourGradeCard({
  team,
  rank,
  totalTeams,
  isAuction,
}: {
  team: TeamCard;
  rank: number;
  totalTeams: number;
  isAuction: boolean;
}) {
  const standing = rankDescriptor(rank, totalTeams);
  return (
    <div
      className={glass.card}
      style={{
        padding: 20,
        borderColor: "color-mix(in srgb, var(--mantine-color-saddlebrown-4) 55%, transparent)",
        background:
          "linear-gradient(160deg, color-mix(in srgb, var(--mantine-color-saddlebrown-6) 16%, transparent), transparent)",
      }}
    >
      <Stack gap={12}>
        <Group gap={16} wrap="nowrap">
          <Text fz={56} fw={700} lh={1}>
            {team.letter}
          </Text>
          <div style={{ minWidth: 0 }}>
            <Text fw={700} fz="lg" truncate>
              {team.teamName}
            </Text>
            <Text c="dimmed">
              {standing.charAt(0).toUpperCase() + standing.slice(1)} of {totalTeams}
            </Text>
          </div>
        </Group>
        <Text size="sm">{gradeReason(team, totalTeams, isAuction)}</Text>
      </Stack>
    </div>
  );
}
