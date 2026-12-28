import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Box, Center, Grid, Loader, Stack } from "@mantine/core";
import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { getErrorMessage } from "@shared/errors";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import { useSaveSetupStep, useSetupState } from "@shared-core/useCommissionerSetup";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { useTeamInvites } from "@shared-core/useTeamInvites";
import {
  useWaiverSettingsCheck,
  WAIVER_PROVIDER_NAMES,
} from "@shared-core/useWaiverSettingsCheck";
import { BudgetStep } from "../../../components/setup/BudgetStep";
import { InvitesStep } from "../../../components/setup/InvitesStep";
import { PlatformSettingsStep } from "../../../components/setup/PlatformSettingsStep";
import { ReviewStep } from "../../../components/setup/ReviewStep";
import { ScheduleStep } from "../../../components/setup/ScheduleStep";
import { SetupDone, SetupOverview } from "../../../components/setup/SetupOverview";
import { SetupRail } from "../../../components/setup/SetupRail";
import type { SetupNav } from "../../../components/setup/setupNav";
import { formatCloseTime, weekdayName } from "../../../lib/schedule";
import {
  BUDGET_CHECK_KEY,
  SETUP_DONE,
  SETUP_STEP_COUNT,
  inviteJoined,
} from "../../../lib/setup";

interface SetupSearch {
  // 1 is the overview, 2 to 6 the steps, 7 the page after the auction
  // goes on. None: pick up on the saved step.
  step?: number;
}

export const Route = createFileRoute("/league/$leagueId/setup")({
  component: SetupPage,
  validateSearch: (search: Record<string, unknown>): SetupSearch => {
    const step = Number(search.step);
    return Number.isInteger(step) && step >= 1 && step <= SETUP_DONE ? { step } : {};
  },
});

// The guided commissioner setup (story 88, designed in story 87): its own
// page with no tabs or bottom nav (route.tsx lets it through while the
// auction is off). Each step saves its own settings through the mutations
// Settings uses, and saves the step to pick up on, on the league, so
// setup continues on any device. The review step turns the auction on.
function SetupPage() {
  const { leagueId } = Route.useParams();
  const { step: searchStep } = Route.useSearch();
  const seasonId = leagueId as Id<"seasons">;
  const navigate = useNavigate();

  const participation = useMyParticipation(seasonId);
  const isCommissioner = participation?.isCommissioner ?? false;
  const state = useSetupState(seasonId, isCommissioner);
  const settings = useAuctionSettings(seasonId);
  const invites = useTeamInvites(seasonId, isCommissioner);
  const check = useWaiverSettingsCheck(seasonId, isCommissioner);
  const saveStep = useSaveSetupStep();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (participation === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  // Setup is the commissioner's; a manager lands on the league instead,
  // which tells them it isn't on yet.
  if (!isCommissioner) {
    return <Navigate to="/league/$leagueId" params={{ leagueId }} replace />;
  }
  if (state === undefined || settings === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const platform = state.provider ? WAIVER_PROVIDER_NAMES[state.provider] : "League";

  const show = (step: number) => {
    void navigate({ to: "/league/$leagueId/setup", params: { leagueId }, search: { step } });
    window.scrollTo({ top: 0 });
  };

  const withSave = async (step: number, then: () => void) => {
    setSaving(true);
    setError(null);
    try {
      await saveStep({ seasonId, step });
      then();
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save your place. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const nav: SetupNav = {
    next: (from) => withSave(Math.min(from + 1, SETUP_STEP_COUNT), () => show(from + 1)),
    goTo: show,
    overview: () => show(1),
    exit: (at) =>
      withSave(at, () => {
        if (state.auctionEnabled) {
          void navigate({ to: "/league/$leagueId/settings", params: { leagueId } });
        } else {
          void navigate({ to: "/" });
        }
      }),
    saving,
  };

  // No step asked for: pick up where the commissioner left off.
  if (searchStep === undefined && state.step !== null) {
    return (
      <Navigate
        to="/league/$leagueId/setup"
        params={{ leagueId }}
        search={{ step: state.step }}
        replace
      />
    );
  }
  const step = searchStep ?? 1;
  // The done page only once the auction is on.
  if (step === SETUP_DONE && !state.auctionEnabled) {
    return (
      <Navigate to="/league/$leagueId/setup" params={{ leagueId }} search={{ step: 6 }} replace />
    );
  }

  const errorAlert = error && (
    <Alert color="red" variant="light">
      {error}
    </Alert>
  );

  if (step === 1 || step === SETUP_DONE) {
    const invitesLeft = invites ? invites.filter((row) => !inviteJoined(row)).length : 0;
    return (
      <Box maw={720} mx="auto" w="100%">
        <Stack gap="md">
          {step === 1 ? (
            <SetupOverview state={state} platform={platform} onStart={() => void nav.next(1)} />
          ) : (
            <SetupDone
              state={state}
              platform={platform}
              invitesLeft={invitesLeft}
              onInvite={() => show(5)}
              onDashboard={() =>
                void navigate({ to: "/league/$leagueId", params: { leagueId } })
              }
            />
          )}
          {errorAlert}
        </Stack>
      </Box>
    );
  }

  let content;
  switch (step) {
    case 2:
      content = (
        <PlatformSettingsStep seasonId={seasonId} state={state} platform={platform} nav={nav} />
      );
      break;
    case 3:
      content = (
        <ScheduleStep seasonId={seasonId} settings={settings} platform={platform} nav={nav} />
      );
      break;
    case 4:
      content = (
        <BudgetStep
          seasonId={seasonId}
          state={state}
          faabMode={settings.faabMode}
          platform={platform}
          nav={nav}
        />
      );
      break;
    case 5:
      content = <InvitesStep seasonId={seasonId} platform={platform} nav={nav} />;
      break;
    default:
      content = (
        <ReviewStep
          seasonId={seasonId}
          state={state}
          settings={settings}
          platform={platform}
          nav={nav}
          onTurnedOn={() => show(SETUP_DONE)}
        />
      );
  }

  // The rail's line under each step.
  const toChange =
    check?.settings.filter((s) => s.key !== BUDGET_CHECK_KEY && s.status === "needsChange")
      .length ?? 0;
  const summaries: Partial<Record<number, string>> = {
    1: `${platform} · ${state.teamCount} teams`,
    // Nothing read yet means nothing known, not lined up (story 307).
    2:
      check && check.readAt !== null
        ? toChange > 0
          ? `${toChange} to change`
          : "Lined up"
        : undefined,
    3: `${weekdayName(settings.closeWeekday)} ${formatCloseTime(settings.closeHour, settings.closeMinute)} ET`,
    4: state.faabBudget !== null ? `$${state.faabBudget} per team` : undefined,
    5: invites ? `${invites.filter(inviteJoined).length} of ${invites.length} joined` : undefined,
  };

  return (
    <Grid gutter="xl">
      <Grid.Col span={{ base: 12, sm: 4, md: 3 }} visibleFrom="sm">
        <Box pos="sticky" top={16}>
          <SetupRail step={step} platform={platform} summaries={summaries} onStepClick={show} />
        </Box>
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 8, md: 9 }}>
        <Box maw={720}>
          {/* Keyed by step so a step's form starts from what's saved. */}
          <Stack gap="md" key={step}>
            {content}
            {errorAlert}
          </Stack>
        </Box>
      </Grid.Col>
    </Grid>
  );
}
