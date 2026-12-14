import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { getErrorMessage } from "@shared/errors";
import { useRecheckPlatformSettings } from "@shared-core/useCommissionerSetup";
import {
  useWaiverSettingsCheck,
  WAIVER_PROVIDER_NAMES,
} from "@shared-core/useWaiverSettingsCheck";
import { formatClock } from "../../lib/setup";

// The commissioner's way back into setup from Settings (story 88), and the
// warning when the league's waiver settings on its platform drifted from
// InfiniFaab's recommendations (story 86's settings check) - for example
// someone turned FAAB off. Lists only the settings that need a change.
export function SetupGuideCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const check = useWaiverSettingsCheck(seasonId, true);
  const recheck = useRecheckPlatformSettings();
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (check === undefined) return null;
  const platform = check ? WAIVER_PROVIDER_NAMES[check.provider] : null;
  const toChange = check?.settings.filter((s) => s.status === "needsChange") ?? [];

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      const result = await recheck({ seasonId });
      setCheckedAt(result.checkedAt);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't check just now. Try again in a minute."));
    } finally {
      setChecking(false);
    }
  };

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
            {platform
              ? `Every ${platform} setting InfiniFaab can read matches.`
              : "Go back through the league's setup any time."}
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
                search={toChange.length > 0 ? { step: 2 } : {}}
                {...props}
              />
            )}
          >
            Open setup guide
          </Button>
          {check && (
            <Button size="xs" variant="subtle" loading={checking} onClick={() => void handleCheck()}>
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
