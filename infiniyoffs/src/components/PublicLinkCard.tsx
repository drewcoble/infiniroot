import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { Button, Group, Loader, Stack, Text } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import { api } from "@infinidata/api";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { copyToClipboard } from "../lib/clipboard";

// The commissioner's public link (convex/infiniyoffs/members.ts): view-only,
// no sign-in. A new link or turning it off cuts off everyone using the old one.
export function PublicLinkCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const token = useQuery(api.infiniyoffs.members.getPublicLink, { seasonId });
  const createLink = useMutation(api.infiniyoffs.members.createPublicLink);
  const revokeLink = useMutation(api.infiniyoffs.members.revokePublicLink);
  const [copied, setCopied] = useState(false);

  const url = token ? `${window.location.origin}/watch/${token}` : null;
  const copy = async () => {
    if (url && (await copyToClipboard(url))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className={glass.card}>
      <Stack gap="sm" p={4}>
        <span className={glass.sectionLabel}>Public link</span>
        <Text size="sm" c="dimmed">
          Anyone with this link can view the league without signing in.
        </Text>
        {token === undefined ? (
          <Loader size="sm" />
        ) : url ? (
          <Group gap="xs" wrap="nowrap">
            <Button
              style={{ flex: 1 }}
              leftSection={copied ? <Check size={16} /> : <Copy size={16} />}
              onClick={() => void copy()}
            >
              {copied ? "Copied" : "Copy link"}
            </Button>
            <Button variant="default" onClick={() => void createLink({ seasonId })}>
              New link
            </Button>
            <Button variant="subtle" color="red" onClick={() => void revokeLink({ seasonId })}>
              Turn off
            </Button>
          </Group>
        ) : (
          <Button onClick={() => void createLink({ seasonId })}>Create link</Button>
        )}
      </Stack>
    </div>
  );
}
