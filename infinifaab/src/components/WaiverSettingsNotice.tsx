import type { GenericId as Id } from "convex/values";
import { Alert, Stack, Text } from "@mantine/core";
import {
  useWaiverSettingsCheck,
  WAIVER_PROVIDER_NAMES,
} from "@shared-core/useWaiverSettingsCheck";

// The commissioner's warning in Settings when the league's waiver settings
// on its platform drifted from what InfiniFaab recommends (story 86's
// settings check, convex/infinileague/auction/settingsCheck.ts) - for
// example someone turned FAAB off. Shows only the settings that need a
// change; nothing at all when every setting InfiniFaab can read is right.
export function WaiverSettingsNotice({
  seasonId,
  isCommissioner,
}: {
  seasonId: Id<"seasons">;
  isCommissioner: boolean;
}) {
  const check = useWaiverSettingsCheck(seasonId, isCommissioner);
  if (!check || check.needsChange === 0) return null;
  const provider = WAIVER_PROVIDER_NAMES[check.provider];
  const toChange = check.settings.filter((setting) => setting.status === "needsChange");

  return (
    <Alert
      color="yellow"
      variant="light"
      title={
        toChange.length === 1
          ? `A ${provider} waiver setting needs a change`
          : `${toChange.length} ${provider} waiver settings need a change`
      }
    >
      <Stack gap="xs">
        {toChange.map((setting) => (
          <Text key={setting.key} size="sm">
            <Text span fw={600} inherit>
              {setting.label}:
            </Text>{" "}
            {setting.current} on {provider}. Set it to {setting.recommended}. {setting.why}
          </Text>
        ))}
        <Text size="sm" c="dimmed">
          InfiniFaab checks {provider}'s settings every 30 minutes, right before each close and
          when a run opens.
        </Text>
      </Stack>
    </Alert>
  );
}
