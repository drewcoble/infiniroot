import { useState } from "react";
import { useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { Button, Group, Stack, Switch, Text } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import { api } from "@infinidata/api";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { copyToClipboard } from "../lib/clipboard";

// The commissioner's public switch (convex/infiniyoffs/leagues.ts's
// setPublic): any link into the league works without signing in.
export function PublicCard({ seasonId, isPublic }: { seasonId: Id<"seasons">; isPublic: boolean }) {
  const setPublic = useMutation(api.infiniyoffs.leagues.setPublic);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (await copyToClipboard(`${window.location.origin}/league/${seasonId}`)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className={glass.card}>
      <Stack gap="sm" p={4}>
        <Group justify="space-between" wrap="nowrap">
          <span className={glass.sectionLabel}>Public</span>
          <Switch
            aria-label="Public"
            checked={isPublic}
            onChange={(event) =>
              void setPublic({ seasonId, isPublic: event.currentTarget.checked })
            }
          />
        </Group>
        <Text size="sm" c="dimmed">
          Anyone with a link to this league can view it without signing in.
        </Text>
        {isPublic && (
          <Button
            leftSection={copied ? <Check size={16} /> : <Copy size={16} />}
            onClick={() => void copy()}
          >
            {copied ? "Copied" : "Copy link"}
          </Button>
        )}
      </Stack>
    </div>
  );
}
