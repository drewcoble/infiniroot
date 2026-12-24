import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Alert, Button, Group, List, Loader, Modal, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import classes from "./Options.module.css";

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // Convex wraps server errors as "[CONVEX ...] Uncaught Error: <message>".
  return message.replace(/^[\s\S]*Uncaught Error:\s*/, "").split("\n")[0] ?? message;
}

// Story 492 (design D20): the commissioner ends the draft with spots still
// empty. Options is commissioner only, so this is the one place End draft
// lives. A draft that was ended early shows Reopen here instead.
export function EndDraftSection({
  seasonId,
  draftStatus,
  endedAt,
}: {
  seasonId: Id<"seasons">;
  draftStatus: "pre_draft" | "in_progress" | "complete";
  endedAt: number | undefined;
}) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endDraft = useMutation(api.infinidraft.draft.lifecycle.endDraft);
  const reopenDraft = useMutation(api.infinidraft.draft.lifecycle.reopenDraft);
  const ended = endedAt !== undefined;
  const preview = useQuery(
    api.infinidraft.draft.lifecycle.getEndDraftPreview,
    confirming || ended ? { seasonId } : "skip",
  );

  if (draftStatus !== "in_progress" && !ended) return null;

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      after?.();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap={8}>
      <span className={glass.sectionLabel} style={{ marginLeft: 4 }}>
        End of draft
      </span>
      <div className={glass.card} style={{ padding: 0, gap: 0 }}>
        <Group className={`${classes.row}`} justify="space-between" wrap="nowrap" gap="sm">
          <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm">{ended ? "Draft ended early" : "End draft"}</Text>
            <Text size="xs" c="dimmed">
              {ended
                ? preview
                  ? `You ended it at ${preview.filled} of ${preview.total} spots. Reopen it as long as no picks were added after.`
                  : "Reopen it as long as no picks were added after."
                : "Finish now, even with spots still empty. Only you see this."}
            </Text>
          </Stack>
          {ended ? (
            <Button
              size="xs"
              variant="default"
              loading={busy}
              onClick={() => void run(() => reopenDraft({ seasonId }))}
            >
              Reopen
            </Button>
          ) : (
            <Button size="xs" color="red" variant="light" onClick={() => setConfirming(true)}>
              End draft
            </Button>
          )}
        </Group>
      </div>
      {error && !confirming && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}
      <Modal
        opened={confirming}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        title="End the draft now?"
        centered
        size="sm"
      >
        {preview === undefined ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        ) : (
          <Stack gap="md">
            <Group gap={8} align="baseline">
              <Text fz={36} fw={700} lh={1}>
                {preview.filled}
              </Text>
              <Text size="sm" c="dimmed">
                of {preview.total} spots filled
              </Text>
            </Group>
            {preview.empty > 0 && (
              <Text size="sm">
                {preview.empty} {preview.empty === 1 ? "spot is" : "spots are"} still empty, across{" "}
                {preview.teamsWithEmptySpots} {preview.teamsWithEmptySpots === 1 ? "team" : "teams"}.
              </Text>
            )}
            <List size="sm" spacing={4}>
              <List.Item>The clock and autopick stop.</List.Item>
              <List.Item>Everyone gets the report card from the picks made.</List.Item>
              <List.Item>You can reopen it, as long as no picks are added after.</List.Item>
            </List>
            {error && (
              <Alert color="red" variant="light">
                {error}
              </Alert>
            )}
            <Group justify="flex-end" gap="sm">
              <Button
                variant="default"
                onClick={() => {
                  setConfirming(false);
                  setError(null);
                }}
              >
                Keep drafting
              </Button>
              <Button
                color="red"
                loading={busy}
                onClick={() =>
                  void run(
                    () => endDraft({ seasonId }),
                    () => {
                      setConfirming(false);
                      void navigate({ to: "/league/$leagueId/draft", params: { leagueId: seasonId } });
                    },
                  )
                }
              >
                End draft
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
