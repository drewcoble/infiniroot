import { Stepper, Text } from "@mantine/core";
import { SETUP_STEP_COUNT, setupStepTitle } from "../../lib/setup";

// Setup's steps as a rail down the left on a wider screen (story 88's
// desktop board). Step 1 is always done; a tap opens any later step.
export function SetupRail({
  step,
  platform,
  summaries,
  onStepClick,
}: {
  step: number;
  platform: string;
  // A line under each step, by step number.
  summaries: Partial<Record<number, string>>;
  onStepClick: (step: number) => void;
}) {
  const steps = Array.from({ length: SETUP_STEP_COUNT }, (_, i) => i + 1);
  return (
    <Stepper
      active={step - 1}
      orientation="vertical"
      size="sm"
      onStepClick={(index) => index > 0 && onStepClick(index + 1)}
      allowNextStepsSelect
    >
      {steps.map((n) => (
        <Stepper.Step
          key={n}
          label={setupStepTitle(n, platform)}
          description={
            summaries[n] ? (
              <Text size="xs" c="dimmed">
                {summaries[n]}
              </Text>
            ) : undefined
          }
        />
      ))}
    </Stepper>
  );
}
