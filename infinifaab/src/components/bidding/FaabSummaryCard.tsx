import type { ReactNode } from "react";
import { ActionIcon, Card, Group, Popover, SimpleGrid, Stack, Text } from "@mantine/core";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import type { MyDropList } from "@shared-core/useBidSheet";

function Figure({
  amount,
  label,
  color,
  extra,
}: {
  amount: number;
  label: string;
  color?: string;
  extra?: ReactNode;
}) {
  return (
    <Stack gap={2}>
      <Text fw={700} fz={20} {...(color ? { c: color } : {})}>
        ${amount}
      </Text>
      <Group gap={4} wrap="nowrap" align="center">
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        {extra}
      </Group>
    </Stack>
  );
}

// The Bids tab's "Your FAAB" card (story 102): FAAB remaining, the maxes on
// the bids you're winning (held until bidding closes), and what's left to
// bid with. Your own team only.
export function FaabSummaryCard({ team, showTeamName }: { team: MyDropList; showTeamName: boolean }) {
  const power = Math.max(0, team.faabRemaining - team.winningMaxTotal);
  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Group justify="space-between" align="baseline">
          <span className={glass.sectionLabel}>Your FAAB</span>
          {showTeamName && (
            <Text size="xs" c="dimmed">
              {team.teamName}
            </Text>
          )}
        </Group>
        <SimpleGrid cols={3} spacing="xs">
          <Figure amount={team.faabRemaining} label="FAAB remaining" />
          <Figure amount={team.winningMaxTotal} label="in max bids you're winning" />
          <Figure
            amount={power}
            label="bidding power"
            color="green"
            extra={
              <Popover width={260} position="bottom-end" withArrow>
                <Popover.Target>
                  <ActionIcon
                    size={16}
                    radius="xl"
                    variant="default"
                    aria-label="What is bidding power?"
                  >
                    <Text fz={11} fw={700} lh={1}>
                      ?
                    </Text>
                  </ActionIcon>
                </Popover.Target>
                <Popover.Dropdown>
                  <Text size="sm">
                    Bidding power is your FAAB remaining minus the max bids you&apos;re winning.
                    Those maxes stay held until bidding closes, so this is the most you can put on
                    a new bid. If you&apos;re outbid, that max comes back.
                  </Text>
                </Popover.Dropdown>
              </Popover>
            }
          />
        </SimpleGrid>
        {team.flaggedMaxTotal > 0 && (
          <Text size="xs" c="dimmed">
            The ${team.winningMaxTotal} includes ${team.flaggedMaxTotal} on{" "}
            {team.bids.filter((bid) => bid.leading && bid.shortDrop).length === 1
              ? "a flagged bid"
              : "flagged bids"}
            . It counts against your bidding power until bidding closes.
          </Text>
        )}
      </Stack>
    </Card>
  );
}
