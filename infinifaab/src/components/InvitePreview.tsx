import { Alert, Card, Center, Loader, Stack, Text, Title } from "@mantine/core";
import { useInvitePreview } from "@shared-core/useInvitePreview";

// Above the sign-in panel on an invite link (story 109): the league and
// team the link is for, so a manager who's never seen InfiniFaab knows what
// they're signing in to. The backend returns only those two names.
export function InvitePreview({ token }: { token: string }) {
  const preview = useInvitePreview(token);

  if (preview === undefined) {
    return (
      <Center py="sm">
        <Loader size="sm" />
      </Center>
    );
  }

  if (!preview.valid) {
    return (
      <Alert color="red" variant="light" title="This invite link isn't valid">
        It may have been replaced or turned off. Ask your commissioner for a new one.
      </Alert>
    );
  }

  return (
    <Card padding="md" radius="md">
      <Stack gap={4}>
        <Text size="sm" c="dimmed">
          You're invited to run
        </Text>
        <Title order={4}>{preview.teamName}</Title>
        <Text size="sm">
          in <b>{preview.leagueName}</b> on InfiniFaab, where your league bids on waiver
          players. Sign in or create an account to join.
        </Text>
      </Stack>
    </Card>
  );
}
