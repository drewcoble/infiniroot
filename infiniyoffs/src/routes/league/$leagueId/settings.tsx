import { useState, type ReactNode } from "react";
import { createFileRoute, Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Center, Group, Loader, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import { sameFormat } from "@playoffRules/carryOver";
import type { PlayoffFormat, PresetConfig } from "@playoffRules/format";
import { presetFormat } from "@playoffRules/presets";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { FormatPreview } from "../../../components/FormatPreview";
import { GroupsEditor } from "../../../components/GroupsEditor";
import { PlayoffTypeCard, PresetCards } from "../../../components/RulesEditor";
import { LeagueInviteCard } from "../../../components/LeagueInviteCard";
import { PublicCard } from "../../../components/PublicCard";
import { SeedsCard } from "../../../components/SeedsCard";
import { useMyViewer } from "../../../hooks/useMyViewer";
import { describeFormat } from "../../../lib/describeFormat";
import { platformFormat } from "../../../lib/platformFormat";
import {
  fitToSeason,
  preferredEnd,
  savedKind,
  typeFormat,
  type Kind,
} from "../../../lib/rulesConfig";
import { useSeasonData, type PlayoffRules, type SeasonData } from "../../../lib/seasonData";

export const Route = createFileRoute("/league/$leagueId/settings")({
  component: SettingsPage,
});

// The commissioner's settings (the tab only shows for them): the rules in
// plain words, the playoff type, its settings card by card, the seeds,
// hand-set groups and matchups for each group stage, and the member
// invites. A bracket preview sits at the bottom.
function SettingsPage() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;
  const viewer = useMyViewer(seasonId);
  const { data, error, rules, format, isCustom } = useSeasonData();

  if (error) return <Alert color="red">{error}</Alert>;
  if (!data || !rules || format === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const lines = format ? describeFormat(format) : [];
  const summary = (
    <div className={glass.card}>
      <Stack gap={6} p={4}>
        <span className={glass.sectionLabel}>
          {isCustom
            ? "Playoff rules"
            : `Playoff rules · ${data.platformName ? `${data.platformName}'s` : "the platform's"}`}
        </span>
        {format === null ? (
          <Text size="sm">This league doesn't have playoffs.</Text>
        ) : (
          lines.map((line) => (
            <Text key={line} size="sm">
              {line}
            </Text>
          ))
        )}
      </Stack>
    </div>
  );

  // The commissioner's only - anyone else lands on the league.
  if (viewer === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  if (!viewer?.isCommissioner) {
    return <Navigate to="/league/$leagueId" params={{ leagueId }} replace />;
  }
  return (
    <CommissionerSettings
      seasonId={seasonId}
      data={data}
      rules={rules}
      format={format}
      saved={isCustom ? format : null}
      summary={summary}
      isPublic={viewer.isPublic}
    />
  );
}

function CommissionerSettings({
  seasonId,
  data,
  rules,
  format,
  saved,
  summary,
  isPublic,
}: {
  seasonId: Id<"seasons">;
  data: SeasonData;
  rules: PlayoffRules;
  // The rules in effect - the saved ones, else the platform's.
  format: PlayoffFormat | null;
  // The commissioner's saved rules - null for the platform's.
  saved: PlayoffFormat | null;
  summary: ReactNode;
  isPublic: boolean;
}) {
  const current = savedKind(saved);
  // The picked type and the preset's edits, unsaved until their card saves.
  const [kind, setKind] = useState(current);
  const [pending, setPending] = useState<PresetConfig | null>(saved?.preset ?? null);
  // A newly picked type's settings - its field toggled on the type card.
  const [typeConfig, setTypeConfig] = useState<PresetConfig | null>(null);
  // A saved type change starts the settings cards over from it.
  const [syncedKind, setSyncedKind] = useState(current);
  if (syncedKind !== current) {
    setSyncedKind(current);
    setKind(current);
    setPending(saved?.preset ?? null);
    setTypeConfig(null);
  }
  const pickKind = (next: Kind) => {
    setKind(next);
    const format = next === current ? null : typeFormat(next, data, saved);
    setTypeConfig(format?.preset ?? null);
  };

  const teamCount = data.teams.length;
  const shown =
    kind !== current
      ? typeConfig
        ? presetFormat(typeConfig, teamCount)
        : (typeFormat(kind, data, saved) ?? platformFormat(data))
      : pending
        ? presetFormat(pending, teamCount)
        : format;
  const groupStages = saved ? saved.stages.flatMap((s) => (s.kind === "groups" ? [s] : [])) : [];

  return (
    <Stack gap="md">
      {summary}
      <div className={glass.card}>
        <Group justify="space-between" wrap="nowrap" p={4}>
          <Text size="sm" c="dimmed">
            Change the rules step by step.
          </Text>
          <Link to="/league/$leagueId/setup" params={{ leagueId: seasonId }}>
            <Button component="span" variant="light" size="xs">
              Run setup
            </Button>
          </Link>
        </Group>
      </div>
      <PlayoffTypeCard
        seasonId={seasonId}
        data={data}
        rules={rules}
        saved={saved}
        kind={kind}
        onKindChange={pickKind}
        typeConfig={kind !== current ? typeConfig : null}
        onTypeConfigChange={(config) =>
          setTypeConfig(fitToSeason(config, teamCount, preferredEnd(data, saved)))
        }
      />
      {saved?.preset && pending && pending.kind === saved.preset.kind && (
        <PresetCards
          seasonId={seasonId}
          data={data}
          rules={rules}
          saved={saved.preset}
          pending={pending}
          onPendingChange={setPending}
        />
      )}
      {format && <SeedsCard seasonId={seasonId} data={data} rules={rules} format={format} />}
      {saved &&
        groupStages.map((stage) => (
          <GroupsEditor
            key={stage.id}
            seasonId={seasonId}
            stage={stage}
            format={saved}
            data={data}
            rules={rules}
          />
        ))}
      <LeagueInviteCard seasonId={seasonId} data={data} />
      <PublicCard seasonId={seasonId} isPublic={isPublic} />
      <TakeOffCard seasonId={seasonId} />
      <FormatPreview
        format={shown}
        teamCount={teamCount}
        unsaved={!sameFormat(shown, format)}
        aboveNav
      />
    </Stack>
  );
}

// Hides the league from infiniyoffs' home screen and members' lists; its
// rules and groups stay for whenever it's set up again.
function TakeOffCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const navigate = useNavigate();
  const setInYoffs = useMutation(api.infiniyoffs.leagues.setInYoffs);
  const [saving, setSaving] = useState(false);
  const takeOff = async () => {
    setSaving(true);
    try {
      await setInYoffs({ seasonId, inYoffs: false });
      await navigate({ to: "/" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={glass.card}>
      <Group justify="space-between" wrap="nowrap" p={4}>
        <Text size="sm" c="dimmed">
          Take this league off yoffs. Its rules are kept.
        </Text>
        <Button variant="subtle" color="red" loading={saving} onClick={() => void takeOff()}>
          Take off
        </Button>
      </Group>
    </div>
  );
}
