import { useState } from "react";
import { useAction, useConvex, useMutation } from "convex/react";
import { Button, Stack, Text, TextInput } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { ConnectEspnLeague } from "@shared/ConnectEspnLeague";
import { ConnectSleeperLeague } from "@shared/ConnectSleeperLeague";
import { ConnectYahooLeague } from "@shared/ConnectYahooLeague";
import { getErrorMessage } from "@shared/errors";
import { DEFAULT_FORM } from "../../constants/leagueSettings";
import { ChoiceList, SetupFooter, StepError } from "./SetupChrome";

type ConnectChoice = "sleeper" | "yahoo" | "espn" | "custom";

// After the shared connect flow creates the league: fill in what that flow
// leaves for InfiniDraft (it's written for InfiniLeague, which doesn't use
// these). Sleeper's TE premium, passing TD points and guillotine type, and
// last season's rosters from Sleeper or Yahoo so the keepers step can offer
// them. Best effort: a failure here never blocks setup; each piece can be
// fixed later in Options.
function useAfterConnect() {
  const convex = useConvex();
  const previewSleeperImport = useAction(api.sleeper.league.previewSleeperImport);
  const previewYahooImport = useAction(api.infinidraft.yahoo.league.previewYahooImport);
  const updateSeason = useMutation(api.leagues.updateSeason);
  const setLeagueType = useMutation(api.leagues.setLeagueType);
  const importHistory = useMutation(api.leagues.importPreviousSeasonHistory);

  return async (seasonId: Id<"seasons">) => {
    const seasons = await convex.query(api.leagues.listSeasons, {});
    const season = seasons.find((s) => s._id === seasonId);
    if (!season) return;
    const teams = await convex.query(api.infinidraft.draft.teams.listSeasonTeams, {
      seasonId,
    });
    const selfTeam = teams.find((team) => team.isSelf);

    if (season.sleeperLeagueId) {
      const preview = await previewSleeperImport({
        sleeperLeagueId: season.sleeperLeagueId,
      });
      await updateSeason({
        id: seasonId,
        name: season.name,
        teamCount: season.teamCount,
        salaryCap: season.salaryCap,
        scoring: season.scoring,
        teScoring: preview.teScoring,
        sixPointPassTds: preview.sixPointPassTds,
        rosterSlots: season.rosterSlots,
        flexPositions: season.flexPositions,
        superflexPositions: season.superflexPositions,
      });
      // Only ever upgrades to what Sleeper flags (guillotine or dynasty):
      // a redraft reading never undoes a League Type picked by hand.
      if (
        preview.leagueType !== "redraft" &&
        preview.leagueType !== (season.leagueType ?? "redraft")
      ) {
        await setLeagueType({ id: seasonId, leagueType: preview.leagueType });
      }
      if (preview.previousSeason) {
        const selfOwnerId = selfTeam?.sleeperOwnerId;
        await importHistory({
          newSeasonId: seasonId,
          season: preview.previousSeason.season,
          sleeperLeagueId: season.sleeperLeagueId,
          ...(selfOwnerId ? { selfOwnerId } : {}),
          ...(preview.previousSeason.draftType !== undefined
            ? { previousDraftType: preview.previousSeason.draftType }
            : {}),
          teams: preview.previousSeason.teams.map((t) => ({
            ownerId: t.ownerId,
            teamName: t.teamName,
            players: t.players.map((p) => ({
              fpid: p.fpid,
              ...(p.price !== undefined ? { price: p.price } : {}),
              ...(p.round !== undefined ? { round: p.round } : {}),
            })),
          })),
        });
      }
    } else if (season.yahooLeagueKey) {
      const preview = await previewYahooImport({ leagueKey: season.yahooLeagueKey });
      if (preview.previousSeason) {
        const selfOwnerId = selfTeam?.yahooTeamKey;
        await importHistory({
          newSeasonId: seasonId,
          season: preview.previousSeason.season,
          yahooLeagueKey: season.yahooLeagueKey,
          ...(preview.previousSeason.draftType !== undefined
            ? { previousDraftType: preview.previousSeason.draftType }
            : {}),
          ...(selfOwnerId ? { selfOwnerId } : {}),
          teams: preview.previousSeason.teams.map((t) => ({
            ownerId: t.ownerId,
            teamName: t.teamName,
            players: t.players.map((p) => ({
              fpid: p.fpid,
              ...(p.price !== undefined ? { price: p.price } : {}),
              ...(p.round !== undefined ? { round: p.round } : {}),
            })),
          })),
        });
      }
    }
  };
}

