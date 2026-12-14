import { useState } from "react";
import { Badge, Button, Card, Group, Stack, Text } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import type { WaiverSettingCheck } from "@shared-core/useWaiverSettingsCheck";
import { copyToClipboard } from "../../lib/clipboard";
import { formatShortDate, leagueRuleText } from "../../lib/setup";

// The league's "no platform waiver claims" rule in setup (story 88): the
// platform can't block claims while free agent adds stay open, so the
// commissioner posts this for the league. InfiniFaab can't see whether
// they did, so it's a check by hand.
export function LeagueRuleCard({
  setting,
  platform,
  postedAt,
  onPosted,
  saving,
}: {
  setting: WaiverSettingCheck;
  platform: string;
  postedAt: number | null;
  onPosted: (posted: boolean) => void;
  saving: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const text = leagueRuleText(platform, window.location.host);

  const handleCopy = async () => {
    if (await copyToClipboard(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <Card padding="md" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Text fw={600}>{setting.label}</Text>
          <Badge color={postedAt !== null ? "green" : "gray"} variant="light">
            {postedAt !== null ? "Checked" : "Check by hand"}
          </Badge>
        </Group>
        <Text size="sm" c="dimmed">
          {setting.why}
        </Text>
        <Card padding="sm" radius="md" withBorder>
          <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
            {text}
          </Text>
        </Card>
        {postedAt !== null ? (
          <Group gap="xs" wrap="nowrap" justify="space-between">
            <Text size="xs" c="dimmed">
              You checked this on {formatShortDate(postedAt)}. InfiniFaab can&apos;t read it, so it
              won&apos;t warn you if it changes.
            </Text>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              disabled={saving}
              onClick={() => onPosted(false)}
            >
              Undo
            </Button>
          </Group>
        ) : (
          <Group gap="xs">
            <Button
              size="xs"
              variant="light"
              leftSection={copied ? <Check size={14} /> : <Copy size={14} />}
              onClick={() => void handleCopy()}
            >
              {copied ? "Copied" : "Copy rule"}
            </Button>
            <Button size="xs" variant="light" loading={saving} onClick={() => onPosted(true)}>
              I&apos;ve posted it
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
