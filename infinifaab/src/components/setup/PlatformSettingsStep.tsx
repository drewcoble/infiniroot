import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Button,
  Center,
  Collapse,
  Group,
  Loader,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { ChevronDown, ChevronRight } from "lucide-react";
import { getErrorMessage } from "@shared/errors";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { useSetSetupHandCheck, type SetupState } from "@shared-core/useCommissionerSetup";
import { useWaiverSettingsCheck, type WaiverSettingCheck } from "@shared-core/useWaiverSettingsCheck";
import {
  BUDGET_CHECK_KEY,
  LEAGUE_RULE_KEY,
  formatClock,
  platformReadState,
  setupStepTitle,
} from "../../lib/setup";
import { LeagueRuleCard } from "./LeagueRuleCard";
import { PlatformSettingCard } from "./PlatformSettingCard";
import { SetupFooter, SetupStepHeader } from "./SetupChrome";
import type { SetupNav } from "./setupNav";
import { usePlatformRead } from "./usePlatformRead";

// Setup step 2 (story 88): the league's waiver settings on its platform
// against InfiniFaab's recommendations (story 86's settings check). The
// FAAB budget is left to step 4. Settings that already match fold away.
// The step reads the platform each time it opens (story 307), so it shows
// what the league has now, and Check again reads it once more.
export function PlatformSettingsStep({
  seasonId,
  state,
  platform,
  nav,
}: {
  seasonId: Id<"seasons">;
  state: SetupState;
  platform: string;
  nav: SetupNav;
}) {
  const check = useWaiverSettingsCheck(seasonId, true);
  const platformRead = usePlatformRead(
    seasonId,
    platform,
    state.provider !== null,
    check?.readAt,
  );
  const { checking, checkedAt } = platformRead;
  const setHandCheck = useSetSetupHandCheck();

  const [recheckedKeys, setRecheckedKeys] = useState<Set<string>>(new Set());
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [showMatched, setShowMatched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (check === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const settings = (check?.settings ?? []).filter((s) => s.key !== BUDGET_CHECK_KEY);
  const handCheckedAt = (key: string) =>
    state.handChecks.find((handCheck) => handCheck.key === key)?.at ?? null;

  // A setting that matched only after a re-check stays open with its
  // "Updated just now", so the commissioner sees the change land.
  const open = settings.filter((s) => s.status !== "ok" || recheckedKeys.has(s.key));
  const matched = settings.filter((s) => s.status === "ok" && !recheckedKeys.has(s.key));
  const toChange = settings.filter((s) => s.status === "needsChange").length;
  const byHandLeft = settings.filter(
    (s) => s.status === "confirmByHand" && handCheckedAt(s.key) === null,
  ).length;
  const matchCount = settings.filter((s) => s.status === "ok").length;

  const readState = platformReadState(check, checking);

  const handleRecheck = async (keys: string[]) => {
    if (await platformRead.read()) {
      setRecheckedKeys((prev) => new Set([...prev, ...keys]));
    }
  };

  // Check again for the whole step: the settings still to change stay
  // open with their result, like "I've changed it".
  const handleCheckAll = () =>
    void handleRecheck(settings.filter((s) => s.status === "needsChange").map((s) => s.key));

  const handleHandCheck = async (key: string, checked: boolean) => {
    setSavingKey(key);
    setError(null);
    try {
      await setHandCheck({ seasonId, key, checked });
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't save that. Try again."));
    } finally {
      setSavingKey(null);
    }
  };

  const renderSetting = (setting: WaiverSettingCheck) =>
    setting.key === LEAGUE_RULE_KEY ? (
      <LeagueRuleCard
        key={setting.key}
        setting={setting}
        platform={platform}
        postedAt={handCheckedAt(setting.key)}
        onPosted={(posted) => void handleHandCheck(setting.key, posted)}
        saving={savingKey === setting.key}
      />
    ) : (
      <PlatformSettingCard
        key={setting.key}
        setting={setting}
        platform={platform}
        settingsUrl={state.settingsUrl}
        recheck={{
          rechecked: recheckedKeys.has(setting.key),
          checking,
          onRecheck: () => void handleRecheck([setting.key]),
        }}
        handCheckedAt={handCheckedAt(setting.key)}
        onHandCheck={(checked) => void handleHandCheck(setting.key, checked)}
        saving={savingKey === setting.key}
      />
    );

  return (
    <Stack gap="md">
      <SetupStepHeader
        step={2}
        title={setupStepTitle(2, platform)}
        subtitle={
          check
            ? `InfiniFaab runs waiver awards, so a few ${platform} settings need to line up with it. Change them on ${platform}, then check them here.`
            : undefined
        }
        onSaveExit={() => void nav.exit(2)}
        saving={nav.saving}
      />

      {check === null ? (
        <Text size="sm">
          InfiniFaab can&apos;t read this league&apos;s waiver settings, so there&apos;s nothing
          to line up here.
        </Text>
      ) : readState === "reading" ? (
        // The first read: every setting would show as "check by hand"
        // until it lands.
        <Group gap="xs" py="md">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Reading your league&apos;s settings on {platform}…
          </Text>
        </Group>
      ) : (
        <>
          {readState === "notRead" && (
            <Alert color="yellow" variant="light">
              <Stack gap={6}>
                {platformRead.error && <Text size="sm">{platformRead.error}</Text>}
                <Text size="sm">
                  InfiniFaab hasn&apos;t read your league&apos;s settings on {platform} yet, so it
                  can&apos;t tell which ones match.
                </Text>
                <Group>
                  <Button size="xs" variant="light" loading={checking} onClick={handleCheckAll}>
                    Check again
                  </Button>
                </Group>
              </Stack>
            </Alert>
          )}

          {readState === "read" && (
            <Group gap={6}>
              <span className={glass.pill} style={pillStyle("green")}>
                {matchCount} match
              </span>
              <span className={glass.pill} style={pillStyle(toChange > 0 ? "yellow" : "gray")}>
                {toChange} to change
              </span>
              <span className={glass.pill} style={pillStyle("gray")}>
                {byHandLeft} to check by hand
              </span>
            </Group>
          )}

          {open.map(renderSetting)}

          {matched.length > 0 && (
            <Stack gap="xs">
              <UnstyledButton onClick={() => setShowMatched((v) => !v)}>
                <Group gap={4}>
                  {showMatched ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  <Text size="sm" fw={500}>
                    {matched.length === 1
                      ? "1 setting already matches"
                      : `${matched.length} settings already match`}
                  </Text>
                </Group>
              </UnstyledButton>
              <Collapse in={showMatched}>
                <Stack gap="sm">{matched.map(renderSetting)}</Stack>
              </Collapse>
            </Stack>
          )}

          {readState === "read" && (
            <Group gap="xs" justify="space-between" wrap="nowrap">
              <Text size="xs" c="dimmed">
                {checking
                  ? `Checking ${platform}…`
                  : checkedAt !== null
                    ? `Checked against ${platform} ${formatClock(checkedAt)}.`
                    : `Showing the settings last read from ${platform}.`}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                loading={checking}
                onClick={handleCheckAll}
              >
                Check again
              </Button>
            </Group>
          )}
        </>
      )}

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}
      {platformRead.error && readState === "read" && (
        <Alert color="red" variant="light">
          {platformRead.error}
        </Alert>
      )}

      <SetupFooter
        onBack={nav.overview}
        primaryLabel="Save and continue"
        onPrimary={() => void nav.next(2)}
        loading={nav.saving}
      />
    </Stack>
  );
}