// Step 1 (design Main): bring the league in with the same shared connect
// flow InfiniLeague, InfiniFaab and Yoffs use, or set it up by hand.
export function ConnectStep({
  header,
  onConnected,
  onCancel,
}: {
  header: (title: string, subtitle?: string) => React.ReactNode;
  onConnected: (seasonId: Id<"seasons">) => void;
  onCancel: () => void;
}) {
  const [choice, setChoice] = useState<ConnectChoice | null>(null);
  const [opened, setOpened] = useState<ConnectChoice | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const afterConnect = useAfterConnect();
  const createLeague = useMutation(api.leagues.createLeague);
  const setStep = useMutation(api.infinidraft.draft.setup.setDraftSetupStep);

  // Back on this screen (not the shared connect form) so the progress
  // line and any error show.
  const [connectedId, setConnectedId] = useState<Id<"seasons"> | null>(null);
  const finish = async (seasonId: Id<"seasons">, imported: boolean) => {
    setOpened(null);
    setConnectedId(seasonId);
    setSaving(true);
    setError(null);
    try {
      if (imported) {
        try {
          await afterConnect(seasonId);
        } catch {
          // Best effort - see useAfterConnect.
        }
      }
      await setStep({ seasonId, step: "type" });
      onConnected(seasonId);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't start setup."));
      setSaving(false);
    }
  };

  const connected = (seasonId: string) => void finish(seasonId as Id<"seasons">, true);
  const back = () => setOpened(null);

  if (opened === "sleeper") {
    return <ConnectSleeperLeague onConnected={connected} onCancel={back} />;
  }
  if (opened === "yahoo") {
    return <ConnectYahooLeague app="infinidraft" onConnected={connected} onCancel={back} />;
  }
  if (opened === "espn") {
    return <ConnectEspnLeague onConnected={connected} onCancel={back} />;
  }

  const createCustom = async () => {
    setSaving(true);
    setError(null);
    try {
      const { name: _defaultName, leagueType, useKeepers, ...fields } = DEFAULT_FORM;
      void _defaultName;
      const seasonId = await createLeague({
        ...fields,
        name: name.trim(),
        leagueType,
        useKeepers,
      });
      await finish(seasonId, false);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't create the league."));
      setSaving(false);
    }
  };

  return (
    <Stack gap="lg">
      {header(
        "Connect your league",
        "We'll bring in your teams, scoring and roster so you don't have to type them.",
      )}
      <ChoiceList
        label="Where your league lives"
        value={choice}
        onChange={setChoice}
        options={[
          {
            value: "sleeper",
            title: "Sleeper",
            description: "Teams, scoring, roster and keepers from last season",
          },
          {
            value: "yahoo",
            title: "Yahoo",
            description: "Teams, scoring and roster. You'll pick the draft type.",
          },
          { value: "espn", title: "ESPN", description: "Teams, scoring and roster" },
          {
            value: "custom",
            title: "Set it up by hand",
            description: "No platform. You'll add teams yourself.",
          },
        ]}
      />
      {choice === "custom" && (
        <TextInput
          label="League name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="Purdue Palz"
        />
      )}
      {saving && (
        <Text size="sm" c="dimmed">
          Bringing in your league…
        </Text>
      )}
      <StepError error={error} />
      <Button variant="subtle" onClick={onCancel} w="fit-content">
        Cancel
      </Button>
      <SetupFooter
        loading={saving}
        disabled={choice === null || (choice === "custom" && !name.trim())}
        onPrimary={() => {
          if (connectedId) void finish(connectedId, false);
          else if (choice === "custom") void createCustom();
          else if (choice) setOpened(choice);
        }}
      />
    </Stack>
  );
}
