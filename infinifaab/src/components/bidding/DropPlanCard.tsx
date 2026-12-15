import { Card, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { ArrowRight } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import type { MyDropList } from "@shared-core/useBidSheet";

// "If bidding closed now" (Bids tab, story 102): what each bid you're
// winning would drop - an empty roster spot, a player from its own list, or
// no one (that win would fail). Your own team only. Tapping a row opens
// that bid's sheet, where its list is edited.
export function DropPlanCard({
  team,
  showTeamName,
  nameOf,
  onEdit,
}: {
  team: MyDropList;
  showTeamName: boolean;
  nameOf: (fpid: number) => string;
  onEdit?: ((fpid: number) => void) | undefined;
}) {
  const rosterName = new Map(team.roster.map((player) => [player.fpid, player.name]));
  const winning = team.bids.filter((bid) => bid.leading);
  if (winning.length === 0) return null;
  return (
    <Card padding="md" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" align="baseline">
          <span className={glass.sectionLabel}>If bidding closed now</span>
          {showTeamName && (
            <Text size="xs" c="dimmed">
              {team.teamName}
            </Text>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          Each winning bid takes the first player in its own drop order that an earlier win
          hasn&apos;t used.
        </Text>
        {winning.map((bid) => {
          const plan = bid.plannedDrop;
          const outcome =
            plan === null
              ? "No drop left, so this move would fail"
              : "openSpot" in plan
                ? "Nobody (empty slot)"
                : (rosterName.get(plan.dropFpid) ?? `Player #${plan.dropFpid}`);
          const row = (
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text size="sm" fw={600} truncate>
                {nameOf(bid.fpid)}
              </Text>
              <Group gap={6} wrap="nowrap">
                {plan !== null && <ArrowRight size={14} aria-hidden />}
                <Text size="sm" {...(plan === null ? { c: "red" } : {})} ta="right">
                  {outcome}
                </Text>
              </Group>
            </Group>
          );
          return onEdit ? (
            <UnstyledButton
              key={`${bid.cycleId}:${bid.fpid}`}
              onClick={() => onEdit(bid.fpid)}
              aria-label={`${nameOf(bid.fpid)}: ${outcome}. Edit this bid's drop list`}
            >
              {row}
            </UnstyledButton>
          ) : (
            <div key={`${bid.cycleId}:${bid.fpid}`}>{row}</div>
          );
        })}
      </Stack>
    </Card>
  );
}
