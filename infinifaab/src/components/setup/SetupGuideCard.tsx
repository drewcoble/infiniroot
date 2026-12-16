import type { GenericId as Id } from "convex/values";
import { Alert, Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import {
  useWaiverSettingsCheck,
  WAIVER_PROVIDER_NAMES,
} from "@shared-core/useWaiverSettingsCheck";
import { formatClock, platformReadState, setupGuideStatusText } from "../../lib/setup";
import { usePlatformRead } from "./usePlatformRead";

// The commissioner's way back into setup from Settings (story 88), and the
// warning when the league's waiver settings on its platform drifted from
// InfiniFaab's recommendations (story 86's settings check) - for example
// someone turned FAAB off. Lists only the settings that need a change.
// It says everything matches only once the platform has been read (story
// 307), and reads it straight away if it never has been.
export function SetupGuideCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const check = useWaiverSettingsCheck(seasonId, true);
  const platform = check ? WAIVER_PROVIDER_NAMES[check.provider] : null;
  const { checking, checkedAt, error, read } = usePlatformRead(
    seasonId,
    platform,
    check !== undefined && check !== null && check.readAt === null,
    check?.readAt,
  );

  if (check === undefined) return null;
  const toChange = check?.settings.filter((s) => s.status === "needsChange") ?? [];
  const readState = platformReadState(check, checking);

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Group gap="xs">
          <Title order={5}>Setup guide</Title>
          {toChange.length > 0 && (
            <Badge color="yellow" variant="light">
              {toChange.length} to fix
            </Badge>
          )}
        </Group>
        {toChange.length > 0 ? (
          <Stack gap={6}>
            {toChange.map((setting) => (
              <Text key={setting.key} size="sm">
                <Text span fw={600} inherit>
                  {setting.label}:
                </Text>{" "}
                {setting.current} on {platform}. Set it to {setting.recommended}. {setting.why}
              </Text>
            ))}
            <Text size="xs" c="dimmed">
              InfiniFaab checks {platform}&apos;s settings every 30 minutes, right before each
              close and when a run opens.
            </Text>
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            {setupGuideStatusText(platform, readState)}
          </Text>
        )}
        {checkedAt !== null && (
          <Text size="xs" c="dimmed">
            Checked against {platform} {formatClock(checkedAt)}.
          </Text>
        )}
        <Group gap="xs">
          <Button
            size="xs"
            variant="light"
            renderRoot={(props) => (
              <Link
                to="/league/$leagueId/setup"
                params={{ leagueId: seasonId }}
                search={toChange.length > 0 || readState === "notRead" ? { step: 2 } : {}}
                {...props}
              />
            )}
          >
            Open setup guide
          </Button>
          {check && (
            <Button size="xs" variant="subtle" loading={checking} onClick={() => void read()}>
              Check again
            </Button>
          )}
        </Group>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
      </Stack>
    </Card>
  );
}
