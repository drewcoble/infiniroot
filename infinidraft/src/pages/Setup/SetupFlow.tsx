import { useEffect, useRef, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { Box, Group, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { AppHeader } from "../../components/AppHeader";
import {
  DraftTypeStep,
  LeagueTypeStep,
  ScoringStep,
  TeamCountStep,
} from "./BasicsSteps";
import { BudgetStep, OrderStep } from "./BudgetOrderSteps";
import { ConnectStep } from "./ConnectStep";
import { KeeperRulesStep } from "./KeeperRulesStep";
import { PickKeepersStep } from "./PickKeepersStep";
import { ReviewStep } from "./ReviewStep";
import { RosterStep } from "./RosterStep";
import { SetupRail, SetupStepHeader } from "./SetupChrome";
import { SetupEditingContext } from "./setupEditing";
import { AfterStartNotice } from "./AfterStartNotice";
import { StartStep } from "./StartStep";
import { StrategyStep } from "./StrategyStep";
import {
  nextStep,
  previousStep,
  resolveStep,
  sectionOf,
  setupContextOf,
  visibleSections,
  visibleSteps,
  type SetupSectionId,
  type SetupStepId,
} from "./steps";
import type { StepProps } from "./stepSave";
import { useSetupSummaries } from "./summaries";
import { useSetupLeague, type SetupLeague } from "./useSetupLeague";
import classes from "./Setup.module.css";

// The whole guided setup (story 473): connect, then one question per
// screen, then review. A league resumes at its saved step, and every
// choice here stays editable in Options after setup.
export function SetupFlow({
  leagueId,
  requestedStep,
  onGoToStep,
  onConnected,
  onExit,
  onFinished,
  editing = false,
}: {
  // "new" until the league exists.
  leagueId: string;
  requestedStep: SetupStepId | undefined;
  onGoToStep: (step: SetupStepId) => void;
  onConnected: (seasonId: Id<"seasons">) => void;
  // inSetup: the league is still mid-setup (else setup was opened to
  // change one thing, from Options).
  onExit: (inSetup: boolean) => void;
  onFinished: () => void;
  // Opened from Options to change one choice (story 473 part 2): the step
  // saves and goes back to Options instead of moving on.
  editing?: boolean;
}) {
  const isNew = leagueId === "new";
  const league = useSetupLeague(isNew ? undefined : (leagueId as Id<"seasons">));

  if (isNew) {
    return (
      <SetupPage>
        <ConnectStep
          header={(title, subtitle) => (
            <SetupStepHeader
              section="connect"
              title={title}
              subtitle={subtitle}
            />
          )}
          onConnected={onConnected}
          onCancel={() => onExit(true)}
        />
      </SetupPage>
    );
  }
  if (league === undefined) return null;
  if (league === null) {
    return (
      <SetupPage>
        <Text c="dimmed">This league isn't one of yours.</Text>
      </SetupPage>
    );
  }
  return (
    <LeagueSetup
      league={league}
      requestedStep={requestedStep}
      onGoToStep={onGoToStep}
      onExit={onExit}
      onFinished={onFinished}
      editing={editing}
    />
  );
}

function SetupPage({ children, rail }: { children: ReactNode; rail?: ReactNode }) {
  return (
    <Stack gap="md" className={`${classes.pageWide}`}>
      <AppHeader hideLeagueControls />
      <Group align="flex-start" gap="xl" wrap="nowrap">
        {rail && (
          <Box visibleFrom="md" className={`${glass.card}`} p="md" w={260}>
            {rail}
          </Box>
        )}
        <Box style={{ flex: 1, minWidth: 0 }} maw={560} mx={rail ? 0 : "auto"}>
          {children}
        </Box>
      </Group>
    </Stack>
  );
}

function LeagueSetup({
  league,
  requestedStep,
  onGoToStep,
  onExit,
  onFinished,
  editing,
}: {
  league: SetupLeague;
  requestedStep: SetupStepId | undefined;
  onGoToStep: (step: SetupStepId) => void;
  onExit: (inSetup: boolean) => void;
  onFinished: () => void;
  editing: boolean;
}) {
  const seasonId = league.season._id;
  const ctx = setupContextOf(league.season);
  const step = resolveStep(ctx, requestedStep, league.season.draftSetupStep);
  const sections = visibleSections(ctx);
  const section = sectionOf(step);
  const summaries = useSetupSummaries(league);
  const setStep = useMutation(api.infinidraft.draft.setup.setDraftSetupStep);
  // A step's save can change which steps this league has (draft type,
  // League Type); goNext reads the newest season's list, which Convex has
  // delivered by the time the save resolves.
  const latestCtx = useRef(ctx);
  useEffect(() => {
    latestCtx.current = ctx;
  });

  // Save the furthest step reached, so "Save and exit" (or closing the
  // tab) resumes there. Steps already save their own choices before moving
  // on. Only for a league that's in setup: opening a step from Options on a
  // finished or older league doesn't send it back into setup.
  const savedStep = league.season.draftSetupStep;
  const inSetup = savedStep !== undefined && league.season.draftSetupCompletedAt === undefined;
  useEffect(() => {
    if (!inSetup || step === savedStep) return;
    const order = visibleSteps(ctx);
    if (order.indexOf(step) <= order.indexOf(savedStep as SetupStepId)) return;
    void setStep({ seasonId, step }).catch(() => {});
  }, [inSetup, step, savedStep, seasonId, setStep, ctx]);

  const goNext = () => {
    if (editing) {
      onExit(inSetup);
      return;
    }
    const next = nextStep(latestCtx.current, step);
    if (next) onGoToStep(next);
  };
  const prev = previousStep(ctx, step);
  const onBack =
    !editing && prev && prev !== "connect" ? () => onGoToStep(prev) : undefined;

  const header = (title: string, subtitle?: ReactNode) => (
    <SetupStepHeader
      sectionNumber={sections.indexOf(section) + 1}
      sectionCount={sections.length}
      section={section}
      title={title}
      subtitle={subtitle}
      onSaveExit={step === "review" ? undefined : () => onExit(inSetup)}
    />
  );
  const props: StepProps = { league, header, onBack, onNext: goNext };

  let body: ReactNode;
  switch (step) {
    case "type":
      body = <LeagueTypeStep {...props} />;
      break;
    case "teams":
      body = <TeamCountStep {...props} />;
      break;
    case "scoring":
      body = <ScoringStep {...props} />;
      break;
    case "draftType":
      body = (
        <DraftTypeStep
          {...props}
          visitedBefore={
            visibleSteps(ctx).indexOf(league.season.draftSetupStep as SetupStepId) >
            visibleSteps(ctx).indexOf("draftType")
          }
        />
      );
      break;
    case "roster":
      body = <RosterStep {...props} />;
      break;
    case "budget":
      body = <BudgetStep {...props} />;
      break;
    case "order":
      body = <OrderStep {...props} />;
      break;
    case "start":
      body = <StartStep {...props} />;
      break;
    case "keeperRules":
      body = <KeeperRulesStep {...props} />;
      break;
    case "pickKeepers":
      body = <PickKeepersStep {...props} />;
      break;
    case "strategy":
      body = <StrategyStep {...props} />;
      break;
    case "review":
      body = (
        <ReviewStep
          {...props}
          onNext={onFinished}
          onEdit={(target) => onGoToStep(target)}
        />
      );
      break;
    default:
      body = null;
  }

  const firstStepOf = (target: SetupSectionId) =>
    visibleSteps(ctx).find((s) => sectionOf(s) === target);

  if (editing) {
    return (
      <SetupEditingContext.Provider value>
        <SetupPage>
          <Stack gap="md">
            <AfterStartNotice league={league} step={step} />
            {body}
          </Stack>
        </SetupPage>
      </SetupEditingContext.Provider>
    );
  }

  return (
    <SetupPage
      rail={
        <SetupRail
          sections={sections}
          activeSection={section}
          summaries={summaries}
          onSectionClick={(target) => {
            const first = firstStepOf(target);
            if (first) onGoToStep(first);
          }}
        />
      }
    >
      {body}
    </SetupPage>
  );
}
