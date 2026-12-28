import { useContext, type ReactNode } from "react";
import { SetupEditingContext } from "./setupEditing";
import {
  Badge,
  Box,
  Button,
  Group,
  Progress,
  Stack,
  Stepper,
  Text,
  Title,
} from "@mantine/core";
import { glassClasses } from "@shared/glassClasses";
import classes from "./Setup.module.css";
import {
  SECTION_TITLES,
  type SetupSectionId,
} from "./steps";

// Story 473's setup flow chrome: which step it is, how far along setup is,
// Save and exit, then the step's question.
export function SetupStepHeader({
  sectionNumber,
  sectionCount,
  section,
  title,
  subtitle,
  onSaveExit,
}: {
  // Left out before the league exists, when how many sections it will
  // have isn't known yet.
  sectionNumber?: number | undefined;
  sectionCount?: number | undefined;
  section: SetupSectionId;
  title: string;
  subtitle?: ReactNode;
  onSaveExit?: (() => void) | undefined;
}) {
  const editing = useContext(SetupEditingContext);
  const showProgress = !editing && sectionNumber !== undefined && sectionCount !== undefined;
  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" c="dimmed">
          {editing
            ? "Options"
            : sectionNumber !== undefined && sectionCount !== undefined
              ? `Step ${sectionNumber} of ${sectionCount} · ${SECTION_TITLES[section]}`
              : SECTION_TITLES[section]}
        </Text>
        {onSaveExit && (
          <Button size="compact-sm" variant="subtle" onClick={onSaveExit}>
            {editing ? "Cancel" : "Save and exit"}
          </Button>
        )}
      </Group>
      {/* The desktop rail (SetupRail) shows progress there instead. */}
      {showProgress && (
      <Box hiddenFrom="md">
        <Progress
          value={(sectionNumber / sectionCount) * 100}
          size="sm"
          radius="xl"
          aria-label="Setup progress"
        />
      </Box>
      )}
      <Title order={2}>{title}</Title>
      {subtitle && (
        <Text size="sm" c="dimmed">
          {subtitle}
        </Text>
      )}
    </Stack>
  );
}

// Back and the step's main button, in a glass bar that stays at the bottom
// of the screen while the step scrolls.
export function SetupFooter({
  onBack,
  primaryLabel = "Next",
  onPrimary,
  loading,
  disabled,
}: {
  onBack?: (() => void) | undefined;
  primaryLabel?: string;
  onPrimary: () => void;
  loading?: boolean;
  disabled?: boolean;
}) {
  const editing = useContext(SetupEditingContext);
  return (
    <Box className={`${glassClasses.bar} ${classes.footer}`} p="sm">
      <Group justify="space-between" wrap="nowrap">
        {onBack && !editing ? (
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
        >
          {editing ? "Save" : primaryLabel}
        </Button>
      </Group>
    </Box>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  title: string;
  description?: string;
  // e.g. "From Sleeper" when the import picked this one.
  badge?: string | undefined;
  // A small visual under the description (e.g. a snake preset's rounds).
  extra?: ReactNode;
}

// One-of-several choice cards (a radio group), the design's main control.
export function ChoiceList<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ChoiceOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <Stack gap="sm" role="radiogroup" aria-label={label}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`${classes.choice} ${selected ? classes.choiceSelected : ""}`}
            onClick={() => onChange(option.value)}
          >
            <span className={classes.choiceText}>
              <span className={classes.choiceTitle}>
                {option.title}
                {option.badge && (
                  <Badge ml={8} size="xs" variant="light" component="span">
                    {option.badge}
                  </Badge>
                )}
              </span>
              {option.description && (
                <span className={classes.choiceDescription}>
                  {option.description}
                </span>
              )}
              {option.extra}
            </span>
            <span className={classes.radio} aria-hidden="true" />
          </button>
        );
      })}
    </Stack>
  );
}

// Setup's sections as a rail down the left on a wide screen (design X01),
// each with a one-line summary once it's done. A tap opens a section's
// first step.
export function SetupRail({
  sections,
  activeSection,
  summaries,
  onSectionClick,
}: {
  sections: SetupSectionId[];
  activeSection: SetupSectionId;
  summaries: Partial<Record<SetupSectionId, string>>;
  onSectionClick: (section: SetupSectionId) => void;
}) {
  return (
    <Stepper
      active={sections.indexOf(activeSection)}
      orientation="vertical"
      size="sm"
      onStepClick={(index) => {
        const section = sections[index];
        if (section && section !== "connect") onSectionClick(section);
      }}
      allowNextStepsSelect={false}
    >
      {sections.map((section) => (
        <Stepper.Step
          key={section}
          label={SECTION_TITLES[section]}
          description={
            summaries[section] ? (
              <Text size="xs" c="dimmed">
                {summaries[section]}
              </Text>
            ) : undefined
          }
        />
      ))}
    </Stepper>
  );
}

export function StepError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <Text c="red" size="sm" role="alert">
      {error}
    </Text>
  );
}
