import { useState } from "react";
import { useMutation } from "convex/react";
import { Stack, Text, TextInput } from "@mantine/core";
import { api } from "@infinidata/api";
import {
  formatDraftStart,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from "../../lib/draftStart";
import { ChoiceList, SetupFooter, StepError } from "./SetupChrome";
import { useStepSave, type StepProps } from "./stepSave";

type StartMode = "set" | "later";

// When the draft starts (design S09, story 490's rules): only "At a set
// time" or "Set time later" (Drew, Dec 22) - the first-pick start isn't
// offered or explained here.
export function StartStep({ league, header, onBack, onNext }: StepProps) {
  const saved = league.season.draftScheduledStartAt;
  const liveSynced = !!(
    league.season.sleeperSyncEnabled || league.season.yahooSyncEnabled
  );
  const [mode, setMode] = useState<StartMode>(saved !== undefined ? "set" : "later");
  const [value, setValue] = useState(
    saved !== undefined ? toDateTimeLocalValue(saved) : "",
  );
  const setDraftStartTime = useMutation(
    api.infinidraft.draft.lifecycle.setDraftStartTime,
  );
  const { saving, error, run } = useStepSave(onNext);
  const picked = fromDateTimeLocalValue(value);

  if (liveSynced) {
    return (
      <Stack gap="lg">
        {header("When does the draft start?")}
        <Text size="sm" c="dimmed">
          This draft follows your league's live draft on{" "}
          {league.provider ?? "your platform"}, so it starts when that one does.
        </Text>
        <SetupFooter onBack={onBack} onPrimary={onNext} />
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      {header(
        "When does the draft start?",
        "Optional. You can set this later in Options.",
      )}
      <ChoiceList
        label="Draft start"
        value={mode}
        onChange={setMode}
        options={[
          {
            value: "set",
            title: "At a set time",
            description: "The draft and its clock start on their own.",
          },
          {
            value: "later",
            title: "Set time later",
            description: "Add it in Options whenever you know.",
          },
        ]}
      />
      {mode === "set" && (
        <TextInput
          type="datetime-local"
          label="Date and time"
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          description={picked !== null ? formatDraftStart(picked) : undefined}
        />
      )}
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={mode === "set" && picked === null}
        onPrimary={() =>
          void run(async () => {
            if (mode === "set" && picked !== null && picked !== saved) {
              await setDraftStartTime({
                seasonId: league.season._id,
                startAt: picked,
              });
            }
            if (mode === "later" && saved !== undefined) {
              await setDraftStartTime({ seasonId: league.season._id, startAt: null });
            }
          })
        }
      />
    </Stack>
  );
}
