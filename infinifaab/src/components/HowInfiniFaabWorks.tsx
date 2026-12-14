import type { GenericId as Id } from "convex/values";
import { Button, Card, Center, Loader, Modal, Stack, Text, Title } from "@mantine/core";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { usePlatformSyncStatus } from "@shared-core/usePlatformSyncStatus";
import { howItWorksSteps } from "../lib/howItWorks";

// The short how-it-works for a manager (story 109), from this league's own
// settings: close times, bid steps and its platform.
function HowItWorksSteps({ seasonId }: { seasonId: Id<"seasons"> }) {
  const settings = useAuctionSettings(seasonId);
  const sync = usePlatformSyncStatus(seasonId);
  if (settings === undefined || sync === undefined) {
    return (
      <Center py="md">
        <Loader size="sm" />
      </Center>
    );
  }
  const steps = howItWorksSteps(settings, sync.provider);
  return (
    <Stack gap="md">
      {steps.map((step, index) => (
        <div key={step.title}>
          <Text fw={700}>
            {index + 1}. {step.title}
          </Text>
          <Text size="sm" c="dimmed">
            {step.detail}
          </Text>
        </div>
      ))}
    </Stack>
  );
}

// Shown on the Dashboard right after a manager joins from an invite link.
export function WelcomeCard({
  seasonId,
  onDismiss,
}: {
  seasonId: Id<"seasons">;
  onDismiss: () => void;
}) {
  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Title order={5}>You're in. Here's how InfiniFaab works</Title>
        <HowItWorksSteps seasonId={seasonId} />
        <Button onClick={onDismiss} style={{ alignSelf: "flex-start" }}>
          Got it
        </Button>
      </Stack>
    </Card>
  );
}

// The same steps, any time after, from the Dashboard's link.
export function HowInfiniFaabWorksModal({
  seasonId,
  opened,
  onClose,
}: {
  seasonId: Id<"seasons">;
  opened: boolean;
  onClose: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title="How InfiniFaab works">
      {opened && <HowItWorksSteps seasonId={seasonId} />}
    </Modal>
  );
}
