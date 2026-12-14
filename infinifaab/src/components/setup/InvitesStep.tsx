import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Badge, Button, Card, Center, Group, Loader, Stack, Text } from "@mantine/core";
import { Check, Copy, Share2 } from "lucide-react";
import { getErrorMessage } from "@shared/errors";
import { useCreateTeamInvite } from "@shared-core/useCreateTeamInvite";
import { useTeamInvites, type TeamInviteRow } from "@shared-core/useTeamInvites";
import { copyToClipboard } from "../../lib/clipboard";
import { inviteJoined, setupStepTitle } from "../../lib/setup";
import { SetupFooter, SetupStepHeader } from "./SetupChrome";
import type { SetupNav } from "./setupNav";

// Teams shown before "N more teams".
const FIRST_ROWS = 8;

function InviteSetupRow({
  row,
  onMakeLink,
  making,
}: {
  row: TeamInviteRow;
  onMakeLink: () => void;
  making: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const joinUrl = row.token ? `${window.location.origin}/join/${row.token}` : null;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const handleCopy = async () => {
    if (joinUrl && (await copyToClipboard(joinUrl))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleShare = async () => {
    if (!joinUrl) return;
    try {
      await navigator.share({
        title: "InfiniFaab invite",
        text: `Join ${row.teamName} on InfiniFaab`,
        url: joinUrl,
      });
    } catch {
      // Closed the share sheet - nothing to do.
    }
  };

  let action;
  if (row.isSelf) {
    action = (
      <Badge variant="light" color="blue">
        You
      </Badge>
    );
  } else if (row.members.length > 0) {
    action = (
      <Badge variant="light" color="green">
        Joined
      </Badge>
    );
  } else if (joinUrl) {
    action = (
      <Group gap={6} wrap="nowrap">
        {canShare && (
          <Button
            size="xs"
            variant="light"
            leftSection={<Share2 size={14} />}
            onClick={() => void handleShare()}
          >
            Share
          </Button>
        )}
        <Button
          size="xs"
          variant="light"
          leftSection={copied ? <Check size={14} /> : <Copy size={14} />}
          onClick={() => void handleCopy()}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      </Group>
    );
  } else {
    action = (
      <Button size="xs" variant="light" loading={making} onClick={onMakeLink}>
        Make link
      </Button>
    );
  }

  return (
    <Card padding="xs" radius="md">
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Text size="sm" fw={500} truncate>
          {row.teamName}
        </Text>
        {action}
      </Group>
    </Card>
  );
}

// Setup step 5 (story 88): one link per team to send its manager. Nothing
// here has to be finished: managers can join after the auction is on.
export function InvitesStep({
  seasonId,
  platform,
  nav,
}: {
  seasonId: Id<"seasons">;
  platform: string;
  nav: SetupNav;
}) {
  const invites = useTeamInvites(seasonId, true);
  const createInvite = useCreateTeamInvite();
  const [showAll, setShowAll] = useState(false);
  const [makingTeam, setMakingTeam] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleMakeLink = async (teamId: string) => {
    setMakingTeam(teamId);
    setError(null);
    try {
      await createInvite({ seasonId, teamId: teamId as Id<"seasonTeams"> });
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't make that link. Try again."));
    } finally {
      setMakingTeam(null);
    }
  };

  const rows = invites ?? [];
  const joined = rows.filter(inviteJoined).length;
  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS);

  return (
    <Stack gap="md">
      <SetupStepHeader
        step={5}
        title={setupStepTitle(5, platform)}
        subtitle="Each team gets its own link. Send it only to that team's manager: anyone who opens it can bid for that team."
        onSaveExit={() => void nav.exit(5)}
        saving={nav.saving}
      />

      {invites === undefined ? (
        <Center py="md">
          <Loader size="sm" />
        </Center>
      ) : (
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {joined} of {rows.length} joined
          </Text>
          {shown.map((row) => (
            <InviteSetupRow
              key={row.teamId}
              row={row}
              making={makingTeam === row.teamId}
              onMakeLink={() => void handleMakeLink(row.teamId)}
            />
          ))}
          {!showAll && rows.length > FIRST_ROWS && (
            <Button variant="subtle" size="xs" onClick={() => setShowAll(true)}>
              {rows.length - FIRST_ROWS} more teams
            </Button>
          )}
        </Stack>
      )}

      <Text size="sm" c="dimmed">
        You don&apos;t have to finish this now. Managers can join after the auction is on, and
        their links stay in Settings.
      </Text>

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}

      <SetupFooter
        onBack={() => nav.goTo(4)}
        primaryLabel="Continue"
        onPrimary={() => void nav.next(5)}
        loading={nav.saving}
      />
    </Stack>
  );
}
