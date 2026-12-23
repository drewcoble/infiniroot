import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import {
  Button,
  Card,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { getErrorMessage } from "@shared/errors";
import {
  formatDraftStart,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from "../../../lib/draftStart";

interface DraftStartCardProps {
  seasonId: Id<"seasons">;
  scheduledStartAt: number | undefined;
  isStarted: boolean;
  // A draft mirrored live from Sleeper or Yahoo starts when the platform's
  // draft does, so it takes no start time here.
  isLiveSynced: boolean;
}

type Mode = "set" | "later";

// When the draft starts (story 490). There's no Start Draft button: the
// draft starts at its set time, or on the first real pick if that comes
// first. Only two choices, per the setup design (S09) and Drew: a set time,
// or set it later. The first-pick start isn't offered or explained here.
export function DraftStartCard({
  seasonId,
  scheduledStartAt,
  isStarted,
  isLiveSynced,
}: DraftStartCardProps) {
  const setDraftStartTime = useMutation(
    api.infinidraft.draft.lifecycle.setDraftStartTime,
  );
  const [mode, setMode] = useState<Mode>(
    scheduledStartAt !== undefined ? "set" : "later",
  );
  const [value, setValue] = useState(
    scheduledStartAt !== undefined ? toDateTimeLocalValue(scheduledStartAt) : "",
  );
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Follow the saved time when it changes elsewhere.
  useEffect(() => {
    setMode(scheduledStartAt !== undefined ? "set" : "later");
    setValue(
      scheduledStartAt !== undefined ? toDateTimeLocalValue(scheduledStartAt) : "",
    );
  }, [scheduledStartAt]);

  if (isStarted || isLiveSynced) {
    return null;
  }

  const save = async (startAt: number | null) => {
    setIsSaving(true);
    setError(null);
    try {
      await setDraftStartTime({ seasonId, startAt });
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save the start time."));
      // Show the saved state again, not the choice that failed.
      setMode(scheduledStartAt !== undefined ? "set" : "later");
    } finally {
      setIsSaving(false);
    }
  };

  const handleModeChange = (next: string) => {
    const nextMode = next as Mode;
    setMode(nextMode);
    setError(null);
    // "Set time later" clears a saved time right away.
    if (nextMode === "later" && scheduledStartAt !== undefined) {
      void save(null);
    }
  };

  const picked = fromDateTimeLocalValue(value);
  const unchanged = picked !== null && picked === scheduledStartAt;

  return (
    <Card padding="md">
      <Stack gap="sm">
        <Title order={5}>Draft start</Title>
        <SegmentedControl
          value={mode}
          onChange={handleModeChange}
          data={[
            { label: "At a set time", value: "set" },
            { label: "Set time later", value: "later" },
          ]}
          disabled={isSaving}
        />
        {mode === "set" && (
          <Group align="flex-end" gap="sm">
            <TextInput
              type="datetime-local"
              label="Date and time"
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
              style={{ flex: 1 }}
            />
            <Button
              onClick={() => picked !== null && void save(picked)}
              disabled={picked === null || unchanged}
              loading={isSaving}
            >
              Save
            </Button>
          </Group>
        )}
        {scheduledStartAt !== undefined && (
          <Text size="sm" c="dimmed">
            Starts {formatDraftStart(scheduledStartAt)}
          </Text>
        )}
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
      </Stack>
    </Card>
  );
}
