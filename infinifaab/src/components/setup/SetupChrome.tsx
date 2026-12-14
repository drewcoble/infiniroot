import type { ReactNode } from "react";
import { Box, Button, Group, Progress, Stack, Text, Title } from "@mantine/core";
import { glassClasses } from "@shared/glassClasses";
import { SETUP_STEP_COUNT } from "../../lib/setup";

// Story 88's setup flow: the top of each step - which step it is, a bar
// for how far along setup is, and Save and exit - then the step's title.
export function SetupStepHeader({
  step,
  title,
  subtitle,
  onSaveExit,
  saving,
}: {
  step: number;
  title: string;
  subtitle?: ReactNode;
  onSaveExit: () => void;
  saving: boolean;
}) {
  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" c="dimmed">
          Step {step} of {SETUP_STEP_COUNT}
        </Text>
        <Button size="compact-sm" variant="subtle" loading={saving} onClick={onSaveExit}>
          Save and exit
        </Button>
      </Group>
      {/* The desktop rail (SetupRail) shows progress there instead. */}
      <Box hiddenFrom="sm">
        <Progress value={(step / SETUP_STEP_COUNT) * 100} size="sm" radius="xl" />
      </Box>
      <Title order={3}>{title}</Title>
      {subtitle && (
        <Text size="sm" c="dimmed">
          {subtitle}
        </Text>
      )}
    </Stack>
  );
}

// The step's Back and main button, in a glass bar that stays at the bottom
// of the screen while the step scrolls.
export function SetupFooter({
  onBack,
  primaryLabel,
  onPrimary,
  loading,
  disabled,
  primaryColor,
}: {
  onBack?: () => void;
  primaryLabel: string;
  onPrimary: () => void;
  loading?: boolean;
  disabled?: boolean;
  primaryColor?: string;
}) {
  return (
    <Box
      className={glassClasses.bar}
      p="sm"
      style={{
        position: "sticky",
        bottom: "calc(12px + env(safe-area-inset-bottom))",
        borderRadius: "var(--mantine-radius-lg)",
        zIndex: 5,
      }}
    >
      <Group justify="space-between" wrap="nowrap">
        {onBack ? (
          <Button variant="default" onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Button
          onClick={onPrimary}
          loading={loading ?? false}
          disabled={disabled ?? false}
          {...(primaryColor ? { color: primaryColor } : {})}
        >
          {primaryLabel}
        </Button>
      </Group>
    </Box>
  );
}
