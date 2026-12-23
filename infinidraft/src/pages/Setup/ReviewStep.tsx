import { useMutation } from "convex/react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { SetupFooter, StepError } from "./SetupChrome";
import { useStepSave, type StepProps } from "./stepSave";
import { DRAFT_TYPE_LABEL, useSetupSummaries } from "./summaries";
import { leagueKindOf, type SetupStepId } from "./steps";

export function ReviewStep({
  league,
  header,
  onBack,
  onNext,
  onEdit,
}: StepProps & { onEdit: (step: SetupStepId) => void }) {
  const summaries = useSetupSummaries(league);
  const setStep = useMutation(api.infinidraft.draft.setup.setDraftSetupStep);
  const { saving, error, run } = useStepSave(onNext);
  const isAuction = (league.season.draftType ?? "auction") === "auction";
  const isKeeper = leagueKindOf(league.season) === "keeper";

  const rows: Array<{ label: string; value: string; step: SetupStepId }> = [
    { label: "League", value: summaries.basics ?? "", step: "type" },
    {
      label: "Draft",
      value: isAuction
        ? `Auction · $${league.season.salaryCap} each`
        : DRAFT_TYPE_LABEL[league.season.draftType ?? "auction"],
      step: isAuction ? "budget" : "draftType",
    },
    { label: "Roster", value: summaries.roster ?? "", step: "roster" },
    {
      label: isAuction ? "Nomination order" : "Draft order",
      value: summaries.order,
      step: "order",
    },
    { label: "Starts", value: summaries.start ?? "", step: "start" },
    ...(isKeeper
      ? [{ label: "Keepers", value: summaries.keepers ?? "", step: "pickKeepers" as const }]
      : []),
    ...(isAuction
      ? [{ label: "Strategy", value: summaries.strategy ?? "", step: "strategy" as const }]
      : []),
  ];

  return (
    <Stack gap="lg">
      {header("You're all set", "Everything here stays editable in Options.")}
      <div className={glass.card} style={{ padding: 12, gap: 4 }}>
        {rows.map((row) => (
          <Group key={row.label} justify="space-between" wrap="nowrap" py={6}>
            <Stack gap={0} style={{ minWidth: 0 }}>
              <span className={glass.sectionLabel}>{row.label}</span>
              <Text size="sm">{row.value}</Text>
            </Stack>
            <Button variant="subtle" size="xs" onClick={() => onEdit(row.step)}>
              Edit
            </Button>
          </Group>
        ))}
      </div>
      {summaries.keepersLeft > 0 && (
        <Text size="sm" c="dimmed">
          {summaries.keepersLeft === 1
            ? "1 team still needs keepers."
            : `${summaries.keepersLeft} teams still need keepers.`}{" "}
          You can finish them from Options before your draft.
        </Text>
      )}
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        primaryLabel="Open the draft"
        loading={saving}
        onPrimary={() =>
          void run(async () => {
            await setStep({
              seasonId: league.season._id,
              step: "review",
              completed: true,
            });
          })
        }
      />
    </Stack>
  );
}
