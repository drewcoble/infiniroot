import { useMemo, useState } from "react";
import { ActionIcon, Badge, Button, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import type { BidSheetPlayer } from "@shared-core/useBidSheet";
import { playerName } from "./playerNames";

// The bid sheet's drop list pieces (story 101): one bid's own ordered
// list, and the roster picker that adds a player to it (or, in the
// "fix your other bids" step, to another of your bids).

function rosterDetail(player: BidSheetPlayer | undefined): string | null {
  if (!player) return "No longer on your roster";
  if (player.reserve) {
    return [player.position, "IR · doesn't open a spot"].filter(Boolean).join(" · ");
  }
  return player.position;
}

interface DropListEditorProps {
  list: number[];
  rosterById: Map<number, BidSheetPlayer>;
  // For each listed player, your other bids that list them too.
  shared: Map<number, string[]>;
  disabled: boolean;
  onChange: (list: number[]) => void;
}

// Numbered rows, first choice first: name, position, the "Also on your X
// bid" callout, and move up / move down / remove.
export function DropListEditor({ list, rosterById, shared, disabled, onChange }: DropListEditorProps) {
  const move = (index: number, by: number) => {
    const next = [...list];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row!);
    onChange(next);
  };
  return (
    <Stack gap={6}>
      {list.map((fpid, index) => {
        const player = rosterById.get(fpid);
        const alsoOn = shared.get(fpid) ?? [];
        const detail = rosterDetail(player);
        return (
          <Paper key={fpid} withBorder radius="md" px="sm" py={6}>
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <Text fw={700} w={18} ta="right">
                {index + 1}
              </Text>
              <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600} truncate>
                  {playerName(rosterById, fpid)}
                </Text>
                {detail && (
                  <Text size="xs" c="dimmed">
                    {detail}
                  </Text>
                )}
                {alsoOn.length > 0 && (
                  <Text size="xs" c="yellow">
                    Also on your {alsoOn.join(" and ")} {alsoOn.length === 1 ? "bid" : "bids"}
                  </Text>
                )}
              </Stack>
              <Group gap={2} wrap="nowrap">
                <ActionIcon
                  variant="subtle"
                  aria-label={`Move ${playerName(rosterById, fpid)} up`}
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={16} />
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  aria-label={`Move ${playerName(rosterById, fpid)} down`}
                  disabled={disabled || index === list.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={16} />
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  color="red"
                  aria-label={`Remove ${playerName(rosterById, fpid)}`}
                  disabled={disabled}
                  onClick={() => onChange(list.filter((row) => row !== fpid))}
                >
                  <X size={16} />
                </ActionIcon>
              </Group>
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

interface RosterPickerProps {
  title: string;
  roster: BidSheetPlayer[];
  // Already on the list being added to.
  onList: Set<number>;
  onPick: (fpid: number) => void;
  onBack: () => void;
}

// Your roster with a search box; players already on the list show as such.
export function RosterPicker({ title, roster, onList, onPick, onBack }: RosterPickerProps) {
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return roster
      .filter((player) => !query || player.name.toLowerCase().includes(query))
      .sort((a, b) => Number(a.reserve) - Number(b.reserve) || a.name.localeCompare(b.name));
  }, [roster, search]);
  return (
    <Stack gap="sm">
      <Text fw={700}>{title}</Text>
      <TextInput
        placeholder="Search your roster"
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
        data-autofocus
      />
      <Stack gap={6} mah={360} style={{ overflowY: "auto" }}>
        {rows.length === 0 && (
          <Text size="sm" c="dimmed">
            No players on your roster match.
          </Text>
        )}
        {rows.map((player) => {
          const listed = onList.has(player.fpid);
          const detail = rosterDetail(player);
          return (
            <Paper key={player.fpid} withBorder radius="md" px="sm" py={6}>
              <Group gap="xs" wrap="nowrap">
                <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm" fw={600} truncate>
                    {player.name}
                  </Text>
                  {detail && (
                    <Text size="xs" c="dimmed">
                      {detail}
                    </Text>
                  )}
                </Stack>
                {listed ? (
                  <Badge variant="light" color="gray">
                    On your list
                  </Badge>
                ) : (
                  <Button size="xs" variant="light" onClick={() => onPick(player.fpid)}>
                    Add
                  </Button>
                )}
              </Group>
            </Paper>
          );
        })}
      </Stack>
      <Group justify="flex-end">
        <Button variant="subtle" onClick={onBack}>
          Back
        </Button>
      </Group>
    </Stack>
  );
}
