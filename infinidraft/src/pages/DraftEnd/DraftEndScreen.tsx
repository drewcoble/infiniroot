import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { DraftReportCard } from "../DraftReportCard";

// Story 493: what the Draft tab shows once the draft is over (every spot
// filled, or the commissioner's End draft). The same report card as the
// shareable page, with a Share button and the InfiniLeague card added
// (Drew, Dec 24), and a Reopen banner for a commissioner who ended it
// early.
export function DraftEndScreen({
  seasonId,
  endedAt,
  canManage,
}: {
  seasonId: Id<"seasons">;
  endedAt: number | undefined;
  canManage: boolean;
}) {
  const ended = endedAt !== undefined;
  const preview = useQuery(
    api.infinidraft.draft.lifecycle.getEndDraftPreview,
    ended && canManage ? { seasonId } : "skip",
  );
  const reopenDraft = useMutation(api.infinidraft.draft.lifecycle.reopenDraft);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);

  const reopen = async () => {
    setReopening(true);
    setReopenError(null);
    try {
      await reopenDraft({ seasonId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setReopenError(message.replace(/^[\s\S]*Uncaught Error:\s*/, "").split("\n")[0] ?? message);
    } finally {
      setReopening(false);
    }
  };

  return (
    <Stack gap="md">
      {ended && canManage && preview && (
        <div className={glass.card} style={{ padding: 14 }}>
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Text size="sm">
              You ended the draft at {preview.filled} of {preview.total} spots.
            </Text>
            <Button size="xs" variant="default" loading={reopening} onClick={() => void reopen()}>
              Reopen
            </Button>
          </Group>
          {reopenError && (
            <Alert color="red" variant="light" mt="xs">
              {reopenError}
            </Alert>
          )}
        </div>
      )}
      <DraftReportCard seasonId={seasonId} inApp />
    </Stack>
  );
}
