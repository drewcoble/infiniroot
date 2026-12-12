import { Modal, Stack, Text } from "@mantine/core";

interface HowTiesWorkProps {
  opened: boolean;
  onClose: () => void;
}

const STEPS: Array<[string, string]> = [
  ["Same max? First bid wins", "The team that reached that amount first keeps the lead."],
  [
    "Matched? You're not winning yet",
    "Raise $1, or apply your waiver spot to lead at the same price. Either one gives you the lead.",
  ],
  [
    "The old leader can answer",
    "With a raise, or with their own waiver if their spot is ahead of yours.",
  ],
  [
    "One waiver at a time",
    "It goes on one winning bid, in any run, and stays there. Outbid: use it on another player. Win: you drop to the bottom of the waiver order.",
  ],
];

// The one tie rule every league uses (story 118) - linked from Settings.
export function HowTiesWork({ opened, onClose }: HowTiesWorkProps) {
  return (
    <Modal opened={opened} onClose={onClose} title="How ties work">
      <Stack gap="md">
        {STEPS.map(([title, detail], index) => (
          <div key={title}>
            <Text fw={700}>
              {index + 1}. {title}
            </Text>
            <Text size="sm" c="dimmed">
              {detail}
            </Text>
          </div>
        ))}
      </Stack>
    </Modal>
  );
}
