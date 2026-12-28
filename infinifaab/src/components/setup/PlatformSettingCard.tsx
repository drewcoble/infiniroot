import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  List,
  Popover,
  Stack,
  Text,
} from "@mantine/core";
import { Check, CircleHelp, ExternalLink } from "lucide-react";
import type { WaiverSettingCheck } from "@shared-core/useWaiverSettingsCheck";
import { formatShortDate } from "../../lib/setup";

// Where the setting lives on the platform. Yahoo's path is the one
// commissioners use; the others point at the league's settings.
function changeSteps(platform: string, label: string, recommended: string): string[] {
  const open =
    platform === "Yahoo"
      ? "Open your league on Yahoo and go to Commissioner Tools, then Edit League Settings."
      : `Open your league's settings on ${platform}.`;
  return [
    open,
    `Find ${label} and pick ${recommended}.`,
    `Save on ${platform}, then come back and tap I've changed it.`,
  ];
}

function ChangeHelp({
  platform,
  setting,
}: {
  platform: string;
  setting: WaiverSettingCheck;
}) {
  return (
    <Popover width={300} position="bottom-end" withArrow shadow="md">
      <Popover.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`How to change ${setting.label}`}>
          <CircleHelp size={18} />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={6}>
          <Text size="sm" fw={600}>
            Change it on {platform}
          </Text>
          <List type="ordered" size="sm" spacing={4}>
            {changeSteps(platform, setting.label, setting.recommended).map((line) => (
              <List.Item key={line}>{line}</List.Item>
            ))}
          </List>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

export interface RecheckView {
  // This card's setting was read again since the commissioner opened the
  // step (I've changed it, or Check again).
  rechecked: boolean;
  checking: boolean;
  onRecheck: () => void;
}

// One platform waiver setting in setup's step 2 (story 88): what to set it
// to, what the platform shows now, and why. A setting that needs a change
// gets "I've changed it", which reads the platform again; one InfiniFaab
// can't read gets "I've checked it" instead.
export function PlatformSettingCard({
  setting,
  platform,
  settingsUrl,
  recheck,
  handCheckedAt,
  onHandCheck,
  saving,
}: {
  setting: WaiverSettingCheck;
  platform: string;
  settingsUrl: string | null;
  recheck: RecheckView;
  // When the commissioner checked a setting InfiniFaab can't read; null if
  // they haven't.
  handCheckedAt: number | null;
  onHandCheck: (checked: boolean) => void;
  saving: boolean;
}) {
  const needsChange = setting.status === "needsChange";
  const byHand = setting.status === "confirmByHand";

  return (
    <Card padding="md" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Text fw={600}>{setting.label}</Text>
          <Group gap={4} wrap="nowrap">
            {needsChange && (
              <Badge color="yellow" variant="light">
                Change
              </Badge>
            )}
            {byHand && (
              <Badge color={handCheckedAt !== null ? "green" : "gray"} variant="light">
                {handCheckedAt !== null ? "Checked" : "Check by hand"}
              </Badge>
            )}
            {setting.status === "ok" && (
              <Badge color="green" variant="light" leftSection={<Check size={12} />}>
                Matches
              </Badge>
            )}
            {needsChange && <ChangeHelp platform={platform} setting={setting} />}
          </Group>
        </Group>

        <Group gap="lg" wrap="wrap">
          <Stack gap={0}>
            <Text size="xs" c="dimmed">
              Set to
            </Text>
            <Text size="sm" fw={500}>
              {setting.recommended}
            </Text>
          </Stack>
          {setting.current !== null && (
            <Stack gap={0}>
              <Text size="xs" c="dimmed">
                {platform} now
              </Text>
              <Text size="sm" fw={500} {...(needsChange ? { c: "yellow" } : {})}>
                {setting.current}
              </Text>
            </Stack>
          )}
        </Group>

        <Text size="sm" c="dimmed">
          {setting.why}
        </Text>

        {setting.status === "ok" && recheck.rechecked && (
          <Text size="sm" c="green">
            Updated just now.
          </Text>
        )}

        {needsChange && recheck.rechecked && !recheck.checking && (
          <Alert color="yellow" variant="light">
            <Stack gap={6}>
              <Text size="sm">
                {platform} still shows {setting.current}. Changes can take a minute to show up.
                Check again, or keep going and come back to it. You can still turn the auction on
                with this unchanged.
              </Text>
              <Group>
                <Button size="xs" variant="light" onClick={recheck.onRecheck}>
                  Check again
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {needsChange && !recheck.rechecked && (
          <Group gap="xs">
            <Button size="xs" loading={recheck.checking} onClick={recheck.onRecheck}>
              I&apos;ve changed it
            </Button>
            {settingsUrl && (
              <Anchor href={settingsUrl} target="_blank" rel="noreferrer" size="sm">
                <Group gap={4} wrap="nowrap">
                  Open league on {platform}
                  <ExternalLink size={14} />
                </Group>
              </Anchor>
            )}
          </Group>
        )}
        {needsChange && recheck.rechecked && recheck.checking && (
          <Text size="sm" c="dimmed">
            Checking {platform}…
          </Text>
        )}

        {byHand &&
          (handCheckedAt !== null ? (
            <Group gap="xs" wrap="nowrap" justify="space-between">
              <Text size="xs" c="dimmed">
                You checked this on {formatShortDate(handCheckedAt)}. InfiniFaab can&apos;t read
                it, so it won&apos;t warn you if it changes.
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                disabled={saving}
                onClick={() => onHandCheck(false)}
              >
                Undo
              </Button>
            </Group>
          ) : (
            <Group gap="xs">
              <Button size="xs" variant="light" loading={saving} onClick={() => onHandCheck(true)}>
                I&apos;ve checked it
              </Button>
              {settingsUrl && (
                <Anchor href={settingsUrl} target="_blank" rel="noreferrer" size="sm">
                  <Group gap={4} wrap="nowrap">
                    Open league on {platform}
                    <ExternalLink size={14} />
                  </Group>
                </Anchor>
              )}
            </Group>
          ))}
      </Stack>
    </Card>
  );
}
