import { useState } from "react";
import { useMutation } from "convex/react";
import { Avatar, Group, Stack, Text, Tooltip } from "@mantine/core";
import { api } from "@infinidata/api";
import { CountStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import type { DraftTypeFormat, ScoringFormat } from "../../types";
import { ChoiceList, SetupFooter, StepError } from "./SetupChrome";
import { leagueKindOf, type LeagueKind } from "./steps";
import { useStepSave, type StepProps } from "./stepSave";
import { useSaveSeasonFields, type SetupLeague } from "./useSetupLeague";

// "From Sleeper" on the option the import filled in.
function importedBadge(league: SetupLeague): string | undefined {
  return league.provider ? `From ${league.provider}` : undefined;
}

const LEAGUE_KIND_OPTIONS: Array<{
  value: LeagueKind;
  title: string;
  description: string;
}> = [
  { value: "redraft", title: "Redraft", description: "Fresh rosters every season." },
  { value: "keeper", title: "Keeper", description: "Each team keeps a few players." },
  {
    value: "dynasty",
    title: "Dynasty",
    description: "Rosters carry over. Drafts are rookies only.",
  },
  {
    value: "guillotine",
    title: "Guillotine",
    description: "Lowest score each week gets cut.",
  },
];

export function LeagueTypeStep({ league, header, onBack, onNext }: StepProps) {
  const saved = leagueKindOf(league.season);
  // A connected league starts with nothing picked the first time here:
  // only Sleeper guillotine leagues say what kind they are, and imports
  // store keepers off, which says nothing about the league.
  const unknown =
    league.provider !== null &&
    league.season.draftSetupStep === "type" &&
    league.season.draftSetupCompletedAt === undefined &&
    league.season.leagueType !== "dynasty" &&
    league.season.leagueType !== "guillotine";
  const [kind, setKind] = useState<LeagueKind | null>(unknown ? null : saved);
  const setLeagueKind = useMutation(api.infinidraft.draft.setup.setLeagueKind);
  const { saving, error, run } = useStepSave(onNext);
  const badge =
    league.provider && league.season.leagueType === "guillotine"
      ? importedBadge(league)
      : undefined;
  return (
    <Stack gap="lg">
      {header("What kind of league is it?")}
      <ChoiceList
        label="League type"
        value={kind}
        onChange={setKind}
        options={LEAGUE_KIND_OPTIONS.map((option) => ({
          ...option,
          badge: option.value === saved ? badge : undefined,
        }))}
      />
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={kind === null}
        onPrimary={() =>
          void run(async () => {
            if (kind && (kind !== saved || unknown)) {
              await setLeagueKind({ seasonId: league.season._id, kind });
            }
          })
        }
      />
    </Stack>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

// How many teams. An imported league's count comes from the platform and
// its teams are already linked, so it's shown, not changed. A league set up
// by hand adds or removes teams here (the last team that isn't yours goes
// first).
export function TeamCountStep({ league, header, onBack, onNext }: StepProps) {
  const addTeam = useMutation(api.infinidraft.draft.teams.addSeasonTeam);
  const removeTeam = useMutation(api.infinidraft.draft.teams.removeSeasonTeam);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = league.teams.length;
  const editable = league.provider === null;

  const change = async (next: number | undefined) => {
    if (next === undefined || next === count) return;
    setBusy(true);
    setError(null);
    try {
      if (next > count) {
        for (let n = count + 1; n <= next; n++) {
          await addTeam({ seasonId: league.season._id, name: `Team ${n}` });
        }
      } else {
        const removable = [...league.teams]
          .filter((team) => !team.isSelf)
          .sort((a, b) => b.order - a.order)
          .slice(0, count - next);
        for (const team of removable) {
          await removeTeam({ teamId: team._id });
        }
      }
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't change the teams."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="lg">
      {header("How many teams?")}
      {editable ? (
        <CountStepper
          value={count}
          onChange={(value) => void change(value)}
          min={2}
          max={32}
          label="Teams"
          disabled={busy}
        />
      ) : (
        <Text size="xl" fw={700}>
          {count} teams{" "}
          <Text component="span" size="sm" c="dimmed" fw={400}>
            from {league.provider}
          </Text>
        </Text>
      )}
      <Group gap={6}>
        {league.teams.map((team) => (
          <Tooltip key={team._id} label={team.name}>
            <Avatar
              src={team.logoUrl ?? null}
              alt={team.name}
              radius="xl"
              size="md"
              color={team.isSelf ? "blue" : "gray"}
            >
              {initials(team.name)}
            </Avatar>
          </Tooltip>
        ))}
      </Group>
      <StepError error={error} />
      <SetupFooter onBack={onBack} onPrimary={onNext} disabled={busy} />
    </Stack>
  );
}

const SCORING_CHOICES: Array<{
  value: ScoringFormat;
  title: string;
  description: string;
}> = [
  { value: "PPR", title: "1 PPR", description: "1 point per catch" },
  { value: "HALF", title: "0.5 PPR", description: "Half a point per catch" },
  { value: "STD", title: "0 PPR", description: "No points for catches" },
];

export function ScoringStep({ league, header, onBack, onNext }: StepProps) {
  const saved = league.season.scoring;
  const [scoring, setScoring] = useState<ScoringFormat>(saved);
  const save = useSaveSeasonFields();
  const { saving, error, run } = useStepSave(onNext);
  const badge = importedBadge(league);
  const extras: string[] = [];
  if (league.season.sixPointPassTds) extras.push("6-point passing TDs");
  if (league.season.teScoring === "HALF") extras.push("TE +0.5 per catch");
  if (league.season.teScoring === "FULL") extras.push("TE +1 per catch");
  return (
    <Stack gap="lg">
      {header("How are points scored?")}
      <ChoiceList
        label="Scoring"
        value={scoring}
        onChange={setScoring}
        options={SCORING_CHOICES.map((option) => ({
          ...option,
          badge: option.value === saved ? badge : undefined,
        }))}
      />
      {extras.length > 0 && (
        <Text size="sm" c="dimmed">
          Also {extras.join(" and ")}. Player values use your exact scoring.
        </Text>
      )}
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        onPrimary={() =>
          void run(async () => {
            if (scoring !== saved) await save(league.season, { scoring });
          })
        }
      />
    </Stack>
  );
}

const DRAFT_TYPE_CHOICES: Array<{
  value: DraftTypeFormat;
  title: string;
  description: string;
}> = [
  { value: "snake", title: "Snake", description: "Order flips every round." },
  { value: "linear", title: "Linear", description: "Same order every round." },
  { value: "auction", title: "Auction", description: "Every team bids from a budget." },
];

// Yahoo doesn't say which type a draft is, so nothing is picked for a
// Yahoo league until the commissioner chooses (once they've been past this
// step, the saved type counts as picked).
export function DraftTypeStep({
  league,
  header,
  onBack,
  onNext,
  visitedBefore,
}: StepProps & { visitedBefore: boolean }) {
  const saved = league.season.draftType ?? "auction";
  const needsPick = !!league.season.yahooLeagueKey && !visitedBefore;
  const [draftType, setDraftType] = useState<DraftTypeFormat | null>(
    needsPick ? null : saved,
  );
  const setDraftTypeMutation = useMutation(api.leagues.setDraftType);
  const { saving, error, run } = useStepSave(onNext);
  const badge = needsPick ? undefined : importedBadge(league);
  return (
    <Stack gap="lg">
      {header(
        "How does your draft work?",
        needsPick ? "Yahoo doesn't say which type it is, so pick one." : undefined,
      )}
      <ChoiceList
        label="Draft type"
        value={draftType}
        onChange={setDraftType}
        options={DRAFT_TYPE_CHOICES.map((option) => ({
          ...option,
          badge: option.value === saved ? badge : undefined,
        }))}
      />
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={draftType === null}
        onPrimary={() =>
          void run(async () => {
            if (draftType && draftType !== saved) {
              await setDraftTypeMutation({ id: league.season._id, draftType });
            }
          })
        }
      />
    </Stack>
  );
}
